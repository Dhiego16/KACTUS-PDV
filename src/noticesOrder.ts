import type { Notification } from './types';

// Ordem da lista de Avisos (pedido do Dhiego em 01/01/2027): do mais
// recente para o mais antigo, pela data de criação do aviso. Vale para
// a lista inteira que ele vê (pendentes, enviados e descartados juntos).
// Aviso sem data válida não some nem quebra a lista: vai para o fim,
// mantendo a ordem em que estava. Empate de data também mantém a ordem
// original (ordenação estável). Não muda fila, envio nem toast: é só a
// ordem de exibição, numa cópia — a lista gravada fica como está.
export function ordenarAvisosPorData(notifications: Notification[]): Notification[] {
  const tempo = (n: Notification): number | null => {
    const t = Date.parse(n.createdAt || '');
    return Number.isNaN(t) ? null : t;
  };
  return notifications
    .map((n, i) => ({ n, i, t: tempo(n) }))
    .sort((a, b) => {
      if (a.t === null && b.t === null) return a.i - b.i;
      if (a.t === null) return 1;
      if (b.t === null) return -1;
      if (b.t !== a.t) return b.t - a.t;
      return a.i - b.i;
    })
    .map(({ n }) => n);
}
