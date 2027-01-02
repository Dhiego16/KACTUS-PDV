// Resumo do dia do Dono (02/01/2027): contagem por forma sem gaveta,
// mesmas regras do Caixa/Painel, forma não informada separada.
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
const { computeDaySummary, daySummaryText } = await bundle('src/daySummary.ts', 'kactus-daysummary-test.mjs');
const { computeDayClose } = await bundle('src/dayClose.ts', 'kactus-daysummary-close-test.mjs');

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const sale = (id, total, paymentMethod, items, extra = {}) => ({
  id, number: 1, items, subtotal: total, discount: 0, total, paymentMethod,
  change: 0, orderId: null, orderIds: [], customerId: null, cashier: 'A',
  createdAt: '2027-01-02T15:00:00.000Z', ...extra,
});
const db = {
  settings: { shopName: "Kactu's" },
  sales: [
    sale('s1', 200, 'Pix', [{ productId: null, name: 'OS #1', price: 200, qty: 1, orderId: 'o1' }], { orderId: 'o1', orderIds: ['o1'] }),
    sale('s2', 90, 'Cartão de débito', [{ productId: 'p1', name: 'Capinha', price: 90, qty: 1 }]),
    sale('s3', 30, 'Dinheiro', [{ productId: null, name: 'UniTV', price: 30, qty: 1, subscriptionId: 'sub1' }]),
    sale('s4', 50, '', [{ productId: 'p2', name: 'Película', price: 50, qty: 1 }]),
    sale('s5', 999, 'Pix', [], { createdAt: '2027-01-01T15:00:00.000Z' }),
  ],
  orders: [
    // Importada paga no SHOficina, dividido composto, sem venda no PDV.
    { id: 'o9', legacyId: 'shof-9', number: 10500, paid: true, paymentMethod: 'Pix + Cartão de crédito',
      laborCost: 0, parts: [{ description: 'Tela', price: 300, qty: 1 }], discount: 0,
      deliveredAt: '2027-01-02T18:00:00.000Z', createdAt: '2026-12-20T15:00:00.000Z' },
    // Importada paga mas cobrada por venda do PDV: não duplica.
    { id: 'o1', legacyId: 'shof-1', number: 10499, paid: true, paymentMethod: 'Pix',
      laborCost: 0, parts: [{ description: 'Bateria', price: 200, qty: 1 }], discount: 0,
      deliveredAt: '2027-01-02T16:00:00.000Z', createdAt: '2026-12-20T15:00:00.000Z' },
  ],
  expenses: [
    { id: 'e1', description: 'Peças', amount: 70, kind: 'despesa', createdAt: '2027-01-02T16:00:00.000Z' },
    { id: 'e2', description: 'Sangria', amount: 100, kind: 'sangria', createdAt: '2027-01-02T17:00:00.000Z' },
  ],
  cashSessions: [],
};

t('contagem por forma: Pix, cartão débito/crédito, dinheiro', () => {
  const s = computeDaySummary(db, '2027-01-02');
  assert.equal(s.pix.total, 200);
  assert.equal(s.cartao.total, 90);
  assert.equal(s.cartaoDebito, 90);
  assert.equal(s.cartaoCredito, 0);
  assert.equal(s.dinheiro.total, 30);
});

t('dividido e não informado aparecem separados, nada some', () => {
  const s = computeDaySummary(db, '2027-01-02');
  assert.equal(s.dividido.total, 300);
  assert.equal(s.naoInformado.total, 50);
  assert.equal(s.totalEntrou, 670);
});

t('total bate com o fechamento do Caixa (mesma regra, sem duplicar importada)', () => {
  const s = computeDaySummary(db, '2027-01-02');
  const c = computeDayClose(db, '2027-01-02');
  assert.equal(s.totalEntrou, c.salesTotal);
});

t('de onde veio: OS, vendas e assinaturas somam o total', () => {
  const s = computeDaySummary(db, '2027-01-02');
  assert.equal(s.osEntregues.total, 500);
  assert.equal(s.osEntregues.count, 2);
  assert.equal(s.vendas.total, 140);
  assert.equal(s.assinaturas.total, 30);
  assert.equal(s.osEntregues.total + s.vendas.total + s.assinaturas.total, s.totalEntrou);
});

t('sobrou = entrou − despesas (sangria não é despesa)', () => {
  const s = computeDaySummary(db, '2027-01-02');
  assert.equal(s.despesasTotal, 70);
  assert.equal(s.sobrou, 600);
});

t('texto do resumo sem gaveta nem abertura de caixa', () => {
  const txt = daySummaryText(computeDaySummary(db, '2027-01-02'), "Kactu's");
  assert.match(txt, /Resumo do dia 02\/01\/2027/);
  assert.match(txt, /Forma não informada/);
  assert.doesNotMatch(txt, /gaveta|fundo de caixa|abertura/i);
});

t('tela só no login do Dono e sem gaveta', () => {
  const cash = readFileSync('src/components/CashRegister.tsx', 'utf8');
  assert.match(cash, /user\.role === 'admin' \? <DaySummary/);
  const tela = readFileSync('src/components/DaySummary.tsx', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(tela, /Resumo do dia/);
  assert.match(tela, /Ver outro dia/);
  assert.match(tela, /Imprimir resumo/);
  assert.doesNotMatch(tela, /gaveta|diferença|abrir caixa|fechar caixa/i);
});

console.log(`\n${n} testes do resumo do dia passaram`);
