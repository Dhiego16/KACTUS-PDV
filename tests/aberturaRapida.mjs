// Abertura rápida (01/01/2027, vídeo do Dhiego: recarregar deixava a
// área principal vazia por 18s+ com "Nuvem: conectando...").
// Causas corrigidas e provadas aqui:
// 1. dayISO/brl criavam um Intl.DateTimeFormat novo a cada chamada e
//    o Painel chama dezenas de milhares de vezes por render.
// 2. Delta sem teto: cursor atrasado baixava o log inteiro (10.430
//    mudanças) em vez da leitura completa (~4.300 linhas).
// 3. Páginas sequenciais: cada página era uma ida e volta em fila.
// 4. Painel lazy com Suspense vazio: área principal em branco.
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
buildSync({
  entryPoints: ['src/store.ts', 'src/cloudSupabase.ts'],
  bundle: true, format: 'esm', platform: 'node', outdir: tmpdir(),
  entryNames: 'kactus-abertura-[name]', outExtension: { '.js': '.mjs' },
});
const store = await import(join(tmpdir(), 'kactus-abertura-store.mjs') + '?v=' + Date.now());
const sb = await import(join(tmpdir(), 'kactus-abertura-cloudSupabase.mjs') + '?v=' + Date.now());

let n = 0;
const t = async (name, fn) => { n += 1; await fn(); console.log(`ok ${n} — ${name}`); };

await t('dayISO continua certo (dia de Brasília) e rápido em volume', () => {
  assert.equal(store.dayISO('2026-12-09T01:00:00.000Z'), '2026-12-08');
  assert.equal(store.dayISO('2026-12-09T12:00:00.000Z'), '2026-12-09');
  assert.equal(store.dayISO('2026-12-09'), '2026-12-09');
  const t0 = Date.now();
  let last = '';
  for (let i = 0; i < 20000; i += 1) last = store.dayISO('2026-12-31T15:00:00.000Z');
  const ms = Date.now() - t0;
  assert.equal(last, '2026-12-31');
  // Antes: ~1.600ms nesta máquina (formatador novo por chamada).
  assert.ok(ms < 600, `20 mil dayISO em ${ms}ms (teto 600ms)`);
});

await t('brl/fmtDate/fmtDateTime iguais aos de antes', () => {
  assert.equal(store.brl(1234.5), (1234.5).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
  assert.equal(store.fmtDate('2026-12-09'), new Date('2026-12-09T12:00:00').toLocaleDateString('pt-BR'));
  assert.equal(
    store.fmtDateTime('2026-12-09T15:40:00'),
    new Date('2026-12-09T15:40:00').toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
  );
});

await t('delta grande demais cai para leitura completa; delta normal segue', () => {
  assert.equal(sb.deltaTooBig(0, 10442), true, 'log inteiro não baixa como delta');
  assert.equal(sb.deltaTooBig(9000, 10442), false, 'delta de 1.442 segue');
  assert.equal(sb.deltaTooBig(10442, 10442), false, 'sem mudança nova');
  assert.equal(sb.DELTA_MAX_CHANGES, 2000);
});

await t('fetchAllPages mantém ordem e total, com páginas em paralelo', async () => {
  const total = 6814;
  let inFlight = 0;
  let maxInFlight = 0;
  const all = await sb.fetchAllPages(async (from, to) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    const page = [];
    for (let i = from; i <= Math.min(to, total - 1); i += 1) page.push(i);
    return page;
  });
  assert.equal(all.length, total);
  assert.deepEqual(all, Array.from({ length: total }, (_, i) => i), 'ordem idêntica à sequencial');
  assert.ok(maxInFlight > 1, `páginas em paralelo (máx. ${maxInFlight} ao mesmo tempo)`);
});

await t('fetchAllPages com base vazia/pequena não inventa linha', async () => {
  assert.deepEqual(await sb.fetchAllPages(async () => []), []);
  const few = await sb.fetchAllPages(async (from) => (from === 0 ? [1, 2, 3] : []));
  assert.deepEqual(few, [1, 2, 3]);
});

await t('Painel entra direto (sem chunk) e Suspense mostra skeleton', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /import Dashboard from '\.\/components\/Dashboard'/);
  assert.doesNotMatch(app, /const Dashboard = lazy/);
  assert.doesNotMatch(app, /Suspense fallback=\{null\}/);
  assert.match(app, /<SkeletonAba tab=\{tab\} \/>/);
});

await t('Dashboard varre OS importadas uma vez só por render', () => {
  const dash = readFileSync('src/components/Dashboard.tsx', 'utf8');
  assert.equal((dash.match(/importedPaidOrders\(/g) || []).length, 1);
});

console.log(`\n${n} testes de abertura rápida verdes`);
