// Lógica pura do aviso em tempo real de mudança de status de OS (testável em Node).
// Quando um aviso NOVO chega pela sincronização, o aparelho do atendente/caixa
// ou do admin mostra um toast na tela — sem notificação do navegador.
// Regras: nunca dispara para quem fez a mudança, nunca para avisos antigos
// (sem createdBy), nunca duas vezes para o mesmo aviso (ids vistos por
// aparelho) e nunca para aviso que já saiu (enviado automático/manual/
// oficial ou descartado) — o toast é para agir num aviso pendente; se o
// programinha já mandou sozinho, entrar como dono/atendente não pode
// mostrar a notificação de novo (relato 01/01/2027).
import type { Notification } from './types';

const SEEN_KEY = 'kactus-pdv-toast-seen-v1';

type StorageLike = {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
};

/** Ids de avisos já vistos neste aparelho (para não mostrar duas vezes). */
export function loadSeenIds(storage: StorageLike): Set<string> {
  try {
    const raw = storage.getItem(SEEN_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}

export function saveSeenIds(storage: StorageLike, ids: Set<string>): void {
  try {
    storage.setItem(SEEN_KEY, JSON.stringify([...ids]));
  } catch {
    // armazenamento indisponível: segue sem persistir
  }
}

/**
 * Decide quais avisos novos viram toast para o usuário atual.
 * `prev` é a lista de avisos da renderização anterior; `next` é a atual.
 * Retorna os avisos a mostrar e o conjunto atualizado de vistos (que já
 * inclui todos os novos, mesmo os que não viram toast).
 */
export function pickNewToasts(
  prev: Notification[],
  next: Notification[],
  seen: Set<string>,
  currentUserId: string,
  role: string,
): { toasts: Notification[]; seen: Set<string> } {
  const prevIds = new Set(prev.map((n) => n.id));
  const nextSeen = new Set(seen);
  const toasts: Notification[] = [];
  for (const n of next) {
    if (prevIds.has(n.id)) continue; // já estava na tela anterior
    if (nextSeen.has(n.id)) continue; // já mostrado antes
    nextSeen.add(n.id);
    // Só aviso ainda pendente vira toast: já enviado (automático, manual
    // ou oficial) ou descartado não pede ação de ninguém.
    if (n.status !== 'pendente') continue;
    // Só a atendente recebe o toast de alteração de OS (pedido do
    // Dhiego em 02/01/2027: sai do Dono, técnico continua sem); só
    // avisos criados por outro usuário.
    if (role !== 'caixa') continue;
    if (!n.createdBy || n.createdBy.id === currentUserId) continue;
    toasts.push(n);
  }
  return { toasts, seen: nextSeen };
}

/**
 * Tira da pilha os toasts cujo aviso deixou de estar pendente (o
 * programinha enviou sozinho, alguém marcou enviado ou descartou):
 * o cartão com botão de WhatsApp não pode ficar na tela depois que a
 * mensagem já saiu. Aviso que sumiu da lista mantém o cartão (não é
 * prova de envio).
 */
export function pruneSentToasts(
  toasts: Notification[],
  notifications: Notification[],
): Notification[] {
  const byId = new Map(notifications.map((n) => [n.id, n]));
  return toasts.filter((t) => {
    const current = byId.get(t.id);
    return !current || current.status === 'pendente';
  });
}

/** Na primeira abertura, marca os avisos existentes como já vistos (sem toast). */
export function markAllAsSeen(notifications: Notification[], seen: Set<string>): Set<string> {
  const next = new Set(seen);
  notifications.forEach((n) => next.add(n.id));
  return next;
}
