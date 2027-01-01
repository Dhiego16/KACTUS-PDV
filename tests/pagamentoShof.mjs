// Pagamento da OS do SHOficina (31/12/2026): forma vem no pacote,
// histórico vazio é preenchido, forma do PDV manda, importada paga
// entra no fechamento/relatório do dia sem duplicar venda do PDV.
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const bundle = (entry, name) => {
  const out = join(tmpdir(), name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return import(out + '?v=' + Date.now());
};
const shof = await bundle('src/shoficina.ts', 'kactus-pag-shof-test.mjs');
const dayClose = await bundle('src/dayClose.ts', 'kactus-pag-dayclose-test.mjs');
const report = await bundle('src/report.ts', 'kactus-pag-report-test.mjs');
const store = await bundle('src/store.ts', 'kactus-pag-store-test.mjs');

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };
const clone = (x) => structuredClone(x);
const opts = { today: '2026-12-31', nowISO: '2026-12-31T12:00:00.000Z' };

const ordem = (over = {}) => ({
  legacyId: '7001', legacyCustomerId: '1', entrada: '2026-12-28', saida: '2026-12-31',
  pronto: '', previsto: '', situacao: 'Equipamento entregue reparado',
  aparelho: 'Celular', marca: 'Marca', modelo: 'Modelo', serie: '', defeito: 'Tela',
  laudo: '', obsServico: '', pagamento: '', pagamentoData: '',
  parts: [{ legacyProductId: '', name: 'Tela', price: 200, qty: 1 }],
  totalPecas: 200, totalMao: 0, totalOutros: 0, somaParts: 200, ...over,
});
const pacote = (ordens) => ({
  formato: 'kactus-pdv-shoficina-v1', geradoEm: '2026-12-31', origem: 'teste',
  clientes: [{ legacyId: '1', name: 'Cliente Um', phone: '62999998888', cpf: '', createdAt: '2026-01-10' }],
  produtos: [], ordens,
});

t('OS nova importada já paga nasce com forma (dividido composto) e paga', () => {
  const r = shof.mergeShofSync({ customers: [], products: [], orders: [] },
    pacote([ordem({ pagamento: 'Pix + Cartão de crédito', pagamentoData: '2026-12-31' })]), {}, opts);
  const os = r.orders.find((o) => o.legacyId === '7001');
  assert.equal(os.paymentMethod, 'Pix + Cartão de crédito');
  assert.equal(os.paid, true);
});

t('histórico vazio é preenchido no sync; forma já lançada no PDV manda', () => {
  const base = shof.mergeShofImport({ customers: [], products: [], orders: [] }, pacote([ordem()]), opts);
  const estado = shof.mergeShofSync(base, pacote([ordem()]), {}, opts).novoEstado;
  const p = pacote([ordem({ pagamento: 'Cartão de débito', pagamentoData: '2026-12-31' })]);

  const vazio = clone(base);
  vazio.orders[0].paymentMethod = '';
  vazio.orders[0].paid = false;
  const r1 = shof.mergeShofSync(vazio, p, estado, opts);
  assert.equal(r1.orders[0].paymentMethod, 'Cartão de débito');
  assert.equal(r1.orders[0].paid, true);
  assert.equal(r1.stats.osAtualizadas, 1);
  assert.equal(r1.stats.conflitos, 0, 'preencher forma não gera conflito em massa');

  // Forma já preenchida do backup atual antes do sync da loja:
  // PDV igual ao pacote aceita baseline sem conflito nem sobrescrever.
  const prePreenchido = clone(r1);
  const rPre = shof.mergeShofSync(prePreenchido, p, estado, opts);
  assert.equal(rPre.stats.conflitos, 0);
  assert.equal(rPre.orders[0].paymentMethod, 'Cartão de débito');

  const cobrado = clone(base);
  cobrado.orders[0].paymentMethod = 'Dinheiro';
  const r2 = shof.mergeShofSync(cobrado, p, estado, opts);
  assert.equal(r2.orders[0].paymentMethod, 'Dinheiro');
});

t('conflito em outro campo não impede preencher forma vazia', () => {
  const base = shof.mergeShofImport({ customers: [], products: [], orders: [] }, pacote([ordem()]), opts);
  const estado = shof.mergeShofSync(base, pacote([ordem()]), {}, opts).novoEstado;
  const db = clone(base);
  db.orders[0].defect = 'Defeito corrigido no PDV';
  db.orders[0].paymentMethod = '';
  const p = pacote([ordem({ laudo: 'Laudo novo', pagamento: 'Pix', pagamentoData: '2026-12-31' })]);
  const r = shof.mergeShofSync(db, p, estado, opts);
  assert.equal(r.stats.conflitos, 1);
  assert.equal(r.orders[0].defect, 'Defeito corrigido no PDV');
  assert.equal(r.orders[0].paymentMethod, 'Pix');
  assert.equal(r.orders[0].paid, true);
});

const dbDia = () => ({
  settings: { shopName: "Kactu's" },
  sales: [
    { id: 's1', number: 1, items: [{ productId: null, name: 'OS #7003', price: 100, qty: 1, orderId: 'o3' }], subtotal: 100, discount: 0, total: 100, paymentMethod: 'Pix', change: 0, orderId: 'o3', orderIds: ['o3'], customerId: null, cashier: 'A', createdAt: '2026-12-31T16:00:00.000Z' },
  ],
  orders: [
    { id: 'o1', number: 7001, legacyId: '7001', customerId: 'c1', status: 'Entregue', paid: true, paymentMethod: 'Dinheiro', laborCost: 0, discount: 0, parts: [{ productId: '', name: 'Tela', price: 200, qty: 1 }], deliveredAt: '2026-12-31T15:00:00.000Z', statusChangedAt: '2026-12-31T15:00:00.000Z', createdAt: '2026-12-28T15:00:00.000Z' },
    { id: 'o2', number: 7002, legacyId: '7002', customerId: 'c1', status: 'Entregue', paid: true, paymentMethod: 'Pix + Cartão de crédito', laborCost: 0, discount: 0, parts: [{ productId: '', name: 'Bateria', price: 150, qty: 1 }], deliveredAt: '2026-12-31T15:00:00.000Z', statusChangedAt: '2026-12-31T15:00:00.000Z', createdAt: '2026-12-28T15:00:00.000Z' },
    // Cobrada por venda do PDV: já contou na venda, não duplica.
    { id: 'o3', number: 7003, legacyId: '7003', customerId: 'c1', status: 'Entregue', paid: true, paymentMethod: 'Pix', laborCost: 0, discount: 0, parts: [{ productId: '', name: 'Conector', price: 100, qty: 1 }], deliveredAt: '2026-12-31T15:00:00.000Z', statusChangedAt: '2026-12-31T15:00:00.000Z', createdAt: '2026-12-28T15:00:00.000Z' },
    // Sem forma conhecida ainda: paga entra como "Não informado".
    { id: 'o4', number: 7004, legacyId: '7004', customerId: 'c1', status: 'Entregue', paid: true, paymentMethod: '', laborCost: 0, discount: 0, parts: [{ productId: '', name: 'X', price: 999, qty: 1 }], deliveredAt: '2026-12-31T15:00:00.000Z', statusChangedAt: '2026-12-31T15:00:00.000Z', createdAt: '2026-12-28T15:00:00.000Z' },
  ],
  expenses: [], cashSessions: [], customers: [], products: [], deviceSales: [],
  subscriptions: [], users: [], notifications: [], compatibilities: [],
  panelCredits: 0, nextOrderNumber: 10, nextSaleNumber: 10, nextDeviceSaleNumber: 2, dataEpoch: 0,
});

t('fechamento do dia inclui importada paga por forma, sem duplicar venda', () => {
  const c = dayClose.computeDayClose(dbDia(), '2026-12-31');
  assert.equal(c.importedPaidCount, 3);
  assert.equal(c.importedPaidTotal, 1349);
  assert.equal(c.salesTotal, 1449);
  assert.equal(c.osReceived, 1449);
  assert.deepEqual(c.byMethod.map((x) => [x.method, x.total]),
    [['Dinheiro', 200], ['Pix', 100], ['Não informado', 999], ['Pix + Cartão de crédito', 150]]);
  // Só o dinheiro inteiro entra na gaveta esperada.
  assert.equal(c.expectedCash, 200);
  assert.match(dayClose.dayCloseText(c, "Kactu's"), /OS importadas já pagas: 3/);
});

t('relatório financeiro inclui importada paga no recebido e nas formas', () => {
  const rep = report.computeFinancialReport(dbDia(), { start: '2026-12-31', end: '2026-12-31' });
  assert.equal(rep.caixa.recebido, 1449);
  assert.equal(rep.os.recebidoCaixa, 1449);
  assert.equal(rep.os.recebidoCount, 4);
  const porForma = Object.fromEntries(rep.caixa.byPayment.map((x) => [x.method, x.total]));
  assert.equal(porForma.Dinheiro, 200);
  assert.equal(porForma.Pix, 100);
  assert.equal(porForma['Pix + Cartão de crédito'], 150);
  assert.equal(porForma['Não informado'], 999);
});

t('painel do dono soma importada paga hoje/mês e CSV do dia inclui', () => {
  const dash = readFileSync('src/components/Dashboard.tsx', 'utf8');
  // Varredura única (01/01/2027): hoje/mês saem da mesma lista.
  assert.match(dash, /importedPaidOrders\(db, \(\) => true\)/);
  assert.match(dash, /x\.day === today/);
  assert.match(dash, /x\.day\.slice\(0, 7\) === month/);
  assert.match(dash, /Recebido hoje \(vendas \+ OS importadas pagas\)/);
  assert.match(dash, /Recebido no mês \(vendas \+ OS importadas pagas\)/);
  const csv = store.dayReportCsv('2026-12-31', dbDia().sales, [],
    [{ number: 7004, total: 999, paymentMethod: 'Não informado' }]);
  assert.match(csv, /OS importadas já pagas/);
  assert.match(csv, /Total recebido no dia;;"1099,00"/);
});
