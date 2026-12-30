import type { DB, Product } from './types';
import { dayISO } from './store';

const r2 = (n: number) => Math.round(n * 100) / 100;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);

/** Último giro de cada produto: peça em OS (entrada) e item de venda
 * comum. Item de recebimento de conta não conta como giro. */
export function lastMovementByProduct(db: DB): Map<string, string> {
  const map = new Map<string, string>();
  const add = (id: string | null, iso: string) => {
    const d = dayISO(iso); if (!id || !d) return;
    if (!map.has(id) || d > (map.get(id) as string)) map.set(id, d);
  };
  for (const o of db.orders) for (const p of o.parts) add(p.productId, o.createdAt);
  for (const s of db.sales) for (const i of s.items) {
    if (!i.orderId && !i.receivableId) add(i.productId, s.createdAt);
  }
  return map;
}

export interface StaleItem {
  product: Product; lastMovement: string | null; daysStale: number | null;
  bucket: 30 | 60 | 90 | null; stockValueCost: number | null;
}
export interface LowMarginItem {
  product: Product; qtySold: number; revenue: number; marginPercent: number;
  suggestedMinPrice: number;
}

export function computeStockHealth(db: DB, today: string, marginTargetPercent: number) {
  const last = lastMovementByProduct(db);
  const stale: StaleItem[] = [];
  let stockValueKnown = 0; let stockItemsKnown = 0; let stockItemsTotal = 0;
  for (const p of db.products) {
    if (p.stock > 0) {
      stockItemsTotal += 1;
      if (p.cost > 0) { stockValueKnown += p.cost * p.stock; stockItemsKnown += 1; }
      const movement = last.get(p.id) || null;
      const reference = movement || (p.createdAt ? dayISO(p.createdAt) : '');
      const days = reference ? daysBetween(reference, today) : null;
      const bucket = days == null ? null : days >= 90 ? 90 : days >= 60 ? 60 : days >= 30 ? 30 : null;
      if (bucket) stale.push({
        product: p, lastMovement: movement, daysStale: days, bucket,
        stockValueCost: p.cost > 0 ? r2(p.cost * p.stock) : null,
      });
    }
  }
  stale.sort((a, b) => (b.daysStale || 0) - (a.daysStale || 0));
  const byBucket = (b: number) => stale.filter((i) => i.bucket === b);
  // Margem baixa: giro total conhecido (OS + venda comum), só custo conhecido.
  const qty = new Map<string, number>(); const revenue = new Map<string, number>();
  const addSale = (id: string | null, q: number, price: number) => {
    if (!id) return;
    qty.set(id, (qty.get(id) || 0) + q);
    revenue.set(id, (revenue.get(id) || 0) + price * q);
  };
  for (const o of db.orders) for (const p of o.parts) addSale(p.productId, p.qty, p.price);
  for (const s of db.sales) for (const i of s.items) if (!i.orderId && !i.receivableId) addSale(i.productId, i.qty, i.price);
  const target = Math.min(95, Math.max(0, marginTargetPercent)) / 100;
  const lowMargin: LowMarginItem[] = db.products
    .filter((p) => p.cost > 0 && p.price > 0 && (qty.get(p.id) || 0) > 0)
    .map((p) => ({
      product: p, qtySold: qty.get(p.id) || 0, revenue: r2(revenue.get(p.id) || 0),
      marginPercent: r2(((p.price - p.cost) / p.price) * 100),
      suggestedMinPrice: target < 1 ? r2(p.cost / (1 - target)) : p.price,
    }))
    .filter((i) => i.marginPercent < marginTargetPercent)
    .sort((a, b) => b.qtySold - a.qtySold || b.revenue - a.revenue);
  return {
    stale,
    buckets: { d30: byBucket(30), d60: byBucket(60), d90: byBucket(90) },
    stockValueKnown: r2(stockValueKnown),
    costCoverage: stockItemsTotal > 0 ? stockItemsKnown / stockItemsTotal : 0,
    stockItemsTotal, stockItemsKnown,
    lowMargin,
    hasProducts: db.products.length > 0,
  };
}

/** Encalhado há 90+ dias não entra na lista de compras. */
export function isStale90(db: DB, product: Product, today: string): boolean {
  const movement = lastMovementByProduct(db).get(product.id);
  const reference = movement || (product.createdAt ? dayISO(product.createdAt) : '');
  return !!reference && daysBetween(reference, today) >= 90;
}
