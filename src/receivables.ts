import type { DB, Notification, Receivable, ReceivableInstallment, Sale } from './types';
import { isUnitvSendTime, validWhatsappPhone } from './unitvNotices';
import { brl as money } from './store';

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const installmentOpen = (i: ReceivableInstallment) => Math.max(0, round2(i.amount - i.paidAmount));
export const receivablePaid = (r: Receivable) => round2(r.installments.reduce((s, i) => s + i.paidAmount, 0));
export const receivableOpen = (r: Receivable) => r.status === 'cancelada' ? 0 : Math.max(0, round2(r.totalAmount - receivablePaid(r)));
export function deriveStatus(r: Receivable): Receivable['status'] {
  if (r.status === 'cancelada') return 'cancelada';
  const paid = receivablePaid(r);
  if (paid >= r.totalAmount - 0.004) return 'paga';
  return paid > 0 ? 'parcial' : 'aberta';
}
export function splitInstallments(total: number, count: number, firstDue: string, intervalDays: number, idBase: string): ReceivableInstallment[] {
  const n = Math.max(1, Math.min(60, Math.floor(count || 1)));
  const base = Math.floor((total / n) * 100) / 100;
  const out: ReceivableInstallment[] = [];
  let allocated = 0;
  for (let k = 0; k < n; k += 1) {
    const amount = k === n - 1 ? round2(total - allocated) : base;
    allocated = round2(allocated + amount);
    const due = new Date(`${firstDue}T12:00:00`);
    if (intervalDays === 0) due.setMonth(due.getMonth() + k);
    else due.setDate(due.getDate() + intervalDays * k);
    out.push({
      id: `${idBase}-p${k + 1}`, number: k + 1, amount,
      dueDate: due.toISOString().slice(0, 10), paidAmount: 0, payments: [],
    });
  }
  return out;
}
export function receivableSummary(db: DB, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const in7 = new Date(now.getTime() + 7 * 86400000).toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  let open = 0; let overdue = 0; let dueNext7 = 0; let receivedMonth = 0; let openCount = 0;
  for (const r of db.receivables) {
    if (r.status === 'cancelada') continue;
    const o = receivableOpen(r); open += o; if (o > 0) openCount += 1;
    for (const i of r.installments) {
      const io = installmentOpen(i);
      if (io > 0 && i.dueDate < today) overdue += io;
      if (io > 0 && i.dueDate >= today && i.dueDate <= in7) dueNext7 += io;
      for (const p of i.payments) if (p.paidAt.slice(0, 7) === month) receivedMonth += p.amount;
    }
  }
  return { open: round2(open), overdue: round2(overdue), dueNext7: round2(dueNext7), receivedMonth: round2(receivedMonth), openCount };
}
export function hasOpenReceivableFor(db: DB, sourceType: string, sourceId: string): boolean {
  return db.receivables.some((r) => r.sourceType === sourceType && r.sourceId === sourceId && receivableOpen(r) > 0);
}
/** Aplica baixa numa cópia; devolve venda de caixa para anexar (sem duplicar a original). */
export function applyReceivablePayment(
  receivable: Receivable, installmentId: string, amount: number, method: string,
  cashier: string, saleNumber: number, now = new Date(),
): { receivable: Receivable; sale: Sale } {
  const inst = receivable.installments.find((i) => i.id === installmentId);
  if (!inst) throw new Error('Parcela não encontrada.');
  const open = installmentOpen(inst);
  const value = round2(amount);
  if (!(value > 0) || value > open + 0.004) throw new Error(`Valor deve ser entre R$ 0,01 e ${money(open)}.`);
  const saleId = `sale-rec-${inst.id}-${inst.payments.length + 1}-${now.getTime()}`;
  const payment = { id: `pay-${saleId}`, amount: value, method, paidAt: now.toISOString(), saleId, cashier };
  const next: Receivable = {
    ...receivable,
    installments: receivable.installments.map((i) => i.id === installmentId
      ? { ...i, paidAmount: round2(i.paidAmount + value), payments: [...i.payments, payment] }
      : i),
  };
  next.status = deriveStatus(next);
  const sale: Sale = {
    id: saleId, number: saleNumber,
    items: [{
      productId: '', name: `Recebimento ${receivable.sourceLabel} — parcela ${inst.number}/${receivable.installments.length}`,
      price: value, qty: 1,
      orderId: receivable.sourceType === 'os' ? receivable.sourceId : undefined,
      receivableId: receivable.id,
      deviceSaleId: receivable.sourceType === 'aparelho' ? receivable.sourceId : undefined,
    }],
    subtotal: value, discount: 0, total: value, paymentMethod: method, change: 0,
    orderId: receivable.sourceType === 'os' ? receivable.sourceId : null,
    orderIds: receivable.sourceType === 'os' ? [receivable.sourceId] : [],
    customerId: receivable.customerId || null, cashier, createdAt: now.toISOString(),
  };
  return { receivable: next, sale };
}
export function receivableReminderId(installmentId: string, day: string): string {
  return `lembrete-conta-${installmentId}-${day}`;
}
export function buildReceivableReminder(r: Receivable, inst: ReceivableInstallment, now = new Date()): Notification | null {
  if (!validWhatsappPhone(r.customerPhone) || installmentOpen(inst) <= 0 || r.status === 'cancelada') return null;
  const first = (r.customerName || '').trim().split(/\s+/)[0] || '';
  const due = inst.dueDate.split('-').reverse().join('/');
  const message = `Olá${first ? `, ${first}` : ''}! Aqui é da Kactu's Assistência Técnica. Passando para lembrar da parcela ${inst.number}/${r.installments.length} de ${r.sourceLabel}, no valor de ${money(installmentOpen(inst))}, com vencimento em ${due}. Qualquer dúvida, é só chamar. Obrigado!`;
  return {
    id: receivableReminderId(inst.id, now.toISOString().slice(0, 10)),
    kind: 'os', reminderType: 'conta-receber', receivableId: r.id, installmentId: inst.id,
    orderId: r.sourceType === 'os' ? r.sourceId : '', orderNumber: 0,
    phone: r.customerPhone, message, status: 'pendente', createdAt: now.toISOString(),
  };
}
export function receivableReminderSendable(n: Notification, db: DB, now = new Date()): boolean {
  if (n.reminderType !== 'conta-receber' || n.status !== 'pendente') return false;
  if (!validWhatsappPhone(n.phone) || !isUnitvSendTime(now)) return false;
  if (now.getTime() - new Date(n.createdAt).getTime() > 4 * 86400000) return false;
  const r = db.receivables.find((x) => x.id === n.receivableId);
  const inst = r?.installments.find((i) => i.id === n.installmentId);
  return !!r && !!inst && r.status !== 'cancelada' && installmentOpen(inst) > 0;
}
