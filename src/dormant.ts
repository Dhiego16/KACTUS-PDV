// Cliente que sumiu (27/12/2026): quem não faz serviço nem compra há
// mais de 6 meses, para chamar de volta no WhatsApp. Lógica pura.
//
// Base grande (29/12/2026, 6.814 clientes + 4.374 OS do SHOficina):
// a versão anterior, para CADA cliente, varria TODAS as OS duas vezes
// e todas as vendas — ~60 milhões de comparações a cada abertura da
// aba Clientes e a cada sincronização com a aba aberta. Era isso que
// travava a aba "até carregar" em todo PC e celular. Agora é uma
// passada só nas OS/vendas montando mapas por cliente: O(clientes +
// OS + vendas).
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

export function dormantCustomers(
  db: Pick<DB, 'customers' | 'orders' | 'sales'>,
  now: Date = new Date(),
): DormantCustomer[] {
  const cutoff = addMonths(now, -DORMANT_MONTHS).getTime();
  const cooldownCutoff = now.getTime() - CONTACT_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;

  // Uma passada nas OS: quem tem aparelho na loja + último serviço.
  const hasOpenOrder = new Set<string>();
  const lastByCustomer = new Map<string, { at: string; label: string }>();
  for (const o of db.orders) {
    if (o.status && o.status !== 'Entregue') hasOpenOrder.add(o.customerId);
    const at = o.deliveredAt || o.createdAt;
    if (!at) continue;
    const prev = lastByCustomer.get(o.customerId);
    if (!prev || at > prev.at) {
      lastByCustomer.set(o.customerId, {
        at,
        label: `OS #${o.number} — ${o.deviceBrand} ${o.deviceModel}`.trim(),
      });
    }
  }
  for (const s of db.sales) {
    if (!s.customerId || !s.createdAt) continue;
    const prev = lastByCustomer.get(s.customerId);
    if (!prev || s.createdAt > prev.at) {
      lastByCustomer.set(s.customerId, { at: s.createdAt, label: `Compra #${s.number}` });
    }
  }

  const out: DormantCustomer[] = [];
  for (const customer of db.customers) {
    if (!customer.phone || !customer.phone.replace(/\D/g, '')) continue;
    if (customer.lastContactedAt) {
      const contacted = new Date(customer.lastContactedAt).getTime();
      if (!Number.isNaN(contacted) && contacted > cooldownCutoff) continue;
    }
    // Aparelho na loja agora não é cliente sumido.
    if (hasOpenOrder.has(customer.id)) continue;
    const last = lastByCustomer.get(customer.id);
    if (!last) continue;
    const lastTime = new Date(last.at).getTime();
    if (Number.isNaN(lastTime) || lastTime >= cutoff) continue;
    const monthsAway = Math.floor((now.getTime() - lastTime) / (30.44 * 24 * 60 * 60 * 1000));
    out.push({ customer, lastAt: last.at, lastLabel: last.label, monthsAway });
  }
  return out.sort((a, b) => a.lastAt.localeCompare(b.lastAt));
}

export function dormantMessage(customerName: string, shopName: string): string {
  const first = customerName.trim().split(/\s+/)[0] || customerName;
  return `Olá ${first}! Aqui é da ${shopName}. Faz um tempo que você não aparece por aqui. Precisando de troca de tela, bateria, capinha ou película, é só chamar que a gente resolve.`;
}
