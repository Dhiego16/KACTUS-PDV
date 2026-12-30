// Base grande pós-SHOficina (29/12/2026): 6.814 clientes e 4.374 OS.
// Relato: "parou nos 5 mil clientes". Não havia limite de 5.000 — a
// tela desenhava milhares de linhas e cada abertura forçava leitura
// do servidor de tudo. Correção: busca na base local inteira, desenho
// paginado com contagem total, abertura cache-first no Firestore.
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const out = join(tmpdir(), 'kactus-big-base-test.mjs');
buildSync({
  entryPoints: ['src/pagination.ts', 'src/customerSearch.ts'],
  bundle: true, format: 'esm', platform: 'node', outdir: tmpdir(),
  entryNames: 'kactus-big-[name]', outExtension: { '.js': '.mjs' },
});
const pg = await import(join(tmpdir(), 'kactus-big-pagination.mjs') + '?v=' + Date.now());
const cs = await import(join(tmpdir(), 'kactus-big-customerSearch.mjs') + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

// Base sintética do tamanho real importado.
const customers = Array.from({ length: 6814 }, (_, i) => ({
  id: `c${i}`,
  name: i === 6813 ? 'Zuleica Antiga da Silva' : `Cliente ${String(i).padStart(4, '0')}`,
  phone: `629${String(10000000 + i)}`,
  cpf: i === 6000 ? '123.456.789-09' : '',
  createdAt: '2020-01-01T12:00:00.000Z',
}));

t('sem busca, filtro devolve os 6.814 (nada some nos 5.000)', () => {
  assert.equal(cs.filterCustomers(customers, '').length, 6814);
});

t('busca acha cliente além dos 5.000 por nome, telefone e CPF', () => {
  assert.deepEqual(cs.filterCustomers(customers, 'zuleica').map((c) => c.id), ['c6813']);
  assert.deepEqual(cs.filterCustomers(customers, customers[6500].phone).map((c) => c.id), ['c6500']);
  assert.deepEqual(cs.filterCustomers(customers, '12345678909').map((c) => c.id), ['c6000']);
  // Busca da Nova OS também varre a base inteira.
  assert.deepEqual(cs.searchCustomers(customers, 'zuleica antiga').map((c) => c.id), ['c6813']);
});

t('desenho paginado: levas de 100 até o total, sem passar', () => {
  assert.equal(pg.pageOf(customers, pg.LIST_PAGE_SIZE).length, 100);
  let shown = pg.LIST_PAGE_SIZE;
  while (shown < customers.length) shown = pg.nextShown(shown, customers.length);
  assert.equal(shown, 6814);
  assert.equal(pg.pageOf(customers, shown).length, 6814);
  assert.equal(pg.nextShown(6814, 6814), 6814);
});

t('OS: 4.374 paginam igual, última leva fecha no total', () => {
  const orders = Array.from({ length: 4374 }, (_, i) => ({ id: `o${i}` }));
  let shown = pg.LIST_PAGE_SIZE;
  let steps = 1;
  while (shown < orders.length) { shown = pg.nextShown(shown, orders.length); steps += 1; }
  assert.equal(shown, 4374);
  assert.equal(steps, 44);
});

t('telas usam paginação + contagem total (sem despejar a base)', () => {
  const cust = readFileSync('src/components/Customers.tsx', 'utf8');
  const ord = readFileSync('src/components/Orders.tsx', 'utf8');
  assert.match(cust, /pageOf\(filtered, shown\)/);
  assert.match(cust, /de \{filtered\.length\.toLocaleString\('pt-BR'\)\} cliente\(s\)/);
  assert.doesNotMatch(cust, /\{filtered\.map/);
  assert.match(ord, /pageOf\(filtered, shown\)/);
  assert.doesNotMatch(ord, /\{filtered\.map/);
});

t('abertura cache-first: cache só vale se a contagem fechar com o servidor', () => {
  const cloud = readFileSync('src/cloudFirestore.ts', 'utf8');
  assert.match(cloud, /getDocsFromCache/);
  assert.match(cloud, /cacheIsComplete\(cached\.size, count\.data\(\)\.count\)/);
  assert.match(cloud, /fetchCollectionCacheFirst/);
  // Listeners em tempo real continuam (sincronização intacta).
  assert.match(cloud, /onSnapshot\(collection\(fs, c\)/);
});

console.log(`\n${n} testes da base grande passaram.`);
