// Testes da compatibilidade de capinha/película (27/12/2026).
// Lógica pura em src/compatibility.ts; sincronização da coleção
// `compatibilities` conferida via cloudSync/store.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const out = join(tmpdir(), 'kactus-compat-test.mjs');
buildSync({ entryPoints: ['src/compatibility.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const compat = await import(out + '?v=' + Date.now());
const out2 = join(tmpdir(), 'kactus-compat-cloud-test.mjs');
buildSync({ entryPoints: ['src/cloudSync.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out2 });
const cloud = await import(out2 + '?v=' + Date.now());
const out3 = join(tmpdir(), 'kactus-compat-store-test.mjs');
buildSync({ entryPoints: ['src/store.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out3 });
const store = await import(out3 + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const entries = [
  { id: 'b1', kind: 'capa', models: ['Galaxy A15', 'Galaxy M15'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'b2', kind: 'pelicula', models: ['Galaxy A15', 'Galaxy A25'], confidence: 'media', note: 'furo maior', source: 'base', createdAt: '' },
  { id: 'l1', kind: 'capa', models: ['Galaxy A15', 'Galaxy F15'], confidence: 'media', note: 'testado', source: 'loja', createdAt: '' },
];

t('busca casa trecho e ordem trocada', () => {
  assert.equal(compat.modelMatches('Galaxy A15', 'a15'), true);
  assert.equal(compat.modelMatches('Galaxy A15', 'a15 galaxy'), true);
  assert.equal(compat.modelMatches('Galaxy A15', 'a25'), false);
});

t('sugestões enquanto digita, sem repetir modelo', () => {
  const s = compat.suggestModels(entries, 'galaxy a1');
  assert.deepEqual(s, ['Galaxy A15']);
});

t('capa e película são listas separadas', () => {
  const capa = compat.findCompatibilities(entries, 'capa', 'galaxy a15');
  const pel = compat.findCompatibilities(entries, 'pelicula', 'Galaxy A15');
  assert.equal(capa.length, 2);
  assert.equal(pel.length, 1);
  assert.deepEqual(pel[0].equivalents, ['Galaxy A25']);
});

t('confirmado na loja vem primeiro', () => {
  const capa = compat.findCompatibilities(entries, 'capa', 'Galaxy A15');
  assert.equal(capa[0].entry.source, 'loja');
});

t('trecho parcial não afirma equivalência', () => {
  assert.equal(compat.findCompatibilities(entries, 'capa', 'A15').length, 0);
  assert.equal(compat.modelKnown(entries, 'Galaxy A99'), false);
});

t('estoque destaca só com tipo e modelo no nome e saldo positivo', () => {
  const products = [
    { id: 'p1', name: 'Capa Galaxy M15 transparente', category: 'acessorio', cost: 5, price: 25, stock: 3, minStock: 1, barcode: '' },
    { id: 'p2', name: 'Película Galaxy M15', category: 'acessorio', cost: 3, price: 20, stock: 0, minStock: 1, barcode: '' },
  ];
  assert.equal(compat.stockMatch(products, 'capa', 'Galaxy M15')?.id, 'p1');
  assert.equal(compat.stockMatch(products, 'pelicula', 'Galaxy M15'), undefined);
});

t('estoque não casa sufixo que muda o aparelho', () => {
  const products = [
    { id: 'p1', name: 'Capinha iPhone 13 Pro Max', category: 'acessorio', cost: 5, price: 25, stock: 3, minStock: 1, barcode: '' },
    { id: 'p2', name: 'Capa Galaxy A03s', category: 'acessorio', cost: 5, price: 25, stock: 3, minStock: 1, barcode: '' },
    { id: 'p3', name: 'Capinha iPhone 13 transparente', category: 'acessorio', cost: 5, price: 25, stock: 2, minStock: 1, barcode: '' },
  ];
  assert.equal(compat.stockMatch(products, 'capa', 'iPhone 13')?.id, 'p3');
  assert.equal(compat.stockMatch(products, 'capa', 'Galaxy A03'), undefined);
});

t('base inicial tem grupos válidos dos dois tipos', () => {
  assert.ok(compat.BASE_COMPATIBILITIES.length >= 10);
  for (const e of compat.BASE_COMPATIBILITIES) {
    assert.ok(e.models.length >= 2, e.id);
    assert.equal(e.source, 'base');
    if (e.confidence === 'media') assert.ok(e.note.length > 0, `ressalva sem observação: ${e.id}`);
  }
  assert.ok(compat.BASE_COMPATIBILITIES.some((e) => e.kind === 'capa'));
  assert.ok(compat.BASE_COMPATIBILITIES.some((e) => e.kind === 'pelicula'));
});

t('coleção compatibilities sincroniza e sobrevive à limpeza', () => {
  const db = store.seedDB();
  db.compatibilities.push({ id: 'c1', kind: 'capa', models: ['Galaxy A15', 'Galaxy M15'], confidence: 'alta', note: '', source: 'loja', createdAt: '2026-12-27T00:00:00Z' });
  const docs = cloud.dbToDocs(db);
  assert.ok(docs.collections.compatibilities.c1);
  assert.equal(docs.collections.compatibilities.c1.dataEpoch, 0);
  const back = cloud.docsToDb(docs);
  assert.equal(back.compatibilities.length, 1);
  const cleared = cloud.clearedDB(db, 1);
  assert.equal(cleared.compatibilities.length, 1);
  assert.equal(cleared.orders.length, 0);
});

t('normalizeDB descarta grupo inválido e força source loja', () => {
  const db = store.normalizeDB({ compatibilities: [
    { id: 'x', kind: 'capa', models: ['Só um'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
    { id: 'y', kind: 'pelicula', models: ['A', 'B'], confidence: 'media', note: 'obs', source: 'base', createdAt: '' },
  ] });
  assert.equal(db.compatibilities.length, 1);
  assert.equal(db.compatibilities[0].source, 'loja');
});

t('salvar → recarregar → encontrar mesmo sem confirmação da nuvem', () => {
  // Reproduz o defeito de 27/12/2026: cadastro manual salvo, snapshot
  // remoto (outra coleção) remontando o DB antes de a nuvem confirmar,
  // e recarregamento com a fila persistida. O registro pendente tem que
  // continuar achável na busca nos dois momentos.
  const antes = store.seedDB();
  antes.dataEpoch = 1;
  const depois = structuredClone(antes);
  depois.compatibilities.push({
    id: 'teste1', kind: 'capa', models: ['TESTE ULTRON', 'TESTE ULTRON 2'],
    confidence: 'alta', note: '', source: 'loja', createdAt: '2026-12-27T22:00:00Z',
  });
  const diff = cloud.diffDB(antes, depois);
  assert.equal(diff.upserts.length, 1);
  assert.equal(diff.upserts[0].collection, 'compatibilities');

  // Snapshot remoto ainda sem o documento (nuvem não confirmou):
  const remoto = cloud.dbToDocs(antes);
  const semOverlay = cloud.docsToDb(remoto);
  assert.equal(compat.modelKnown(semOverlay.compatibilities, 'TESTE ULTRON'), false);
  const comOverlay = cloud.docsToDb(cloud.applyPendingDiffs(remoto, [diff], 1));
  assert.equal(compat.modelKnown(comOverlay.compatibilities, 'TESTE ULTRON'), true);
  const achado = compat.findCompatibilities(comOverlay.compatibilities, 'capa', 'TESTE ULTRON');
  assert.deepEqual(achado[0].equivalents, ['TESTE ULTRON 2']);

  // Recarregar: fila persistida no localStorage volta e o overlay
  // continua segurando o cadastro até a nuvem confirmar.
  const fila = cloud.parseOutbox(cloud.serializeOutbox([diff]));
  const aposReload = cloud.docsToDb(cloud.applyPendingDiffs(remoto, fila, 1));
  assert.equal(compat.modelKnown(aposReload.compatibilities, 'TESTE ULTRON 2'), true);

  // Diff de geração antiga nunca ressuscita registro após limpeza.
  const geracaoAntiga = cloud.docsToDb(cloud.applyPendingDiffs(remoto, [diff], 2));
  assert.equal(compat.modelKnown(geracaoAntiga.compatibilities, 'TESTE ULTRON'), false);
});

t('overlay respeita edição e remoção pendentes', () => {
  const db = store.seedDB();
  db.compatibilities.push({
    id: 'c9', kind: 'capa', models: ['Galaxy A15', 'Galaxy M15'],
    confidence: 'alta', note: '', source: 'loja', createdAt: '',
  });
  const remoto = cloud.dbToDocs(db);

  const editado = structuredClone(db);
  editado.compatibilities[0].note = 'furo maior';
  const diffEdicao = cloud.diffDB(db, editado);
  const aposEdicao = cloud.docsToDb(cloud.applyPendingDiffs(remoto, [diffEdicao], 0));
  assert.equal(aposEdicao.compatibilities[0].note, 'furo maior');

  const removido = structuredClone(db);
  removido.compatibilities = [];
  const diffRemocao = cloud.diffDB(db, removido);
  const aposRemocao = cloud.docsToDb(cloud.applyPendingDiffs(remoto, [diffRemocao], 0));
  assert.equal(aposRemocao.compatibilities.length, 0);
});

console.log(`\n${n} testes de compatibilidade ok`);
