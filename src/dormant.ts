// Cliente que sumiu (27/12/2026): quem não faz serviço nem compra há
// mais de 6 meses, para chamar de volta no WhatsApp. Lógica pura.
import type { Customer, DB } from './types';

export interface DormantCustomer {
  customer: Customer;
  lastAt: string;
  lastLabel: string;
  monthsAway: number;
}

/** Depois de chamar, o cliente sai da lista por este período. */
export const CONTACT_COOLDOWN_DAYS = 90;
export const DORMANT_MONTHS = 6;

function addMonths(d: Date, months: number): Date {
  const x = new Date(d);
  x.setMonth(x.getMonth() + months);
  return x;
}

export function dormantCustomers(db: DB, now: Date = new Date()): DormantCustomer[] {
  const cutoff = addMonths(now, -DORMANT_MONTHS).getTime();
  const cooldownCutoff = now.getTime() - CONTACT_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;
  const out: DormantCustomer[] = [];
  for (const customer of db.customers) {
    if (!customer.phone || !customer.phone.replace(/\D/g, '')) continue;
    if (customer.lastContactedAt) {
      const contacted = new Date(customer.lastContactedAt).getTime();
      if (!Number.isNaN(contacted) && contacted > cooldownCutoff) continue;
    }
    // Aparelho na loja agora não é cliente sumido.
    if (db.orders.some((o) => o.customerId === customer.id && o.status && o.status !== 'Entregue')) continue;
    let lastAt = '';
    let lastLabel = '';
    for (const o of db.orders) {
      if (o.customerId !== customer.id) continue;
      const at = o.deliveredAt || o.createdAt;
      if (at && at > lastAt) {
        lastAt = at;
        lastLabel = `OS #${o.number} — ${o.deviceBrand} ${o.deviceModel}`.trim();
      }
    }
    for (const s of db.sales) {
      if (s.customerId !== customer.id) continue;
      if (s.createdAt && s.createdAt > lastAt) {
        lastAt = s.createdAt;
        lastLabel = `Compra #${s.number}`;
      }
    }
    if (!lastAt) continue;
    const lastTime = new Date(lastAt).getTime();
    if (Number.isNaN(lastTime) || lastTime >= cutoff) continue;
    const monthsAway = Math.floor((now.getTime() - lastTime) / (30.44 * 24 * 60 * 60 * 1000));
    out.push({ customer, lastAt, lastLabel, monthsAway });
  }
  return out.sort((a, b) => a.lastAt.localeCompare(b.lastAt));
}

export function dormantMessage(customerName: string, shopName: string): string {
  const first = customerName.trim().split(/\s+/)[0] || customerName;
  return `Olá ${first}! Aqui é da ${shopName}. Faz um tempo que você não aparece por aqui. Precisando de troca de tela, bateria, capinha ou película, é só chamar que a gente resolve.`;
}
