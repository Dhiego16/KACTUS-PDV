// Testes das ideias 3/4/5 (27/12/2026): fechamento do dia, cliente
// que sumiu e foto do aparelho na OS.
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
const dayClose = await bundle('src/dayClose.ts', 'kactus-dayclose-test.mjs');
const dormant = await bundle('src/dormant.ts', 'kactus-dormant-test.mjs');
const photo = await bundle('src/photo.ts', 'kactus-photo-test.mjs');
const store = await bundle('src/store.ts', 'kactus-store3-test.mjs');

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const db = {
  settings: { shopName: "Kactu's" },
  sales: [
    { id: 's1', number: 1, items: [{ productId: 'p1', name: 'Capinha', price: 50, qty: 1 }], subtotal: 50, discount: 0, total: 50, paymentMethod: 'Pix', change: 0, orderId: null, orderIds: [], customerId: 'c2', cashier: 'A', createdAt: '2026-12-27T15:00:00.000Z' },
    { id: 's2', number: 2, items: [{ productId: 'x', name: 'OS #1001', price: 200, qty: 1, orderId: 'o1' }, { productId: 'p2', name: 'Película', price: 30, qty: 1 }], subtotal: 230, discount: 0, total: 230, paymentMethod: 'Dinheiro', change: 0, orderId: 'o1', orderIds: ['o1'], customerId: 'c1', cashier: 'A', createdAt: '2026-12-27T18:00:00.000Z' },
    { id: 's3', number: 3, items: [], subtotal: 999, discount: 0, total: 999, paymentMethod: 'Pix', change: 0, orderId: null, orderIds: [], customerId: null, cashier: 'A', createdAt: '2026-12-26T15:00:00.000Z' },
    // 22h30 em Brasília = dia 27 local, 28 em UTC: conta no dia 27.
    { id: 's4', number: 4, items: [], subtotal: 20, discount: 0, total: 20, paymentMethod: 'Cartão de crédito', change: 0, orderId: null, orderIds: [], customerId: null, cashier: 'A', createdAt: '2026-12-28T01:30:00.000Z' },
  ],
  orders: [
    { id: 'o1', number: 1001, customerId: 'c1', deviceBrand: 'Samsung', deviceModel: 'Galaxy A15', deliveredAt: '2026-12-27T17:00:00.000Z', createdAt: '2026-12-20T15:00:00.000Z' },
    { id: 'o2', number: 900, customerId: 'cOld', deviceBrand: 'Apple', deviceModel: 'iPhone 11', deliveredAt: '2026-01-10T15:00:00.000Z', createdAt: '2026-01-05T15:00:00.000Z' },
    { id: 'o3', number: 901, customerId: 'cOlder', deviceBrand: 'Xiaomi', deviceModel: 'Redmi 12', deliveredAt: '2025-08-10T15:00:00.000Z', createdAt: '2025-08-05T15:00:00.000Z' },
  ],
  expenses: [
    { id: 'e1', description: 'Lanche', amount: 40, kind: 'despesa', createdAt: '2026-12-27T16:00:00.000Z' },
    { id: 'e2', description: 'Sangria', amount: 100, kind: 'sangria', createdAt: '2026-12-27T19:00:00.000Z' },
    { id: 'e3', description: 'Troco', amount: 30, kind: 'suprimento', createdAt: '2026-12-27T13:00:00.000Z' },
  ],
  cashSessions: [
    { id: 'cs1', openedAt: '2026-12-27T12:00:00.000Z', closedAt: null, openingBalance: 100, closingBalance: null, openedBy: 'A', closedBy: null },
  ],
  customers: [
    { id: 'c1', name: 'Recente', phone: '62999990001', createdAt: '2026-12-01T00:00:00.000Z' },
    { id: 'cOld', name: 'Sumido', phone: '62999990002', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'cOlder', name: 'Mais Sumido', phone: '62999990003', createdAt: '2025-01-01T00:00:00.000Z' },
    { id: 'cCalled', name: 'Já Chamado', phone: '62999990004', createdAt: '2025-01-01T00:00:00.000Z', lastContactedAt: '2026-12-20T15:00:00.000Z' },
  ],
};
db.orders.push({ id: 'o4', number: 902, customerId: 'cCalled', deviceBrand: 'Moto', deviceModel: 'G84', deliveredAt: '2026-01-15T15:00:00.000Z', createdAt: '2026-01-10T15:00:00.000Z' });

t('fechamento soma vendas do dia por forma, no fuso de Brasília', () => {
  const c = dayClose.computeDayClose(db, '2026-12-27');
  assert.equal(c.salesCount, 3);
  assert.equal(c.salesTotal, 300);
  assert.deepEqual(c.byMethod.map((x) => [x.method, x.total]), [['Dinheiro', 230], ['Pix', 50], ['Cartão de crédito', 20]]);
});

t('fechamento conta OS entregue e recebido de OS sem misturar película', () => {
  const c = dayClose.computeDayClose(db, '2026-12-27');
  assert.equal(c.deliveredCount, 1);
  assert.equal(c.osReceived, 200);
  assert.equal(c.osReceivedCount, 1);
});

t('gaveta esperada: fundo + dinheiro + suprimento − despesa − sangria', () => {
  const c = dayClose.computeDayClose(db, '2026-12-27');
  assert.equal(c.expectedCash, 100 + 230 + 30 - 40 - 100);
});

t('dia vazio mostra zeros, sem inventar número', () => {
  const c = dayClose.computeDayClose(db, '2026-12-25');
  assert.equal(c.salesCount, 0);
  assert.equal(c.salesTotal, 0);
  assert.equal(c.expectedCash, 0);
  assert.match(dayClose.dayCloseText(c, "Kactu's"), /Fechamento do dia 25\/12\/2026/);
});

t('cliente sumido: mais de 6 meses, mais antigo primeiro, já chamado fora', () => {
  const list = dormant.dormantCustomers(db, new Date('2026-12-27T15:00:00.000Z'));
  assert.deepEqual(list.map((x) => x.customer.id), ['cOlder', 'cOld']);
  assert.match(list[1].lastLabel, /OS #900/);
});

t('mensagem de retorno usa primeiro nome e a loja', () => {
  assert.match(dormant.dormantMessage('Maria Silva', "Kactu's"), /Olá Maria!/);
});

t('foto válida passa; grande, errada e excesso são cortados na normalização', () => {
  const ok = { id: 'f1', dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(1000), createdAt: '2026-12-27T15:00:00.000Z' };
  const big = { id: 'f2', dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(photo.MAX_PHOTO_CHARS), createdAt: '' };
  const wrong = { id: 'f3', dataUrl: 'data:text/html;base64,AAAA', createdAt: '' };
  assert.equal(photo.isValidOrderPhoto(ok), true);
  assert.equal(photo.isValidOrderPhoto(big), false);
  assert.equal(photo.isValidOrderPhoto(wrong), false);
  assert.equal(photo.normalizePhotos([ok, ok, ok, ok, ok, wrong]).length, photo.MAX_PHOTOS_PER_ORDER);
  assert.deepEqual(photo.normalizePhotos(undefined), []);
});

t('normalizeDB preserva foto válida e último contato, descarta lixo', () => {
  const ok = { id: 'f1', dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(100), createdAt: '2026-12-27T15:00:00.000Z' };
  const normalized = store.normalizeDB({
    customers: [{ id: 'c1', name: 'A', phone: '1', createdAt: '', lastContactedAt: '2026-12-20T00:00:00.000Z' }],
    orders: [{ id: 'o1', number: 1, photos: [ok, { id: 'x', dataUrl: 'http://evil', createdAt: '' }] }],
  });
  assert.equal(normalized.customers[0].lastContactedAt, '2026-12-20T00:00:00.000Z');
  assert.equal(normalized.orders[0].photos.length, 1);
});

console.log(`\n${n} testes de fechamento/sumido/foto passaram.`);
