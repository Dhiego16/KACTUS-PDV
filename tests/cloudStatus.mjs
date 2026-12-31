// Selo da nuvem sem piscar (31/12/2026, vídeo do Dhiego): canal
// caindo/voltando em ~5s oscilava sincronizado/erro e o banner
// empurrava a tela atrás. Erro transitório não aparece; erro
// persistente aparece com motivo e última sincronização boa.
// Puro/mockado — nenhuma rede.
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

function bundle(entry, name) {
  const out = join(tmpdir(), name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return import(out + '?v=' + Date.now());
}
const cs = await bundle('src/cloudStatus.ts', 'kactus-cloud-status-test.mjs');

let n = 0;
const t = (name, fn) => { fn(); n += 1; console.log(`ok ${n} — ${name}`); };
const T0 = new Date('2026-12-31T10:52:00-03:00').getTime();

t('oscilação de 5s nunca mostra erro (quadros do vídeo)', () => {
  let g = cs.initialCloudStatusGate();
  const feed = (s, at, detail = '') => { g = cs.gateCloudStatus(g, s, detail, at).gate; return g.shown; };
  assert.equal(feed('online', T0), 'online');
  assert.equal(feed('error', T0 + 2630, 'canal fechou'), 'online');
  assert.equal(feed('online', T0 + 5000), 'online');
  assert.equal(feed('error', T0 + 7630, 'canal fechou'), 'online');
  assert.equal(feed('online', T0 + 10000), 'online');
  assert.equal(g.pending, null);
});

t('erro persistente aparece após a espera, com motivo e última boa', () => {
  let g = cs.initialCloudStatusGate();
  g = cs.gateCloudStatus(g, 'online', '', T0).gate;
  const first = cs.gateCloudStatus(g, 'error', 'leitura de orders: timeout', T0 + 1000);
  assert.equal(first.gate.shown, 'online');
  assert.equal(first.showPendingAt, T0 + 1000 + cs.CLOUD_ERROR_HOLD_MS);
  const later = cs.gateCloudStatus(first.gate, 'error', 'leitura de orders: timeout', first.showPendingAt);
  assert.equal(later.gate.shown, 'error');
  assert.match(later.gate.detail, /timeout/);
  assert.match(later.gate.detail, /Última sincronização boa às \d{2}:\d{2}/);
  // Recuperação limpa na hora.
  const back = cs.gateCloudStatus(later.gate, 'online', '', first.showPendingAt + 1000);
  assert.equal(back.gate.shown, 'online');
  assert.equal(back.gate.detail, '');
});

t('sem sincronização boa anterior, erro aparece na hora', () => {
  let g = cs.initialCloudStatusGate();
  g = cs.gateCloudStatus(g, 'connecting', '', T0).gate;
  const r = cs.gateCloudStatus(g, 'error', 'Sessão não pronta', T0 + 500);
  assert.equal(r.gate.shown, 'error');
  assert.match(r.gate.detail, /Sessão não pronta/);
  assert.doesNotMatch(r.gate.detail, /Última sincronização/);
});

t('offline transitório também é segurado; syncing não vira erro', () => {
  let g = cs.initialCloudStatusGate();
  g = cs.gateCloudStatus(g, 'online', '', T0).gate;
  g = cs.gateCloudStatus(g, 'offline', '', T0 + 2000).gate;
  assert.equal(g.shown, 'online');
  g = cs.gateCloudStatus(g, 'syncing', 'enviando 2 registro(s)', T0 + 3000).gate;
  assert.equal(g.shown, 'syncing');
  assert.equal(g.pending, null);
});

t('canal antigo não manda no estado e nome é único por assinatura', () => {
  const src = readFileSync('src/cloudSupabase.ts', 'utf8');
  assert.match(src, /pdv-sync-\$\{channelSeq\}/);
  assert.match(src, /channel !== mine/);
  assert.match(src, /lastEmittedStatus/);
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /gateCloudStatus/);
  assert.match(app, /onStatus: reportCloudStatus/);
});

console.log(`cloudStatus: ${n} testes ok`);
