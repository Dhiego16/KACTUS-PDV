// Cliente da Nova OS digitando + limpeza da importação UniTV
// (28/12/2026): só parecido aparece, sem nome igual vem o botão de
// novo cliente, e a limpeza só tira quem a importação criou.
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const out = join(tmpdir(), 'kactus-customer-search-test.mjs');
buildSync({ entryPoints: ['src/customerSearch.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const cs = await import(out + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const customers = [
  { id: 'c1', name: 'José Ivanilson', phone: '62999990001', createdAt: '2026-01-10T12:00:00.000Z' },
  { id: 'c2', name: 'Ivanildo da Silva Santos', phone: '62999990002', createdAt: '2026-02-10T12:00:00.000Z' },
  { id: 'c3', name: 'Maria Souza', phone: '62988880003', createdAt: '2026-03-10T12:00:00.000Z' },
];

t('sem digitar (ou 1 letra) não despeja a base inteira', () => {
  assert.deepEqual(cs.searchCustomers(customers, ''), []);
  assert.deepEqual(cs.searchCustomers(customers, 'i'), []);
});

t('digitando aparece só parecido, sem acento nem caixa', () => {
  assert.deepEqual(cs.searchCustomers(customers, 'jose').map((c) => c.id), ['c1']);
  assert.deepEqual(cs.searchCustomers(customers, 'IVANILDO').map((c) => c.id), ['c2']);
  assert.deepEqual(cs.searchCustomers(customers, 'ivan').map((c) => c.id).sort(), ['c1', 'c2']);
  assert.deepEqual(cs.searchCustomers(customers, 'maria souza').map((c) => c.id), ['c3']);
  assert.deepEqual(cs.searchCustomers(customers, '99990002').map((c) => c.id), ['c2']);
});

t('nome igual existe x nome novo (botão de adicionar)', () => {
  assert.equal(cs.hasExactCustomer(customers, 'jose ivanilson'), true);
  assert.equal(cs.hasExactCustomer(customers, 'Ivanildo'), false);
  assert.equal(cs.hasExactCustomer(customers, 'Pessoa Nova'), false);
});

const IMPORT_AT = '2026-12-28T23:20:00.000Z';
const db = {
  customers: [
    // Criado pela importação: mesmo instante da assinatura, sem OS.
    { id: 'imp1', name: 'Assinante Um', phone: '62911110001', createdAt: IMPORT_AT },
    { id: 'imp2', name: 'Assinante Dois', phone: '62911110002', createdAt: IMPORT_AT },
    // Já era cliente da assistência antes da importação.
    { id: 'old1', name: 'Cliente Antigo', phone: '62911110003', createdAt: '2026-05-01T12:00:00.000Z' },
    // Criado hoje, mas em outro instante: sem certeza, fica.
    { id: 'inc1', name: 'Cliente de Hoje', phone: '62911110004', createdAt: '2026-12-28T14:00:00.000Z' },
    // Importado, mas já tem OS: fica.
    { id: 'impOs', name: 'Assinante com OS', phone: '62911110005', createdAt: IMPORT_AT },
    // Cliente comum, sem assinatura.
    { id: 'c9', name: 'Cliente Comum', phone: '62911110006', createdAt: '2026-06-01T12:00:00.000Z' },
  ],
  subscriptions: [
    { id: 's1', customerId: 'imp1', name: 'Assinante Um', phone: '62911110001', plan: 'mensal', price: 30, startedAt: '2026-12-01', expiresAt: '2027-01-01', username: 'u1', createdAt: IMPORT_AT },
    { id: 's2', customerId: 'imp2', plan: 'mensal', price: 30, startedAt: '2026-12-01', expiresAt: '2027-01-01', username: 'u2', createdAt: IMPORT_AT },
    { id: 's3', customerId: 'old1', plan: 'mensal', price: 30, startedAt: '2026-12-01', expiresAt: '2027-01-01', username: 'u3', createdAt: IMPORT_AT },
    { id: 's4', customerId: 'inc1', plan: 'mensal', price: 30, startedAt: '2026-12-01', expiresAt: '2027-01-01', username: 'u4', createdAt: IMPORT_AT },
    { id: 's5', customerId: 'impOs', plan: 'mensal', price: 30, startedAt: '2026-12-01', expiresAt: '2027-01-01', username: 'u5', createdAt: IMPORT_AT },
  ],
  orders: [{ id: 'o1', customerId: 'impOs' }],
  sales: [],
};

t('limpeza só marca quem a importação criou; antigo e incerto ficam', () => {
  const plan = cs.planImportedUnitvCleanup(db);
  assert.deepEqual(plan.safeIds.sort(), ['imp1', 'imp2']);
  assert.deepEqual(plan.uncertainIds.sort(), ['impOs', 'inc1']);
  assert.deepEqual(plan.keptLinkedIds, ['old1']);
});

t('seletor da assistência já esconde importado, mesmo antes de limpar', () => {
  assert.deepEqual(
    cs.assistanceCustomers(db).map((c) => c.id).sort(),
    ['c9', 'impOs', 'inc1', 'old1'],
  );
});

t('limpar remove só seguro, assinatura fica e vínculo legado solta', () => {
  const r = cs.applyImportedUnitvCleanup(db);
  assert.equal(r.customersBefore, 6);
  assert.equal(r.customersAfter, 4);
  assert.equal(r.removed, 2);
  assert.equal(r.uncertain, 2);
  assert.equal(r.subscriptions.length, 5);
  assert.equal(r.subscriptions.find((s) => s.id === 's1').customerId, undefined);
  assert.equal(r.subscriptions.find((s) => s.id === 's3').customerId, 'old1');
});

t('Nova OS usa busca digitando e botão de novo cliente, sem select gigante', () => {
  const orders = readFileSync('src/components/Orders.tsx', 'utf8');
  assert.ok(orders.includes('Digite o nome do cliente'));
  assert.ok(orders.includes('Adicionar novo cliente'));
  assert.ok(orders.includes('assistanceCustomers'));
  assert.ok(!orders.includes('db.customers.map((c) => <option'));
  const subs = readFileSync('src/components/Subscriptions.tsx', 'utf8');
  assert.ok(subs.includes('Limpar clientes do UniTV'));
});

console.log(`customerSearch: ${n} testes ok`);
