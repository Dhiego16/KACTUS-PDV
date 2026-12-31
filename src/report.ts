import type { DB, OrderStatus } from './types';
import { dayISO, orderTotal } from './store';

/** Relatório financeiro do Dono (30/12/2026, pedido do Dhiego).
 * Critérios, rotulados na tela:
 * - OS conta pela data de ENTRADA (createdAt) no período;
 * - dinheiro recebido conta pela data da VENDA no caixa (sales);
 * - OS histórica do SHOficina (legacyId) fica separada da lançada no
 *   PDV; a já PAGA lá entra no recebido do período pela data de
 *   entrega/pagamento e pela forma registrada (31/12/2026), sem
 *   duplicar OS cobrada por venda do PDV;
 * - aparelho lançado no PDV entra uma vez só, pela venda do caixa;
 *   aparelho importado do SHOficina fica no histórico sem caixa;
 * - lucro só onde há custo conhecido (custo lançado na peça da OS ou
 *   custo atual do produto vinculado), com cobertura — sem inventar. */

export interface ReportPeriod { start: string; end: string }

const DAY = 86400000;
function toUTC(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function fromUTC(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}
export function previousPeriod(p: ReportPeriod): ReportPeriod {
  const len = Math.round((toUTC(p.end) - toUTC(p.start)) / DAY) + 1;
  const end = toUTC(p.start) - DAY;
  return { start: fromUTC(end - (len - 1) * DAY), end: fromUTC(end) };
}
export function monthPeriod(today: string): ReportPeriod {
  return { start: `${today.slice(0, 7)}-01`, end: today };
}
const inPeriod = (iso: string, p: ReportPeriod) => {
  const d = dayISO(iso);
  return !!d && d >= p.start && d <= p.end;
};
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface PartRank {
  name: string; qty: number; revenue: number;
  profitKnown: number; knownRevenue: number; coverage: number; // 0..1
}
export interface MoneyBucket { count: number; total: number }

export interface FinancialReport {
  period: ReportPeriod;
  os: {
    count: number; faturado: number; ticket: number;
    pagas: number; pagasValor: number; aReceber: number; aReceberCount: number;
    byStatus: { status: OrderStatus; count: number; total: number }[];
    legacy: MoneyBucket & { pagasValor: number };
    pdv: MoneyBucket;
    recebidoCaixa: number; recebidoCount: number;
    byPayment: { method: string; total: number }[];
    profitKnown: number; profitCoverage: number; itemsSemCusto: number; itemsTotal: number;
  };
  partsByQty: PartRank[];
  partsByRevenue: PartRank[];
  aparelho: MoneyBucket & { historico: MoneyBucket };
  vendaComum: MoneyBucket & { profitKnown: number; profitCoverage: number };
  unitv: MoneyBucket;
  caixa: { recebido: number; byPayment: { method: string; total: number }[] };
  contasReceber: { aberto: number; atrasado: number; recebidoPeriodo: number };
  despesas: { despesa: number; sangria: number; suprimento: number; resultadoCaixa: number };
  totalGeralCaixa: number;
  lucroConhecidoTotal: number;
  previous: { osFaturado: number; recebidoCaixa: number; lucroConhecido: number };
}

type Bucket = 'os' | 'aparelho' | 'unitv' | 'comum';

function compute(db: DB, period: ReportPeriod) {
  const productById = new Map(db.products.map((p) => [p.id, p]));
  const orders = db.orders.filter((o) => inPeriod(o.createdAt, period));
  const legacy = orders.filter((o) => o.legacyId);
  const pdv = orders.filter((o) => !o.legacyId);

  // Peças das OS do período (entrada), lucro só com custo conhecido.
  const partMap = new Map<string, PartRank & { key: string }>();
  let profitKnown = 0; let knownRevenue = 0; let itemsSemCusto = 0; let itemsTotal = 0;
  for (const o of orders) {
    const gross = o.parts.reduce((s, p) => s + p.price * p.qty, 0) + (o.laborCost || 0);
    const discShare = gross > 0 ? Math.min(1, o.discount / gross) : 0;
    for (const part of o.parts) {
      itemsTotal += 1;
      const revenue = part.price * part.qty * (1 - discShare);
      const cost = typeof part.cost === 'number' && part.cost > 0
        ? part.cost
        : (productById.get(part.productId)?.cost || 0);
      const key = part.name.trim().toLowerCase().replace(/\s+/g, ' ');
      const cur = partMap.get(key) || {
        key, name: part.name.trim(), qty: 0, revenue: 0,
        profitKnown: 0, knownRevenue: 0, coverage: 0,
      };
      cur.qty += part.qty;
      cur.revenue += revenue;
      if (cost > 0) {
        const profit = revenue - cost * part.qty;
        cur.profitKnown += profit;
        cur.knownRevenue += revenue;
        profitKnown += profit;
        knownRevenue += revenue;
      } else {
        itemsSemCusto += 1;
      }
      partMap.set(key, cur);
    }
  }
  const parts = [...partMap.values()].map(({ key: _k, ...p }) => ({
    ...p,
    revenue: r2(p.revenue), profitKnown: r2(p.profitKnown), knownRevenue: r2(p.knownRevenue),
    coverage: p.revenue > 0 ? p.knownRevenue / p.revenue : 0,
  }));

  // Caixa: cada item da venda cai num balde só (sem duplicar).
  const deviceSaleIds = new Set(db.deviceSales.filter((d) => d.saleId).map((d) => d.saleId as string));
  const buckets: Record<Bucket, MoneyBucket> = {
    os: { count: 0, total: 0 }, aparelho: { count: 0, total: 0 },
    unitv: { count: 0, total: 0 }, comum: { count: 0, total: 0 },
  };
  const payMap = new Map<string, number>();
  const osPayMap = new Map<string, number>();
  let recebidoCaixa = 0;
  let comumProfit = 0; let comumKnownRevenue = 0; let comumRevenue = 0;
  const osSaleIds = new Set<string>();
  for (const s of db.sales.filter((x) => inPeriod(x.createdAt, period))) {
    recebidoCaixa += s.total;
    payMap.set(s.paymentMethod || 'Não informado', (payMap.get(s.paymentMethod || 'Não informado') || 0) + s.total);
    const subtotal = s.items.reduce((a, i) => a + i.price * i.qty, 0);
    for (const item of s.items) {
      const share = subtotal > 0 ? (s.total * item.price * item.qty) / subtotal : 0;
      const bucket: Bucket = item.orderId ? 'os'
        : item.subscriptionId ? 'unitv'
        : item.deviceSaleId || deviceSaleIds.has(s.id) ? 'aparelho' : 'comum';
      buckets[bucket].total += share;
      if (bucket === 'os') {
        osSaleIds.add(s.id);
        osPayMap.set(s.paymentMethod || 'Não informado', (osPayMap.get(s.paymentMethod || 'Não informado') || 0) + share);
      }
      if (bucket === 'comum') {
        comumRevenue += share;
        const cost = item.productId ? (productById.get(item.productId)?.cost || 0) : 0;
        if (cost > 0) {
          comumProfit += share - cost * item.qty;
          comumKnownRevenue += share;
        }
      }
    }
    // Venda sem itens (legado): conta no caixa, balde comum.
    if (s.items.length === 0) buckets.comum.total += s.total;
  }
  buckets.os.count = osSaleIds.size;
  buckets.aparelho.count = db.deviceSales.filter((d) => !d.legacyId && inPeriod(d.createdAt, period)).length;
  buckets.unitv.count = db.sales.filter((s) => inPeriod(s.createdAt, period)
    && s.items.some((i) => i.subscriptionId)).length;
  buckets.comum.count = db.sales.filter((s) => inPeriod(s.createdAt, period)
    && !deviceSaleIds.has(s.id)
    && s.items.some((i) => !i.orderId && !i.subscriptionId)).length;
  for (const b of Object.values(buckets)) b.total = r2(b.total);

  // Importada já paga no SHOficina (31/12/2026): entra no recebido
  // do período (data de entrega/pagamento) e nas formas, sem venda
  // no PDV. Cobrada por venda aqui fica fora (já contou na venda).
  const coveredBySale = new Set<string>();
  for (const s of db.sales) {
    if (s.orderId) coveredBySale.add(s.orderId);
    for (const id of s.orderIds || []) coveredBySale.add(id);
    for (const i of s.items) if (i.orderId) coveredBySale.add(i.orderId);
  }
  const importedPaid = db.orders.filter((o) => o.legacyId && o.paid
    && (o.paymentMethod || '').trim() && o.paymentMethod.trim() !== 'Não informado'
    && !coveredBySale.has(o.id)
    && inPeriod(o.deliveredAt || o.statusChangedAt || '', period)
    && orderTotal(o) > 0);
  for (const o of importedPaid) {
    const total = orderTotal(o);
    recebidoCaixa += total;
    buckets.os.total = r2(buckets.os.total + total);
    osSaleIds.add(o.id);
    const method = o.paymentMethod.trim();
    payMap.set(method, (payMap.get(method) || 0) + total);
    osPayMap.set(method, (osPayMap.get(method) || 0) + total);
  }
  buckets.os.count = osSaleIds.size;

  const historicoAparelho = db.deviceSales.filter((d) => d.legacyId && inPeriod(d.createdAt, period));
  const expenses = db.expenses.filter((e) => inPeriod(e.createdAt, period));
  const sumKind = (k: string) => r2(expenses.filter((e) => e.kind === k).reduce((s, e) => s + e.amount, 0));
  const despesa = sumKind('despesa'); const sangria = sumKind('sangria'); const suprimento = sumKind('suprimento');

  const faturado = r2(orders.reduce((s, o) => s + orderTotal(o), 0));
  const statusMap = new Map<OrderStatus, { count: number; total: number }>();
  for (const o of orders) {
    const cur = statusMap.get(o.status) || { count: 0, total: 0 };
    cur.count += 1; cur.total += orderTotal(o);
    statusMap.set(o.status, cur);
  }
  const byPayment = (m: Map<string, number>) => [...m.entries()]
    .map(([method, total]) => ({ method, total: r2(total) })).sort((a, b) => b.total - a.total);

  return {
    os: {
      count: orders.length,
      faturado,
      ticket: orders.length ? r2(faturado / orders.length) : 0,
      pagas: orders.filter((o) => o.paid).length,
      pagasValor: r2(orders.filter((o) => o.paid).reduce((s, o) => s + orderTotal(o), 0)),
      aReceber: r2(orders.filter((o) => !o.paid).reduce((s, o) => s + orderTotal(o), 0)),
      aReceberCount: orders.filter((o) => !o.paid).length,
      byStatus: [...statusMap.entries()].map(([status, v]) => ({ status, count: v.count, total: r2(v.total) })),
      legacy: {
        count: legacy.length,
        total: r2(legacy.reduce((s, o) => s + orderTotal(o), 0)),
        pagasValor: r2(legacy.filter((o) => o.paid).reduce((s, o) => s + orderTotal(o), 0)),
      },
      pdv: { count: pdv.length, total: r2(pdv.reduce((s, o) => s + orderTotal(o), 0)) },
      recebidoCaixa: buckets.os.total,
      recebidoCount: buckets.os.count,
      byPayment: byPayment(osPayMap),
      profitKnown: r2(profitKnown),
      profitCoverage: faturado > 0 ? knownRevenue / faturado : 0,
      itemsSemCusto, itemsTotal,
    },
    partsByQty: [...parts].sort((a, b) => b.qty - a.qty || b.revenue - a.revenue),
    partsByRevenue: [...parts].sort((a, b) => b.revenue - a.revenue || b.qty - a.qty),
    aparelho: {
      ...buckets.aparelho,
      historico: {
        count: historicoAparelho.length,
        total: r2(historicoAparelho.reduce((s, d) => s + d.price, 0)),
      },
    },
    vendaComum: {
      ...buckets.comum,
      profitKnown: r2(comumProfit),
      profitCoverage: comumRevenue > 0 ? comumKnownRevenue / comumRevenue : 0,
    },
    unitv: buckets.unitv,
    caixa: { recebido: r2(recebidoCaixa), byPayment: byPayment(payMap) },
    contasReceber: (() => {
      const today = new Date().toISOString().slice(0, 10);
      let aberto = 0; let atrasado = 0; let recebidoPeriodo = 0;
      for (const r of db.receivables || []) {
        if (r.status === 'cancelada') continue;
        for (const i of r.installments) {
          const open = Math.max(0, i.amount - i.paidAmount);
          aberto += open;
          if (open > 0 && i.dueDate < today) atrasado += open;
          for (const p of i.payments) if (inPeriod(p.paidAt, period)) recebidoPeriodo += p.amount;
        }
      }
      return { aberto: r2(aberto), atrasado: r2(atrasado), recebidoPeriodo: r2(recebidoPeriodo) };
    })(),
    despesas: {
      despesa, sangria, suprimento,
      resultadoCaixa: r2(recebidoCaixa + suprimento - despesa - sangria),
    },
    totalGeralCaixa: r2(recebidoCaixa),
    lucroConhecidoTotal: r2(profitKnown + comumProfit),
  };
}

export function computeFinancialReport(db: DB, period: ReportPeriod): FinancialReport {
  const cur = compute(db, period);
  const prev = compute(db, previousPeriod(period));
  return {
    period,
    ...cur,
    previous: {
      osFaturado: prev.os.faturado,
      recebidoCaixa: prev.caixa.recebido,
      lucroConhecido: prev.lucroConhecidoTotal,
    },
  };
}

export function reportCsv(rep: FinancialReport): string {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const money = (n: number) => n.toFixed(2).replace('.', ',');
  const lines = [
    `Relatório financeiro;${rep.period.start};${rep.period.end}`,
    'OS pela data de entrada; recebido pela data da venda no caixa',
    '',
    `OS no período;${rep.os.count};${money(rep.os.faturado)}`,
    `OS histórica SHOficina;${rep.os.legacy.count};${money(rep.os.legacy.total)}`,
    `OS lançada no PDV;${rep.os.pdv.count};${money(rep.os.pdv.total)}`,
    `Recebido de OS no caixa;;${money(rep.os.recebidoCaixa)}`,
    `A receber das OS do período;${rep.os.aReceberCount};${money(rep.os.aReceber)}`,
    `Lucro conhecido de OS (cobertura ${Math.round(rep.os.profitCoverage * 100)}%);;${money(rep.os.profitKnown)}`,
    `Aparelho no caixa;${rep.aparelho.count};${money(rep.aparelho.total)}`,
    `Aparelho histórico sem caixa;${rep.aparelho.historico.count};${money(rep.aparelho.historico.total)}`,
    `Venda comum;${rep.vendaComum.count};${money(rep.vendaComum.total)}`,
    `Assinaturas UniTV;${rep.unitv.count};${money(rep.unitv.total)}`,
    `Total recebido no caixa;;${money(rep.totalGeralCaixa)}`,
    `Despesas;;${money(rep.despesas.despesa)}`,
    `Sangria;;${money(rep.despesas.sangria)}`,
    `Suprimento;;${money(rep.despesas.suprimento)}`,
    `Resultado do caixa;;${money(rep.despesas.resultadoCaixa)}`,
    '',
    'Peças/serviços mais vendidos (OS do período)',
    'Peça;Qtd;Valor;Lucro conhecido;Cobertura',
    ...rep.partsByQty.map((p) => [p.name, p.qty, money(p.revenue), money(p.profitKnown), `${Math.round(p.coverage * 100)}%`].map(esc).join(';')),
  ];
  return lines.join('\n');
}
