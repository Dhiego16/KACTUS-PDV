// Relatório financeiro + lista de compras (30/12/2026).
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const bundle = (entry, name) => {
  const out = join(tmpdir(), name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return import(out + '?v=' + Date.now());
};
const report = await bundle('src/report.ts', 'kactus-report-test.mjs');
const shopping = await bundle('src/shopping.ts', 'kactus-shopping-test.mjs');
const store = await bundle('src/store.ts', 'kactus-store-report-test.mjs');

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const order = (over) => ({
  id: 'o', number: 1, customerId: 'c', technicianId: '', deviceBrand: 'Samsung',
  deviceModel: 'A15', imei: '', devicePassword: '', defect: 'tela', diagnosis: '',
  serviceDone: '', priority: 'Normal', status: 'Entregue', expectedDate: '',
  laborCost: 0, discount: 0, parts: [], paid: true, paymentMethod: 'Pix',
  internalNotes: '', createdAt: '2026-12-30T15:00:00.000Z', deliveredAt: '', ...over,
});
const db = {
  products: [
    { id: 'p1', name: 'Tela A15', category: 'peca', cost: 100, price: 280, stock: 1, minStock: 2, targetStock: 5, supplier: 'Fornecedor X', barcode: '' },
    { id: 'p2', name: 'Capinha', category: 'acessorio', cost: 10, price: 40, stock: 0, minStock: 3, barcode: '' },
    { id: 'p3', name: 'Película', category: 'acessorio', cost: 0, price: 30, stock: 10, minStock: 2, barcode: '' },
  ],
  orders: [
    order({ id: 'o1', parts: [{ productId: 'p1', name: 'Tela A15', price: 280, qty: 2, cost: 100 }] }),
    order({ id: 'o2', number: 2, status: 'Em reparo', paid: false, paymentMethod: '', parts: [{ productId: 'avulso-1', name: 'Formatação', price: 80, qty: 1, cost: null }] }),
    order({ id: 'o3', number: 10500, legacyId: '10500', parts: [{ productId: 'sh-1', name: 'TELA PRIMEIRA LINHA A15', price: 250, qty: 1, cost: null }] }),
    order({ id: 'o4', number: 3, createdAt: '2026-12-29T15:00:00.000Z', parts: [{ productId: 'p1', name: 'Tela A15', price: 280, qty: 1, cost: 100 }] }),
  ],
  sales: [
    { id: 's1', number: 1, items: [{ productId: null, name: 'Tela A15 (OS #1)', price: 560, qty: 1, orderId: 'o1' }, { productId: 'p2', name: 'Capinha', price: 40, qty: 1 }], subtotal: 600, discount: 60, total: 540, paymentMethod: 'Pix', change: 0, orderId: 'o1', orderIds: ['o1'], customerId: null, cashier: 'A', createdAt: '2026-12-30T16:00:00.000Z' },
    { id: 's2', number: 2, items: [{ productId: null, name: 'Aparelho X', price: 500, qty: 1 }], subtotal: 500, discount: 0, total: 500, paymentMethod: 'Dinheiro', change: 0, orderId: null, orderIds: [], customerId: null, cashier: 'A', createdAt: '2026-12-30T17:00:00.000Z' },
    { id: 's3', number: 3, items: [{ productId: null, name: 'UniTV mensal', price: 30, qty: 1, subscriptionId: 'sub1' }], subtotal: 30, discount: 0, total: 30, paymentMethod: 'Pix', change: 0, orderId: null, orderIds: [], customerId: null, cashier: 'A', createdAt: '2026-12-30T18:00:00.000Z' },
  ],
  deviceSales: [
    { id: 'd1', number: 1, customerId: '', customerName: '', customerPhone: '', deviceBrand: 'X', deviceModel: 'Y', imei: '', condition: 'seminovo', price: 500, paymentMethod: 'Dinheiro', warrantyMonths: 3, cashier: 'A', createdAt: '2026-12-30T17:00:00.000Z', saleId: 's2' },
    { id: 'd2', number: 0, customerId: '', customerName: '', customerPhone: '', deviceBrand: 'X', deviceModel: 'Z', imei: '', condition: 'seminovo', price: 400, paymentMethod: 'Não informado', warrantyMonths: 3, cashier: '', createdAt: '2026-12-30T12:00:00.000Z', saleId: null, legacyId: '9:1' },
  ],
  expenses: [
    { id: 'e1', description: 'Peças', amount: 100, kind: 'despesa', createdAt: '2026-12-30T15:00:00.000Z' },
    { id: 'e2', description: 'Troco', amount: 50, kind: 'suprimento', createdAt: '2026-12-30T15:00:00.000Z' },
  ],
  subscriptions: [], customers: [], users: [], notifications: [], compatibilities: [],
  cashSessions: [], panelCredits: 0, settings: { shopName: "Kactu's" },
  nextOrderNumber: 10, nextSaleNumber: 10, nextDeviceSaleNumber: 2, dataEpoch: 0,
};

const rep = report.computeFinancialReport(db, { start: '2026-12-30', end: '2026-12-30' });

t('OS do dia pela entrada, histórica separada', () => {
  assert.equal(rep.os.count, 3);
  assert.equal(rep.os.faturado, 890);
  assert.equal(rep.os.legacy.count, 1);
  assert.equal(rep.os.legacy.total, 250);
  assert.equal(rep.os.pdv.total, 640);
  assert.equal(rep.os.aReceber, 80);
});

t('recebido de OS no caixa sem duplicar venda comum/aparelho/UniTV', () => {
  assert.equal(rep.os.recebidoCaixa, 504); // 540 * 560/600
  assert.equal(rep.vendaComum.total, 36);
  assert.equal(rep.aparelho.total, 500);
  assert.equal(rep.aparelho.historico.total, 400);
  assert.equal(rep.unitv.total, 30);
  assert.equal(rep.totalGeralCaixa, 1070);
  assert.equal(rep.despesas.resultadoCaixa, 1020);
});

t('lucro só com custo conhecido e cobertura', () => {
  assert.equal(rep.os.profitKnown, 360); // (280-100)*2
  assert.equal(rep.os.itemsSemCusto, 2);
  assert.ok(Math.abs(rep.os.profitCoverage - 560 / 890) < 0.001);
  assert.equal(rep.partsByQty[0].name, 'Tela A15');
  assert.equal(rep.partsByQty[0].qty, 2);
});

t('comparação com período anterior e mês', () => {
  assert.equal(rep.previous.osFaturado, 280);
  const month = report.computeFinancialReport(db, report.monthPeriod('2026-12-30'));
  assert.equal(month.os.count, 4);
  assert.ok(report.reportCsv(rep).includes('Tela A15'));
});

t('lista de compras: mínimo/alvo/giro e total estimado', () => {
  const items = shopping.buildShoppingList(db, db.products, 30, '2026-12-30');
  assert.equal(items.length, 2); // película em dia fica fora
  const tela = items.find((i) => i.productId === 'p1');
  assert.equal(tela.consumption, 3); // 2 hoje + 1 ontem nas OS
  assert.equal(tela.suggestedQty, 4); // alvo 5 - estoque 1
  const capinha = items.find((i) => i.productId === 'p2');
  assert.equal(capinha.suggestedQty, 6); // alvo padrão dobro do mínimo (6) - 0
  const total = shopping.shoppingTotal(items);
  assert.equal(total.total, 4 * 100 + 6 * 10);
  const text = shopping.shoppingText("Kactu's", items, 30, '2026-12-30');
  assert.ok(text.includes('Fornecedor X'));
  assert.ok(text.includes('Total estimado'));
});

t('sem produto cadastrado, lista vazia sem quebrar', () => {
  assert.deepEqual(shopping.buildShoppingList(db, [], 15, '2026-12-30'), []);
});

t('normalize guarda custo da peça, alvo/fornecedor e lista salva', () => {
  const normalized = store.normalizeDB({
    ...db,
    settings: {
      shopName: "Kactu's",
      shoppingList: { items: [{ name: 'Tela', qty: 2, unitCost: 100 }], windowDays: 90, savedAt: '2026-12-30T20:00:00.000Z', savedBy: 'Dono' },
    },
  });
  assert.equal(normalized.orders[0].parts[0].cost, 100);
  assert.equal(normalized.orders[1].parts[0].cost, null);
  assert.equal(normalized.products[0].targetStock, 5);
  assert.equal(normalized.products[0].supplier, 'Fornecedor X');
  assert.equal(normalized.settings.shoppingList.items[0].qty, 2);
  assert.equal(normalized.settings.shoppingList.windowDays, 90);
});

console.log(`\n${n} testes do relatório/lista de compras passaram.`);
