import type { DB, Product } from './types';
import { isStale90 } from './stockHealth';
// Dia em Brasília (mesma regra de store.dayISO, duplicada para não
// criar ciclo de import com store.ts, que normaliza a lista salva).
function dayISO(iso: string): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso));
}

/** Lista de compras do estoque (30/12/2026, pedido do Dhiego):
 * itens zerados ou abaixo/igual ao mínimo, quantidade sugerida para
 * repor até o estoque alvo, considerando o giro do período escolhido
 * (quinzena/mês/trimestre) quando houve venda/OS usando a peça.
 * Sugestão rotulada como sugestão — quem decide é a loja. */

export type ShoppingWindow = 15 | 30 | 90;

export interface ShoppingItem {
  productId: string; // '' = item manual
  name: string;
  category: 'peca' | 'acessorio' | 'manual';
  supplier: string;
  stock: number;
  minStock: number;
  targetStock: number;
  consumption: number; // giro no período
  suggestedQty: number;
  qty: number; // ajustável
  unitCost: number; // 0 = sem custo conhecido
}

export interface SavedShoppingList {
  items: ShoppingItem[];
  windowDays: ShoppingWindow;
  savedAt: string;
  savedBy: string;
}

export function defaultTarget(p: Pick<Product, 'minStock' | 'targetStock'>): number {
  if (typeof p.targetStock === 'number' && p.targetStock > 0) return p.targetStock;
  return Math.max(p.minStock * 2, p.minStock + 2, 2);
}

function consumptionByProduct(db: DB, windowDays: number, today: string): Map<string, number> {
  const start = new Date(`${today}T12:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (windowDays - 1));
  const startDay = start.toISOString().slice(0, 10);
  const inWindow = (iso: string) => {
    const d = dayISO(iso);
    return !!d && d >= startDay && d <= today;
  };
  const map = new Map<string, number>();
  const add = (id: string, qty: number) => map.set(id, (map.get(id) || 0) + qty);
  for (const o of db.orders) {
    if (!inWindow(o.createdAt)) continue;
    for (const part of o.parts) if (part.productId) add(part.productId, part.qty);
  }
  for (const s of db.sales) {
    if (!inWindow(s.createdAt)) continue;
    for (const item of s.items) {
      if (item.productId && !item.orderId) add(item.productId, item.qty);
    }
  }
  return map;
}

export function buildShoppingList(
  db: DB,
  products: Product[],
  windowDays: ShoppingWindow,
  today: string,
): ShoppingItem[] {
  const consumption = consumptionByProduct(db, windowDays, today);
  return products
    .filter((p) => p.stock <= p.minStock && !isStale90(db, p, today))
    .map((p) => {
      const target = defaultTarget(p);
      const giro = consumption.get(p.id) || 0;
      // Sugestão: repor até o alvo; se o giro do período passa do alvo,
      // sugere cobrir o giro (compra do próximo ciclo igual).
      const suggestedQty = Math.max(1, Math.max(target, giro) - p.stock);
      return {
        productId: p.id,
        name: p.name,
        category: p.category,
        supplier: p.supplier || '',
        stock: p.stock,
        minStock: p.minStock,
        targetStock: target,
        consumption: giro,
        suggestedQty,
        qty: suggestedQty,
        unitCost: p.cost > 0 ? p.cost : 0,
      };
    })
    .sort((a, b) => a.stock - b.stock || a.name.localeCompare(b.name));
}

export function shoppingTotal(items: ShoppingItem[]): { total: number; semCusto: number } {
  let total = 0; let semCusto = 0;
  for (const i of items) {
    if (i.unitCost > 0) total += i.unitCost * i.qty;
    else semCusto += 1;
  }
  return { total: Math.round(total * 100) / 100, semCusto };
}

export function shoppingText(
  shopName: string,
  items: ShoppingItem[],
  windowDays: ShoppingWindow,
  today: string,
): string {
  const { total, semCusto } = shoppingTotal(items);
  const [y, m, d] = today.split('-');
  const lines = [
    `Lista de compras — ${shopName} (${d}/${m}/${y})`,
    `Reposição sugerida pelo estoque mínimo/alvo e giro de ${windowDays} dias.`,
    '',
  ];
  const groups = new Map<string, ShoppingItem[]>();
  for (const i of items) {
    const g = i.supplier.trim() || (i.category === 'peca' ? 'Peças' : i.category === 'acessorio' ? 'Acessórios' : 'Outros');
    groups.set(g, [...(groups.get(g) || []), i]);
  }
  for (const [group, list] of groups) {
    lines.push(group);
    for (const i of list) {
      lines.push(`- ${i.qty}x ${i.name}${i.unitCost > 0 ? ` (custo estimado R$ ${(i.unitCost * i.qty).toFixed(2).replace('.', ',')})` : ''}`);
    }
    lines.push('');
  }
  lines.push(`Total estimado: R$ ${total.toFixed(2).replace('.', ',')}${semCusto ? ` (${semCusto} item(ns) sem custo cadastrado, fora do total)` : ''}`);
  return lines.join('\n');
}

export function normalizeSavedShoppingList(raw: unknown): SavedShoppingList | undefined {
  const r = raw as Partial<SavedShoppingList> | null;
  if (!r || !Array.isArray(r.items)) return undefined;
  const items = r.items
    .filter((i) => i && typeof i.name === 'string' && i.name.trim())
    .map((i) => ({
      productId: typeof i.productId === 'string' ? i.productId : '',
      name: i.name.trim(),
      category: i.category === 'acessorio' ? 'acessorio' as const
        : i.category === 'manual' ? 'manual' as const : 'peca' as const,
      supplier: typeof i.supplier === 'string' ? i.supplier : '',
      stock: typeof i.stock === 'number' ? i.stock : 0,
      minStock: typeof i.minStock === 'number' ? i.minStock : 0,
      targetStock: typeof i.targetStock === 'number' ? i.targetStock : 0,
      consumption: typeof i.consumption === 'number' ? i.consumption : 0,
      suggestedQty: typeof i.suggestedQty === 'number' ? i.suggestedQty : 1,
      qty: typeof i.qty === 'number' && i.qty > 0 ? i.qty : 1,
      unitCost: typeof i.unitCost === 'number' && i.unitCost > 0 ? i.unitCost : 0,
    }));
  return {
    items,
    windowDays: r.windowDays === 15 || r.windowDays === 90 ? r.windowDays : 30,
    savedAt: typeof r.savedAt === 'string' ? r.savedAt : '',
    savedBy: typeof r.savedBy === 'string' ? r.savedBy : '',
  };
}
