// Resumo do dia do Dono (02/01/2027, amostra aprovada pelo Dhiego):
// contagem do dia por forma de pagamento, sem abrir/fechar caixa,
// sem gaveta e sem diferença — na loja é contagem de Pix, cartão e
// dinheiro. Mesmas regras do Caixa/Painel (computeDayClose +
// importedPaid): venda do PDV conta pela data da venda; OS importada
// do SHOficina já paga lá conta pela entrega/pagamento e não duplica
// OS cobrada por venda do PDV. Forma não informada/dividida aparece
// separada para nenhum dinheiro sumir da conta.
import type { DB } from './types';
import { brl, dayISO, orderTotal } from './store';
import { importedPaidMethod, importedPaidOrders } from './importedPaid';

export interface DaySummaryBucket { count: number; total: number }

export interface DaySummary {
  date: string;
  pix: DaySummaryBucket;
  cartao: DaySummaryBucket;
  cartaoDebito: number;
  cartaoCredito: number;
  /** Cartão sem dizer débito/crédito (importada antiga). */
  cartaoSemTipo: number;
  dinheiro: DaySummaryBucket;
  /** Dividido composto ("Pix + Cartão..."): sem os valores de cada
   * parte, fica separado em vez de chutar a divisão. */
  dividido: DaySummaryBucket;
  naoInformado: DaySummaryBucket;
  /** Qualquer outra forma registrada, com o nome dela. */
  outras: { method: string; count: number; total: number }[];
  totalEntrou: number;
  recebimentos: number;
  /** De onde veio (rateio do desconto da venda entre os itens). */
  osEntregues: DaySummaryBucket;
  vendas: DaySummaryBucket;
  assinaturas: DaySummaryBucket;
  despesas: { description: string; amount: number }[];
  despesasTotal: number;
  sobrou: number;
}

const bucket = (): DaySummaryBucket => ({ count: 0, total: 0 });

export function computeDaySummary(db: DB, date: string): DaySummary {
  const s: DaySummary = {
    date,
    pix: bucket(), cartao: bucket(), cartaoDebito: 0, cartaoCredito: 0, cartaoSemTipo: 0,
    dinheiro: bucket(), dividido: bucket(), naoInformado: bucket(), outras: [],
    totalEntrou: 0, recebimentos: 0,
    osEntregues: bucket(), vendas: bucket(), assinaturas: bucket(),
    despesas: [], despesasTotal: 0, sobrou: 0,
  };
  const outrasMap = new Map<string, { method: string; count: number; total: number }>();

  const addMethod = (rawMethod: string, total: number) => {
    const method = (rawMethod || '').trim();
    const low = method.toLowerCase();
    s.totalEntrou += total;
    s.recebimentos += 1;
    if (!method || low === 'não informado' || low === 'nao informado') {
      s.naoInformado.count += 1; s.naoInformado.total += total;
    } else if (method.includes('+')) {
      s.dividido.count += 1; s.dividido.total += total;
    } else if (low === 'pix') {
      s.pix.count += 1; s.pix.total += total;
    } else if (low === 'dinheiro') {
      s.dinheiro.count += 1; s.dinheiro.total += total;
    } else if (low.includes('cart')) {
      s.cartao.count += 1; s.cartao.total += total;
      if (low.includes('déb') || low.includes('deb')) s.cartaoDebito += total;
      else if (low.includes('créd') || low.includes('cred')) s.cartaoCredito += total;
      else s.cartaoSemTipo += total;
    } else {
      const cur = outrasMap.get(method) || { method, count: 0, total: 0 };
      cur.count += 1; cur.total += total;
      outrasMap.set(method, cur);
    }
  };

  const sales = db.sales.filter((x) => dayISO(x.createdAt) === date);
  for (const sale of sales) {
    addMethod(sale.paymentMethod, sale.total);
    // De onde veio: rateia o total pago entre OS / assinatura /
    // venda comum pelos itens marcados. Venda antiga sem item
    // marcado mas com OS ligada conta inteira como OS.
    const itemsSum = sale.items.reduce((sum, i) => sum + i.price * i.qty, 0);
    const part = (pred: (i: (typeof sale.items)[number]) => boolean) =>
      itemsSum > 0
        ? (sale.items.filter(pred).reduce((sum, i) => sum + i.price * i.qty, 0) / itemsSum) * sale.total
        : 0;
    const osPart = part((i) => Boolean(i.orderId));
    const subPart = part((i) => Boolean(i.subscriptionId) && !i.orderId);
    if (osPart > 0 || subPart > 0) {
      if (osPart > 0) { s.osEntregues.total += osPart; }
      if (subPart > 0) { s.assinaturas.total += subPart; s.assinaturas.count += 1; }
      const rest = sale.total - osPart - subPart;
      if (rest > 0.004) { s.vendas.total += rest; s.vendas.count += 1; }
      const osIds = new Set(sale.items.filter((i) => i.orderId).map((i) => i.orderId));
      s.osEntregues.count += osIds.size;
    } else if (sale.orderIds.length > 0 || sale.orderId) {
      s.osEntregues.total += sale.total;
      s.osEntregues.count += sale.orderIds.length > 0 ? sale.orderIds.length : 1;
    } else {
      s.vendas.total += sale.total;
      s.vendas.count += 1;
    }
  }

  // OS importada já paga no SHOficina: mesma regra única do Painel e
  // do fechamento (sem duplicar a cobrada por venda do PDV).
  for (const o of importedPaidOrders(db, (day) => day === date)) {
    const total = orderTotal(o);
    addMethod(importedPaidMethod(o), total);
    s.osEntregues.total += total;
    s.osEntregues.count += 1;
  }

  s.outras = [...outrasMap.values()].sort((a, b) => b.total - a.total);
  s.despesas = db.expenses
    .filter((e) => e.kind === 'despesa' && dayISO(e.createdAt) === date)
    .map((e) => ({ description: e.description, amount: e.amount }));
  s.despesasTotal = s.despesas.reduce((sum, e) => sum + e.amount, 0);
  s.sobrou = s.totalEntrou - s.despesasTotal;
  return s;
}

export function daySummaryText(s: DaySummary, shopName: string): string {
  const [y, m, d] = s.date.split('-');
  const lines = [
    `Resumo do dia ${d}/${m}/${y} — ${shopName}`,
    '',
    `Pix: ${brl(s.pix.total)} (${s.pix.count} recebimento(s))`,
    `Cartão: ${brl(s.cartao.total)} (débito ${brl(s.cartaoDebito)} • crédito ${brl(s.cartaoCredito)}${s.cartaoSemTipo ? ` • sem tipo ${brl(s.cartaoSemTipo)}` : ''})`,
    `Dinheiro: ${brl(s.dinheiro.total)} (${s.dinheiro.count} recebimento(s))`,
  ];
  if (s.dividido.count) lines.push(`Dividido: ${brl(s.dividido.total)} (${s.dividido.count} recebimento(s))`);
  if (s.naoInformado.count) lines.push(`Forma não informada: ${brl(s.naoInformado.total)} (${s.naoInformado.count} recebimento(s))`);
  for (const o of s.outras) lines.push(`${o.method}: ${brl(o.total)} (${o.count} recebimento(s))`);
  lines.push(
    '',
    `De onde veio: ${s.osEntregues.count} OS entregue(s) ${brl(s.osEntregues.total)} • Vendas ${brl(s.vendas.total)} • Assinaturas ${brl(s.assinaturas.total)}`,
    `Total que entrou: ${brl(s.totalEntrou)}`,
    `Despesas do dia: ${brl(s.despesasTotal)}`,
    ...s.despesas.map((e) => `  ${e.description}: ${brl(e.amount)}`),
    `Sobrou no dia: ${brl(s.sobrou)}`,
    '',
    'Pix e cartão: conferir com o banco.',
  );
  return lines.join('\n');
}
