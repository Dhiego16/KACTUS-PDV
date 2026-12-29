// Aba Clientes leve + backup local (29/12/2026): relato do Dhiego —
// "quando entra no clientes ele trava até carregar" em todo PC e
// celular, e pedido de abrir do backup local buscando na nuvem só o
// que mudou. Causa do travamento: "cliente que sumiu" cruzava cada
// cliente com todas as OS/vendas (6.814 x 4.374). Correções provadas
// aqui com a base sintética do tamanho real importado.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
buildSync({
  entryPoints: ['src/dormant.ts', 'src/customerSearch.ts', 'src/localSnapshot.ts', 'src/store.ts'],
  bundle: true, format: 'esm', platform: 'node', outdir: tmpdir(),
  entryNames: 'kactus-local-[name]', outExtension: { '.js': '.mjs' },
});
const dormant = await import(join(tmpdir(), 'kactus-local-dormant.mjs') + '?v=' + Date.now());
const cs = await import(join(tmpdir(), 'kactus-local-customerSearch.mjs') + '?v=' + Date.now());
const snap = await import(join(tmpdir(), 'kactus-local-localSnapshot.mjs') + '?v=' + Date.now());
const store = await import(join(tmpdir(), 'kactus-local-store.mjs') + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };
const ta = async (name, fn) => { n += 1; await fn(); console.log(`ok ${n} — ${name}`); };

const customers = Array.from({ length: 6814 }, (_, i) => ({
  id: `c${i}`,
  name: i === 6813 ? 'Zuleica Antiga da Silva' : `Cliente Número ${i} da Silva Sauro`,
  phone: `629${10000000 + i}`, cpf: '', createdAt: '2020-01-01T12:00:00.000Z', lastContactedAt: '',
}));
const orders = Array.from({ length: 4374 }, (_, i) => ({
  id: `o${i}`, number: 6000 + i, customerId: `c${i}`,
  deviceBrand: 'Samsung', deviceModel: 'A14', status: 'Entregue',
  createdAt: '2024-03-01T12:00:00.000Z', deliveredAt: '2024-03-05T12:00:00.000Z',
  items: [{ name: 'Tela', price: 280 }], photos: ['data:image/jpeg;base64,xxx'],
}));
const db = { ...store.seedDB(), customers, orders, sales: [] };
const NOW = new Date('2026-12-29T12:00:00.000Z');

t('cliente que sumiu: resultado certo na base grande, sem cruzar tudo', () => {
  const t0 = performance.now();
  const list = dormant.dormantCustomers(db, NOW);
  const ms = performance.now() - t0;
  assert.equal(list.length, 4374); // todos com OS entregue em 2024
  assert.ok(ms < 200, `dormant levou ${ms.toFixed(0)}ms (antes ~476ms na máquina rápida)`);
  console.log(`   dormantCustomers 6.814/4.374: ${ms.toFixed(1)}ms`);
});

t('cliente que sumiu: aparelho na loja e chamado recente ficam fora', () => {
  const small = {
    customers: [
      { id: 'a', name: 'A', phone: '62999990001', createdAt: '2020-01-01', lastContactedAt: '' },
      { id: 'b', name: 'B', phone: '62999990002', createdAt: '2020-01-01', lastContactedAt: '' },
      { id: 'c', name: 'C', phone: '62999990003', createdAt: '2020-01-01', lastContactedAt: '2026-12-01T12:00:00.000Z' },
    ],
    orders: [
      { id: 'o1', number: 1, customerId: 'a', deviceBrand: 'X', deviceModel: 'Y', status: 'Entregue', createdAt: '2024-01-01', deliveredAt: '2024-01-02' },
      { id: 'o2', number: 2, customerId: 'b', deviceBrand: 'X', deviceModel: 'Y', status: 'Em reparo', createdAt: '2026-12-20', deliveredAt: '' },
      { id: 'o3', number: 3, customerId: 'c', deviceBrand: 'X', deviceModel: 'Y', status: 'Entregue', createdAt: '2024-01-01', deliveredAt: '2024-01-02' },
    ],
    sales: [],
  };
  assert.deepEqual(dormant.dormantCustomers(small, NOW).map((x) => x.customer.id), ['a']);
});

t('busca por tecla usa índice: rápida e acha além dos 5.000', () => {
  cs.filterCustomers(customers, 'silva'); // aquece o índice
  const t0 = performance.now();
  const hit = cs.filterCustomers(customers, 'zuleica antiga');
  const ms = performance.now() - t0;
  assert.deepEqual(hit.map((c) => c.id), ['c6813']);
  assert.ok(ms < 50, `busca levou ${ms.toFixed(0)}ms`);
  console.log(`   filterCustomers por tecla: ${ms.toFixed(2)}ms`);
  assert.deepEqual(cs.searchCustomers(customers, 'zuleica').map((c) => c.id), ['c6813']);
});

t('snapshot: sem fotos, contagem e geração guardadas', () => {
  const s = snap.makeSnapshot(db, 123456);
  assert.equal(s.v, 1);
  assert.equal(s.savedAt, 123456);
  assert.equal(s.db.orders[0].photos.length, 0);
  assert.equal(snap.snapshotRecordCount(db), 6814 + 4374);
});

t('abertura usa o backup local quando ele está mais completo', () => {
  const partial = { ...store.seedDB(), customers: customers.slice(0, 5000), orders: [] };
  const s = snap.makeSnapshot(db, 1000);
  // localStorage parcial (episódio dos 5.000) perde para o backup.
  assert.equal(snap.shouldUseSnapshot(partial, s, 2000), true);
  // Abertura vazia/seed usa o backup.
  assert.equal(snap.shouldUseSnapshot(store.seedDB(), s, 0), true);
  // Backup gravado depois do cache conhecido entra (edição recente).
  assert.equal(snap.shouldUseSnapshot(db, snap.makeSnapshot(db, 3000), 2000), true);
  // Backup mais velho e igual não atropela o atual.
  assert.equal(snap.shouldUseSnapshot(db, snap.makeSnapshot(db, 1000), 2000), false);
  // Sem backup, nada muda.
  assert.equal(snap.shouldUseSnapshot(db, null, 0), false);
});

t('geração nova manda; backup de geração antiga nunca volta', () => {
  const cleared = { ...store.seedDB(), dataEpoch: 1 };
  const oldSnap = snap.makeSnapshot(db, 9999); // época 0, base cheia
  assert.equal(snap.shouldUseSnapshot(cleared, oldSnap, 0), false);
  const newSnap = snap.makeSnapshot({ ...db, dataEpoch: 2 }, 10);
  assert.equal(snap.shouldUseSnapshot(db, newSnap, 9999), true);
});

await ta('sem IndexedDB (Node), backup local degrada sem travar', async () => {
  assert.equal(await snap.loadLocalSnapshot(), null);
  assert.equal(await snap.saveLocalSnapshotNow(db), false);
});

console.log(`\n${n} testes de aba leve/backup local passaram.`);
