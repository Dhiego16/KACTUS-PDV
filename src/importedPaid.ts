// OS importada do SHOficina já paga lá (31/12/2026): o dinheiro
// entrou na loja, mas não existe venda no caixa do PDV. Painel do
// dono, fechamento do dia e relatório financeiro usam ESTA regra
// única para contar igual, sem duplicar:
// - legacyId + paid + total > 0;
// - data = entrega (deliveredAt) ou mudança de status;
// - forma conhecida entra pela forma; sem forma ainda (OS mais nova
//   que o backup/sync) entra como "Não informado" — paga é paga,
//   não some do painel esperando a forma chegar;
// - OS cobrada por venda do PDV fica fora (já contou na venda).
import type { DB, ServiceOrder } from './types';
import { dayISO, orderTotal } from './store';

export function importedPaidMethod(o: ServiceOrder): string {
  const m = (o.paymentMethod || '').trim();
  return m || 'Não informado';
}

export function importedPaidDay(o: ServiceOrder): string {
  return dayISO(o.deliveredAt || o.statusChangedAt || '');
}

export function importedPaidOrders(
  db: Pick<DB, 'orders' | 'sales'>,
  inRange: (day: string) => boolean,
): ServiceOrder[] {
  const coveredBySale = new Set<string>();
  for (const s of db.sales) {
    if (s.orderId) coveredBySale.add(s.orderId);
    for (const id of s.orderIds || []) coveredBySale.add(id);
    for (const i of s.items) if (i.orderId) coveredBySale.add(i.orderId);
  }
  return db.orders.filter((o) => o.legacyId && o.paid
    && !coveredBySale.has(o.id)
    && orderTotal(o) > 0
    && inRange(importedPaidDay(o)));
}

export function importedPaidTotal(orders: ServiceOrder[]): number {
  return orders.reduce((sum, o) => sum + orderTotal(o), 0);
}
