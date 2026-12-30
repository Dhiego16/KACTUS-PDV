import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const out = join(tmpdir(), 'kactus-stock-health-test.mjs');
buildSync({ entryPoints: ['src/stockHealth.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const h = await import(out + '?v=' + Date.now());
const out2 = join(tmpdir(), 'kactus-shopping-test.mjs');
buildSync({ entryPoints: ['src/shopping.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out2 });
const shop = await import(out2 + '?v=' + Date.now());
let n = 0; const t = (name, fn) => { fn(); n += 1; console.log(`ok ${n} — ${name}`); };
const prod = (over) => ({ id: 'p1', name: 'Tela', category: 'peca', cost: 50, price: 100, stock: 2, minStock: 1, barcode: '', createdAt: '2026-09-01T12:00:00Z', ...over });
const db = {
  products: [
    prod({}), // nunca girou, cadastro 2026-09-01 -> 120 dias em 2026-12-30
    prod({ id: 'p2', name: 'Bateria', cost: 40, price: 50, stock: 1, minStock: 2 }),
    prod({ id: 'p3', name: 'Capinha', cost: 0, price: 30, stock: 5 }),
  ],
  orders: [{ id: 'o1', createdAt: '2026-12-20T12:00:00Z', parts: [{ productId: 'p2', name: 'Bateria', price: 50, qty: 4 }] }],
  sales: [{ id: 's1', createdAt: '2026-12-21T12:00:00Z', items: [{ productId: 'p3', name: 'Capinha', price: 30, qty: 10 }] }],
};
t('encalhado por faixa, valor em custo e cobertura', () => {
  const r = h.computeStockHealth(db, '2026-12-30', 30);
  assert.equal(r.buckets.d90.length, 1);
  assert.equal(r.buckets.d90[0].product.id, 'p1');
  assert.equal(r.buckets.d90[0].stockValueCost, 100);
  assert.equal(r.stockItemsKnown, 2); assert.equal(r.stockItemsTotal, 3);
});
t('margem baixa só com custo conhecido, preço mínimo pela alvo', () => {
  const r = h.computeStockHealth(db, '2026-12-30', 30);
  assert.equal(r.lowMargin.length, 1);
  assert.equal(r.lowMargin[0].product.id, 'p2');
  assert.equal(r.lowMargin[0].marginPercent, 20);
  assert.equal(r.lowMargin[0].suggestedMinPrice, 57.14);
});
t('lista de compras não sugere encalhado há 90 dias', () => {
  const items = shop.buildShoppingList(db, [prod({ stock: 0, minStock: 2 }), prod({ id: 'p2', name: 'Bateria', stock: 0, minStock: 2, createdAt: '2026-12-01T12:00:00Z' })], 30, '2026-12-30');
  assert.deepEqual(items.map((i) => i.productId), ['p2']);
});
t('sem produto, relatório explica (hasProducts falso)', () => {
  assert.equal(h.computeStockHealth({ products: [], orders: [], sales: [] }, '2026-12-30', 30).hasProducts, false);
});
console.log(`${n} testes estoque ok`);
