import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
const out = join(tmpdir(), 'kactus-commission-test.mjs');
buildSync({ entryPoints: ['src/commission.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const c = await import(out + '?v=' + Date.now());
let n = 0; const t = (name, fn) => { fn(); n += 1; console.log(`ok ${n} — ${name}`); };
const order = (over) => ({
  id: 'o1', number: 1001, customerId: 'c1', technicianId: 'tec1', status: 'Entregue', paid: true,
  laborCost: 0, discount: 0, parts: [], createdAt: '2026-12-01T12:00:00Z', deliveredAt: '2026-12-10T12:00:00Z', ...over,
});
t('separa serviço e peça com desconto proporcional', () => {
  const s = c.orderRevenueSplit(order({ discount: 20, parts: [
    { productId: 'p1', name: 'Tela', price: 100, qty: 1 },
    { productId: '', name: 'Troca de tela', price: 100, qty: 1 },
  ] }));
  assert.deepEqual(s, { service: 90, part: 90, total: 180 });
});
t('comissão só entregue+paga, regra pela vigência, sem técnico separado', () => {
  const db = {
    users: [{ id: 'tec1', name: 'Técnico Um', role: 'tecnico' }],
    commissionRules: [
      { id: 'r1', technicianId: 'tec1', technicianName: 'Técnico Um', servicePercent: 10, partPercent: 5, effectiveFrom: '2026-12-01', createdAt: '2026-12-01T00:00:00Z' },
      { id: 'r2', technicianId: 'tec1', technicianName: 'Técnico Um', servicePercent: 20, partPercent: 0, effectiveFrom: '2026-12-15', createdAt: '2026-12-15T00:00:00Z' },
    ],
    orders: [
      order({ parts: [{ productId: 'p1', name: 'Tela', price: 100, qty: 1 }, { productId: '', name: 'Serviço', price: 100, qty: 1 }] }),
      order({ id: 'o2', number: 1002, deliveredAt: '2026-12-20T12:00:00Z', parts: [{ productId: '', name: 'Serviço', price: 100, qty: 1 }] }),
      order({ id: 'o3', number: 1003, paid: false, parts: [{ productId: '', name: 'Serviço', price: 500, qty: 1 }] }),
      order({ id: 'o4', number: 1004, technicianId: '', legacyId: 'leg1', parts: [{ productId: '', name: 'Serviço', price: 80, qty: 1 }] }),
      order({ id: 'o5', number: 1005, status: 'Em reparo', warrantyOfOrderId: 'o1', createdAt: '2026-12-18T12:00:00Z', paid: false }),
    ],
  };
  const rows = c.computeCommission(db, { start: '2026-12-01', end: '2026-12-31' });
  const tec = rows.find((r) => r.technicianId === 'tec1');
  assert.equal(tec.delivered, 2); assert.equal(tec.produced, 300);
  assert.equal(tec.commission, 35); // 10%*100+5%*100 + 20%*100
  assert.equal(tec.rework, 1); assert.equal(tec.reworkOrders[0].originalNumber, 1001);
  const sem = rows.find((r) => r.technicianId === '');
  assert.equal(sem.technicianName, 'Sem técnico'); assert.equal(sem.commission, 0);
});
t('migração só dono e vínculo de garantia na tela da OS', () => {
  const mig = readFileSync('supabase/migrations/20261230000008_comissao.sql', 'utf8');
  assert.match(mig, /private\.is_admin\(\)/);
  assert.match(mig, /only_admin: users\/commission_rules/);
  assert.match(readFileSync('src/components/Orders.tsx', 'utf8'), /Retorno em garantia da OS/);
  assert.match(readFileSync('src/components/Dashboard.tsx', 'utf8'), /CommissionReport/);
});
console.log(`${n} testes comissão ok`);
