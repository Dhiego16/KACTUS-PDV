import type { CommissionRule, DB, ServiceOrder } from './types';
import { dayISO, orderTotal } from './store';

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Separa receita líquida da OS em serviço e peça (desconto proporcional).
 * Serviço: mão de obra legada + item avulso (sem produto do estoque).
 * Peça: item vinculado a produto. */
export function orderRevenueSplit(order: ServiceOrder): { service: number; part: number; total: number } {
  const grossParts = order.parts.reduce((s, p) => s + p.price * p.qty, 0);
  const gross = grossParts + (order.laborCost || 0);
  const factor = gross > 0 ? Math.max(0, orderTotal(order)) / gross : 0;
  let service = (order.laborCost || 0) * factor;
  let part = 0;
  for (const p of order.parts) {
    const revenue = p.price * p.qty * factor;
    if (p.productId) part += revenue; else service += revenue;
  }
  return { service: r2(service), part: r2(part), total: r2(orderTotal(order)) };
}

export function ruleFor(rules: CommissionRule[], technicianId: string, day: string): CommissionRule | undefined {
  return rules
    .filter((r) => r.technicianId === technicianId && (!r.effectiveFrom || r.effectiveFrom <= day))
    .sort((a, b) => (b.effectiveFrom || '').localeCompare(a.effectiveFrom || '') || b.createdAt.localeCompare(a.createdAt))[0];
}

export interface TechnicianProduction {
  technicianId: string; technicianName: string;
  delivered: number; produced: number; serviceBase: number; partBase: number;
  commission: number; withoutRule: number;
  rework: number; reworkRate: number;
  reworkOrders: { id: string; number: number; originalNumber: number | null; createdAt: string }[];
}

/** Produção/comissão do período: só OS entregue E paga, pela data de
 * entrega (sem data de entrega, pela entrada — rotulado na tela).
 * OS sem técnico vai para "Sem técnico" (histórica não inventa dono).
 * Retrabalho: OS de garantia aberta no período, atribuída ao técnico
 * da OS original quando houver. */
export function computeCommission(db: DB, period: { start: string; end: string }): TechnicianProduction[] {
  const inP = (iso: string) => { const d = dayISO(iso); return !!d && d >= period.start && d <= period.end; };
  const byTech = new Map<string, TechnicianProduction>();
  const ensure = (id: string, name: string) => {
    const cur = byTech.get(id) || {
      technicianId: id, technicianName: name, delivered: 0, produced: 0,
      serviceBase: 0, partBase: 0, commission: 0, withoutRule: 0,
      rework: 0, reworkRate: 0, reworkOrders: [],
    };
    byTech.set(id, cur); return cur;
  };
  const nameOf = (id: string) => db.users.find((u) => u.id === id)?.name
    || db.commissionRules.find((r) => r.technicianId === id)?.technicianName || 'Sem técnico';
  for (const o of db.orders) {
    if (o.status !== 'Entregue' || !o.paid) continue;
    const day = dayISO(o.deliveredAt || o.createdAt);
    if (!day || day < period.start || day > period.end) continue;
    const techId = o.technicianId || '';
    const row = ensure(techId, techId ? nameOf(techId) : 'Sem técnico');
    const split = orderRevenueSplit(o);
    row.delivered += 1; row.produced += split.total;
    row.serviceBase += split.service; row.partBase += split.part;
    const rule = techId ? ruleFor(db.commissionRules, techId, day) : undefined;
    if (rule) row.commission += split.service * rule.servicePercent / 100 + split.part * rule.partPercent / 100;
    else row.withoutRule += 1;
  }
  const orderById = new Map(db.orders.map((o) => [o.id, o]));
  for (const o of db.orders) {
    if (!o.warrantyOfOrderId || !inP(o.createdAt)) continue;
    const original = orderById.get(o.warrantyOfOrderId);
    const techId = original?.technicianId || o.technicianId || '';
    const row = ensure(techId, techId ? nameOf(techId) : 'Sem técnico');
    row.rework += 1;
    row.reworkOrders.push({ id: o.id, number: o.number, originalNumber: original?.number ?? null, createdAt: o.createdAt });
  }
  for (const row of byTech.values()) {
    row.produced = r2(row.produced); row.serviceBase = r2(row.serviceBase);
    row.partBase = r2(row.partBase); row.commission = r2(row.commission);
    row.reworkRate = row.delivered > 0 ? row.rework / row.delivered : 0;
  }
  return [...byTech.values()].sort((a, b) => b.commission - a.commission || b.produced - a.produced);
}
