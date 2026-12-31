// Selo da nuvem sem piscar (31/12/2026, vídeo do Dhiego): o canal
// Realtime caía e voltava em ~5s, o status oscilava
// sincronizado → erro → sincronizado e o banner de erro entrava e
// saía empurrando a tela atrás (Estoque pulava de posição).
//
// Regra honesta, sem esconder erro real:
// - Erro transitório (recupera dentro da espera) nunca aparece.
// - Erro persistente aparece depois da espera, com o motivo e a
//   hora da última sincronização boa.
// - Quem nunca sincronizou nesta sessão vê o erro na hora (não há
//   "sincronizado" anterior para preservar).
// - Status repetido não gera desenho novo na tela.
import type { CloudStatus } from './cloudSync';

export const CLOUD_ERROR_HOLD_MS = 10_000;

export interface CloudStatusGate {
  shown: CloudStatus;
  detail: string;
  pending: { status: CloudStatus; detail: string; since: number } | null;
  lastGoodAt: number | null;
}

export function initialCloudStatusGate(): CloudStatusGate {
  return { shown: 'off', detail: '', pending: null, lastGoodAt: null };
}

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function errorDetail(detail: string, lastGoodAt: number | null): string {
  const base = detail.trim();
  const good = lastGoodAt ? `Última sincronização boa às ${fmtTime(lastGoodAt)}.` : '';
  return [base, good].filter(Boolean).join(' ');
}

/**
 * Alimenta o portão com um status bruto e devolve o novo estado.
 * `showPendingAt` diz quando a tela deve reavaliar um erro segurado
 * (null = nada agendado). A tela só redesenha se shown/detail mudarem.
 */
export function gateCloudStatus(
  gate: CloudStatusGate,
  status: CloudStatus,
  detail: string,
  now: number,
  holdMs: number = CLOUD_ERROR_HOLD_MS,
): { gate: CloudStatusGate; showPendingAt: number | null } {
  if (status === 'online' || status === 'syncing' || status === 'connecting') {
    return {
      gate: {
        shown: status,
        detail: status === 'syncing' ? detail : '',
        pending: null,
        lastGoodAt: status === 'online' ? now : gate.lastGoodAt,
      },
      showPendingAt: null,
    };
  }
  // error | offline | off
  if (gate.shown === status || gate.lastGoodAt === null) {
    return {
      gate: { ...gate, shown: status, detail: errorDetail(detail, gate.lastGoodAt), pending: null },
      showPendingAt: null,
    };
  }
  const pending = gate.pending && gate.pending.status === status
    ? { ...gate.pending, detail }
    : { status, detail, since: now };
  if (now - pending.since >= holdMs) {
    return {
      gate: { ...gate, shown: status, detail: errorDetail(detail, gate.lastGoodAt), pending: null },
      showPendingAt: null,
    };
  }
  return {
    gate: { ...gate, pending },
    showPendingAt: pending.since + holdMs,
  };
}
