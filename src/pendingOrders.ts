import type { Customer, DB, Notification, ServiceOrder, Settings, User } from './types';
import { brl, dayISO, fmtDate, orderTotal, todayISO } from './store';
import { isUnitvSendTime, validWhatsappPhone } from './unitvNotices';

/** OS parada (30/12/2026, ideia 1 escolhida pelo Dhiego).
 * Critérios rotulados na tela:
 * - aguardando aprovação há mais de 2 dias;
 * - pronta e não retirada há 3 dias (urgente aos 7);
 * - em reparo com previsão vencida.
 * A idade usa statusChangedAt quando existe; OS antiga sem esse campo
 * usa entrada (aprovação) ou previsão (pronta), sempre rotulado.
 * Histórica do SHOficina só entra se a entrada for dos últimos 90 dias:
 * o histórico antigo não inunda o painel. OS lançada no PDV entra em
 * qualquer idade enquanto estiver ativa. */
export type PendingKind = 'aprovacao' | 'pronta' | 'reparo';

export interface PendingOrder {
  order: ServiceOrder;
  customer?: Customer;
  kind: PendingKind;
  days: number;
  urgency: number;
  reason: string;
  basis: string;
}

const DAY = 86400000;
function dayMs(day: string): number {
  const d = (day || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T12:00:00Z`) : NaN;
}
export function daysBetween(from: string, today: string): number {
  const a = dayMs(dayISO(from) || from.slice(0, 10));
  const b = dayMs(today);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return -1;
  return Math.round((b - a) / DAY);
}

function recentEnough(order: ServiceOrder, today: string): boolean {
  if (!order.legacyId) return true;
  const age = daysBetween(order.createdAt, today);
  return age >= -1 && age <= 90;
}

export function pendingOrders(
  db: Pick<DB, 'orders' | 'customers'>,
  today: string = todayISO(),
): PendingOrder[] {
  const customerById = new Map(db.customers.map((c) => [c.id, c]));
  const out: PendingOrder[] = [];
  for (const order of db.orders) {
    if (order.status === 'Entregue' || !recentEnough(order, today)) continue;
    const customer = customerById.get(order.customerId);
    if (order.status === 'Aguard. aprovação') {
      const basisDate = order.statusChangedAt || order.createdAt;
      const days = daysBetween(basisDate, today);
      if (days > 2) {
        out.push({
          order, customer, kind: 'aprovacao', days,
          urgency: 300 + days,
          reason: `Aguardando aprovação há ${days} dias`,
          basis: order.statusChangedAt ? 'desde que entrou neste status' : 'pela data de entrada (OS antiga sem data do status)',
        });
      }
    } else if (order.status === 'Pronto') {
      const basisDate = order.statusChangedAt || order.expectedDate || order.createdAt;
      const days = daysBetween(basisDate, today);
      if (days >= 3) {
        out.push({
          order, customer, kind: 'pronta', days,
          urgency: (days >= 7 ? 500 : 200) + days,
          reason: days >= 7 ? `Pronta e não retirada há ${days} dias` : `Pronta há ${days} dias, aguardando retirada`,
          basis: order.statusChangedAt ? 'desde que ficou pronta' : 'pela previsão de entrega (OS antiga sem data do status)',
        });
      }
    } else if (order.status === 'Em reparo') {
      const overdue = order.expectedDate ? daysBetween(order.expectedDate, today) : -1;
      if (overdue > 0) {
        out.push({
          order, customer, kind: 'reparo', days: overdue,
          urgency: 400 + overdue,
          reason: `Em reparo com previsão vencida há ${overdue} ${overdue === 1 ? 'dia' : 'dias'}`,
          basis: `previsão era ${fmtDate(order.expectedDate)}`,
        });
      } else if (!order.expectedDate) {
        const days = daysBetween(order.statusChangedAt || order.createdAt, today);
        if (days > 3) {
          out.push({
            order, customer, kind: 'reparo', days,
            urgency: 250 + days,
            reason: `Em reparo há ${days} dias, sem previsão lançada`,
            basis: order.statusChangedAt ? 'desde que entrou em reparo' : 'pela data de entrada (OS antiga sem data do status)',
          });
        }
      }
    }
  }
  return out.sort((a, b) => b.urgency - a.urgency || b.days - a.days || b.order.number - a.order.number);
}

export function pendingReminderId(orderId: string, kind: PendingKind, today: string): string {
  return `lembrete-os-${orderId}-${kind}-${today}`;
}

export function pendingReminderMessage(
  settings: Settings,
  item: PendingOrder,
): string {
  const first = (item.customer?.name || '').trim().split(/\s+/)[0] || 'tudo bem';
  const device = `${item.order.deviceBrand} ${item.order.deviceModel}`.trim() || 'seu aparelho';
  const total = orderTotal(item.order);
  if (item.kind === 'aprovacao') {
    return `Olá ${first}! Aqui é da ${settings.shopName}. Estamos aguardando sua aprovação para o reparo do ${device} (OS #${item.order.number})${total > 0 ? `, orçamento de ${brl(total)}` : ''}. Pode confirmar por aqui se podemos seguir?`;
  }
  if (item.kind === 'pronta') {
    return `Olá ${first}! Aqui é da ${settings.shopName}. Seu ${device} (OS #${item.order.number}) está pronto aguardando retirada${total > 0 && !item.order.paid ? `, valor de ${brl(total)}` : ''}. Pode passar na loja: ${settings.address}.`;
  }
  return `Olá ${first}! Aqui é da ${settings.shopName}. Seu ${device} (OS #${item.order.number}) segue em reparo${item.order.expectedDate ? ` e a previsão era ${fmtDate(item.order.expectedDate)}` : ''}. Estamos cuidando dele e avisamos assim que ficar pronto.`;
}

export function buildPendingReminder(
  db: Pick<DB, 'settings'>,
  item: PendingOrder,
  user: User,
  today: string = todayISO(),
  nowISO: string = new Date().toISOString(),
): Notification | null {
  const phone = item.customer?.phone || '';
  if (!validWhatsappPhone(phone)) return null;
  return {
    id: pendingReminderId(item.order.id, item.kind, today),
    reminderType: 'os-parada',
    title: `Lembrete OS #${item.order.number} — ${item.reason}`,
    orderId: item.order.id,
    orderNumber: item.order.number,
    phone,
    message: pendingReminderMessage(db.settings, item),
    status: 'pendente',
    createdAt: nowISO,
    createdBy: { id: user.id, name: user.name },
  };
}

export function pendingReminderState(
  notifications: Notification[],
  item: PendingOrder,
  today: string = todayISO(),
): Notification | undefined {
  const id = pendingReminderId(item.order.id, item.kind, today);
  return notifications.find((n) => n.id === id);
}

/** Lembrete manual só sai em horário comercial, se a OS continuar
 * parada no mesmo motivo e o aviso tiver no máximo 4 dias (segura
 * fim de semana/PC desligado sem mandar lembrete velho). */
export function pendingReminderSendable(
  n: Notification,
  db: Pick<DB, 'orders' | 'customers'>,
  today: string = todayISO(),
  now: Date = new Date(),
): boolean {
  if (n.reminderType !== 'os-parada' || n.status !== 'pendente') return false;
  if (!validWhatsappPhone(n.phone) || !isUnitvSendTime(now)) return false;
  const age = daysBetween(n.createdAt, today);
  if (age < 0 || age > 4) return false;
  return pendingOrders(db, today).some(
    (p) => p.order.id === n.orderId && pendingReminderId(p.order.id, p.kind, n.id.slice(-10)) === n.id,
  );
}
