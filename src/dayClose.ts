// Fechamento do dia (27/12/2026): resumo de um dia a partir dos dados
// que já existem (vendas, OS, despesas, sessões de caixa). Lógica pura
// e testável; a tela é components/DayClose.tsx.
import type { DB } from './types';
import { brl, dayISO } from './store';

export interface DayClose {
  date: string;
  salesCount: number;
  salesTotal: number;
  byMethod: { method: string; count: number; total: number }[];
  deliveredCount: number;
  /** Valor recebido de OS no dia (itens de OS nas vendas do dia). */
  osReceived: number;
  osReceivedCount: number;
  expensesTotal: number;
  sangriaTotal: number;
  suprimentoTotal: number;
  /** Fundo de caixa da sessão aberta naquele dia (0 sem sessão). */
  openingBalance: number;
  hasSession: boolean;
  /** Dinheiro esperado na gaveta: fundo + vendas em dinheiro +
   * suprimento − despesas − sangrias. Pix/cartão não entram. */
  expectedCash: number;
}

export function computeDayClose(db: DB, date: string): DayClose {
  const sales = db.sales.filter((s) => dayISO(s.createdAt) === date);
  const byMethodMap = new Map<string, { method: string; count: number; total: number }>();
  for (const s of sales) {
    const method = s.paymentMethod || 'Não informado';
    const cur = byMethodMap.get(method) || { method, count: 0, total: 0 };
    cur.count += 1;
    cur.total += s.total;
    byMethodMap.set(method, cur);
  }
  const order = ['Dinheiro', 'Pix', 'Cartão de crédito', 'Cartão de débito', 'Cartão'];
  const byMethod = [...byMethodMap.values()].sort((a, b) => {
    const ia = order.indexOf(a.method);
    const ib = order.indexOf(b.method);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || b.total - a.total;
  });

  const delivered = db.orders.filter((o) => o.deliveredAt && dayISO(o.deliveredAt) === date);

  // Recebido de OS: itens marcados com orderId nas vendas do dia. Venda
  // antiga sem item marcado mas com orderId conta o total da venda.
  let osReceived = 0;
  const osIds = new Set<string>();
  for (const s of sales) {
    const osItems = s.items.filter((i) => i.orderId);
    if (osItems.length > 0) {
      // Rateia o desconto da venda: recebido de OS é a parte da OS no
      // total realmente pago, não o preço cheio do item.
      const osSum = osItems.reduce((sum, i) => sum + i.price * i.qty, 0);
      const itemsSum = s.items.reduce((sum, i) => sum + i.price * i.qty, 0);
      osReceived += itemsSum > 0 ? (osSum / itemsSum) * s.total : osSum;
      for (const i of osItems) osIds.add(i.orderId as string);
    } else if (s.orderIds.length > 0 || s.orderId) {
      osReceived += s.total;
      for (const id of s.orderIds.length > 0 ? s.orderIds : [s.orderId as string]) osIds.add(id);
    }
  }

  const expenses = db.expenses.filter((e) => dayISO(e.createdAt) === date);
  const sumKind = (kind: string) =>
    expenses.filter((e) => e.kind === kind).reduce((sum, e) => sum + e.amount, 0);
  const expensesTotal = sumKind('despesa');
  const sangriaTotal = sumKind('sangria');
  const suprimentoTotal = sumKind('suprimento');

  // Sessão vigente no dia: aberta naquele dia ou antes e ainda aberta
  // (ou fechada naquele dia/depois). Sessão de ontem ainda aberta conta
  // o fundo dela no fechamento de hoje.
  const session = [...db.cashSessions]
    .filter((s) => dayISO(s.openedAt) <= date && (!s.closedAt || dayISO(s.closedAt) >= date))
    .sort((a, b) => b.openedAt.localeCompare(a.openedAt))[0];
  const openingBalance = session ? session.openingBalance : 0;
  const cashSales = sales
    .filter((s) => s.paymentMethod === 'Dinheiro')
    .reduce((sum, s) => sum + s.total, 0);
  const expectedCash = openingBalance + cashSales + suprimentoTotal - expensesTotal - sangriaTotal;

  return {
    date,
    salesCount: sales.length,
    salesTotal: sales.reduce((sum, s) => sum + s.total, 0),
    byMethod,
    deliveredCount: delivered.length,
    osReceived,
    osReceivedCount: osIds.size,
    expensesTotal,
    sangriaTotal,
    suprimentoTotal,
    openingBalance,
    hasSession: Boolean(session),
    expectedCash,
  };
}

export function dayCloseText(close: DayClose, shopName: string): string {
  const [y, m, d] = close.date.split('-');
  const lines = [
    `Fechamento do dia ${d}/${m}/${y} — ${shopName}`,
    '',
    `Vendas: ${close.salesCount} • Total: ${brl(close.salesTotal)}`,
    ...close.byMethod.map((x) => `  ${x.method}: ${x.count}x • ${brl(x.total)}`),
    `OS entregues: ${close.deliveredCount}`,
    `Recebido de OS: ${brl(close.osReceived)} (${close.osReceivedCount} OS)`,
    `Despesas: ${brl(close.expensesTotal)}`,
    `Sangrias: ${brl(close.sangriaTotal)} • Suprimentos: ${brl(close.suprimentoTotal)}`,
    `Fundo de caixa: ${brl(close.openingBalance)}${close.hasSession ? '' : ' (sem caixa aberto no dia)'}`,
    `Dinheiro esperado na gaveta: ${brl(close.expectedCash)}`,
  ];
  return lines.join('\n');
}
