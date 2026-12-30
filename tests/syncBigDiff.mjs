// Regressão 29/12/2026: importação SHOficina (6.814 clientes, 137
// produtos, 4.374 OS) subia um-a-um com selo "sincronizado"; a aba
// fechou no meio e a nuvem ficou com 5.000 clientes, 0 produtos, 0 OS.
// Este teste falha no código antigo: exige escrita em lotes, selo
// "enviando" com contagem e cache parcial detectado.
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const out = join(tmpdir(), 'kactus-sync-big-diff-test.mjs');
buildSync({ entryPoints: ['src/cloudSync.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const cs = await import(out + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const mk = (prefix, count) => Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}` }));
const prev = { users: [], customers: [], products: [], orders: [], sales: [{ id: 'v1' }], expenses: [], cashSessions: [], notifications: [], compatibilities: [], subscriptions: [], panelCredits: 0, settings: {}, nextOrderNumber: 1001, nextSaleNumber: 5002, dataEpoch: 1 };
const next = { ...prev, customers: mk('c', 6814), products: mk('p', 137), orders: mk('o', 4374) };
const diff = cs.diffDB(prev, next);
const writes = cs.diffToWrites(diff);

t('diff da importação tem 11.325 escritas, clientes primeiro', () => {
  assert.equal(writes.length, 11325);
  assert.equal(writes.slice(0, 5000).every((w) => w.collection === 'customers'), true);
});

t('escritas em lotes de no máximo 400, sem perder nenhuma', () => {
  assert.equal(typeof cs.chunkWrites, 'function');
  const chunks = cs.chunkWrites(writes);
  assert.equal(chunks.every((c) => c.length <= 400), true);
  assert.equal(chunks.flat().length, 11325);
  assert.equal(chunks.length, Math.ceil(11325 / 400));
});

t('contagem de pendentes para o selo enviando', () => {
  assert.equal(cs.pendingWriteCount([diff]), 11325);
  assert.equal(cs.pendingWriteCount([]), 0);
});

t('cache parcial (5.000 de 6.814) não é completo; igual é', () => {
  assert.equal(cs.cacheIsComplete(5000, 6814), false);
  assert.equal(cs.cacheIsComplete(6814, 6814), true);
  assert.equal(cs.cacheIsComplete(0, 0), false);
});

t('cloudFirestore.ts usa WriteBatch, contagem do servidor e selo syncing', () => {
  const cloud = readFileSync('src/cloudFirestore.ts', 'utf8');
  assert.match(cloud, /writeBatch\(fs\)/);
  assert.match(cloud, /batch\.commit\(\)/);
  assert.match(cloud, /getCountFromServer/);
  assert.match(cloud, /cacheIsComplete\(cached\.size, count\.data\(\)\.count\)/);
  assert.match(cloud, /'syncing'/);
  assert.doesNotMatch(cloud, /await setDoc\(ref, \{ \.\.\.w\.data/);
});

t('tela mostra enviando e importação manda aguardar o selo', () => {
  assert.match(readFileSync('src/App.tsx', 'utf8'), /enviando para a nuvem/);
  assert.match(readFileSync('src/components/Notifications.tsx', 'utf8'), /AGUARDE o selo da nuvem/);
});

console.log(`syncBigDiff: ${n} testes ok`);
