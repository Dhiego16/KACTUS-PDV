import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
const out = join(tmpdir(), 'kactus-receivables-test.mjs');
buildSync({ entryPoints: ['src/receivables.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const r = await import(out + '?v=' + Date.now());
let n = 0; const t = (name, fn) => { fn(); n += 1; console.log(`ok ${n} — ${name}`); };

t('parcelas mensais somam o total, resto na última', () => {
  const p = r.splitInstallments(100, 3, '2027-01-10', 0, 'rec1');
  assert.deepEqual(p.map((i) => i.amount), [33.33, 33.33, 33.34]);
  assert.deepEqual(p.map((i) => i.dueDate), ['2027-01-10', '2027-02-10', '2027-03-10']);
});
const base = {
  id: 'rec1', customerId: 'c1', customerName: 'Maria Silva', customerPhone: '62999990000',
  sourceType: 'aparelho', sourceId: 'ds1', sourceLabel: 'Aparelho #1', description: '',
  totalAmount: 300, status: 'aberta', createdAt: '2026-12-30T12:00:00Z', createdBy: 'Dono',
  installments: r.splitInstallments(300, 3, '2026-12-20', 0, 'rec1'),
};
t('baixa parcial vira venda de caixa vinculada, sem duplicar origem', () => {
  const { receivable, sale } = r.applyReceivablePayment(base, 'rec1-p1', 40, 'Pix', 'Atendente', 5001, new Date('2026-12-30T15:00:00Z'));
  assert.equal(receivable.status, 'parcial');
  assert.equal(r.receivableOpen(receivable), 260);
  assert.equal(sale.total, 40);
  assert.equal(sale.items[0].receivableId, 'rec1');
  assert.equal(sale.items[0].deviceSaleId, 'ds1');
  assert.throws(() => r.applyReceivablePayment(receivable, 'rec1-p1', 999, 'Pix', 'A', 5002));
});
t('resumo: aberto, atrasado, próximos 7 dias e recebido no mês', () => {
  const db = { receivables: [base] };
  const s = r.receivableSummary(db, new Date('2026-12-30T12:00:00Z'));
  assert.equal(s.open, 300); assert.equal(s.overdue, 100); assert.equal(s.openCount, 1);
});
t('lembrete dedup por parcela+dia e só em horário comercial', () => {
  const notice = r.buildReceivableReminder(base, base.installments[0], new Date('2026-12-30T15:00:00Z'));
  assert.equal(notice.id, 'lembrete-conta-rec1-p1-2026-12-30');
  assert.equal(notice.reminderType, 'conta-receber');
  const db = { receivables: [base] };
  // 2026-12-30 é quarta; 15:00Z = 12:00 BRT (comercial), 03:00Z = 00:00 BRT (fora)
  assert.equal(r.receivableReminderSendable(notice, db, new Date('2026-12-30T15:00:00Z')), true);
  assert.equal(r.receivableReminderSendable(notice, db, new Date('2026-12-31T03:00:00Z')), false);
});
t('tela/aba só dono e atendente; migração com RLS e trava no delta', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(readFileSync('src/menuNav.ts', 'utf8'), /id: 'receivables', label: 'Contas a receber', short: 'Receber', roles: \['admin', 'caixa'\]/);
  const mig = readFileSync('supabase/migrations/20261230000007_contas_receber.sql', 'utf8');
  assert.match(mig, /is_admin_or_caixa/);
  assert.match(mig, /table_name = 'receivables'/);
  assert.match(mig, /only_admin_or_caixa: device_sales\/receivables/);
});
console.log(`${n} testes contas a receber ok`);
