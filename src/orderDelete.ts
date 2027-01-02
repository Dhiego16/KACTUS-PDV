// Exclusão de OS (pedido do Dhiego em 02/01/2027): só o Dono exclui,
// com confirmação. Vínculo financeiro/fiscal bloqueia em vez de
// quebrar: venda ou conta a receber ligada e nota fiscal (rascunho ou
// emitida, conferida no servidor) impedem a exclusão. Aviso pendente
// da OS é descartado junto; aviso já enviado fica no histórico.
// O número excluído é reaproveitado: entra na fila de números livres
// no servidor e a próxima OS manual criada pega ele (correção do
// Dhiego em 02/01/2027 — nada de ajustar contador na mão).
import type { DB, ServiceOrder } from './types';

export function canDeleteOrderRole(role: string): boolean {
  return role === 'admin';
}

/** Motivo simples do bloqueio, ou null se pode excluir (sem contar a
 * nota fiscal, que mora no servidor e é conferida à parte). */
export function orderDeleteBlocker(db: DB, order: ServiceOrder): string | null {
  const sale = db.sales.find(
    (s) => s.orderId === order.id
      || (s.orderIds || []).includes(order.id)
      || (s.items || []).some((i) => i.orderId === order.id),
  );
  if (sale) {
    return `A OS #${order.number} está ligada à venda #${sale.number} e não pode ser excluída.`;
  }
  const receivable = db.receivables.find(
    (r) => r.sourceType === 'os' && r.sourceId === order.id && r.status !== 'cancelada',
  );
  if (receivable) {
    return `A OS #${order.number} tem conta a receber ligada e não pode ser excluída.`;
  }
  const warranty = db.orders.find((o) => o.warrantyOfOrderId === order.id);
  if (warranty) {
    return `A OS #${order.number} é a OS original do retorno em garantia #${warranty.number} e não pode ser excluída.`;
  }
  return null;
}

/** Texto da confirmação: número, cliente, sem volta e o aviso do
 * SHOficina quando a OS veio de lá. */
export function orderDeleteConfirmText(order: ServiceOrder, customerName: string): string {
  const lines = [
    `Excluir a OS #${order.number} de ${customerName || 'cliente sem nome'}?`,
    'Ela some do PDV e dos outros aparelhos e não tem volta.',
    `O número ${order.number} será reaproveitado na próxima OS criada manualmente.`,
  ];
  if (order.legacyId) {
    lines.push('Esta OS veio do SHOficina: se ela ainda existir lá, a sincronização pode trazer de volta.');
  }
  return lines.join('\n');
}

/** Exclui no banco da tela: a sincronização leva o delete (tombstone)
 * para o servidor e para os outros aparelhos, sem ressuscitar.
 * Aviso pendente da OS vira descartado; enviado/descartado ficam. */
export function deleteOrderFromDb(db: DB, orderId: string): boolean {
  const before = db.orders.length;
  db.orders = db.orders.filter((o) => o.id !== orderId);
  if (db.orders.length === before) return false;
  for (const n of db.notifications) {
    if (n.orderId === orderId && n.status === 'pendente') {
      n.status = 'descartado';
      n.claimBy = undefined;
      n.claimNome = undefined;
      n.claimAt = undefined;
      n.claimUntil = undefined;
    }
  }
  return true;
}
