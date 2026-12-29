// Um enviador só (29/12/2026): se dois PCs tiverem o programinha com
// WhatsApps diferentes, os dois PDVs enxergam os mesmos avisos
// pendentes e cada um mandaria para o seu programinha — a trava
// anti-duplicado do programinha é local, então o cliente receberia
// duas vezes, uma de cada número. A trava de verdade fica na nuvem:
//
// 1. Enviador oficial: o Dono designa UM PC (configurações da loja,
//    settings.whatsappEnviadorId). PC que não é o oficial não envia
//    automático — bloqueia com aviso claro. Sem designação ainda, o
//    envio segue como antes (não quebra a loja atual), mas a tela do
//    Dono pede a designação.
// 2. Reivindicação atômica por aviso: antes de mandar para o
//    programinha, o PDV reivindica o aviso numa transação do
//    Firestore (claimBy/claimUntil). Dois PCs em corrida: só um
//    ganha a reivindicação; o outro desiste sem enviar. A
//    reivindicação vence em 10 min (PC que morreu no meio não trava
//    o aviso para sempre) e o mesmo PC pode renovar a sua.

export const CLAIM_MS = 10 * 60 * 1000;
/** Sinal de vida do enviador oficial: batida a cada 5 min (quotaGuard),
 * online se bateu há até 12 min (2 batidas + folga). */
import { HEARTBEAT_ONLINE_MS } from './quotaGuard';
export { HEARTBEAT_ONLINE_MS };

/** Documento especial na coleção notifications com o sinal de vida do
 * enviador e a última tentativa de outro PC. Não é aviso: fica fora
 * do DB/lista (cloudSync filtra) e usa a coleção que a equipe já pode
 * escrever — sem regra nova no Firestore para publicar. */
export const SENDER_DOC_ID = '__whatsapp_enviador__';

export interface SenderGate {
  pode: boolean;
  motivo: 'oficial' | 'sem-designacao' | 'outro-pc' | 'sem-identidade';
}

/** Este PC pode enviar automático? `oficialId` é o designado pelo
 * Dono nas configurações; `pcId` é a identidade do programinha deste
 * PC (gateway /status). Programinha antigo sem pcId: sem identidade,
 * só envia se ninguém foi designado ainda (compatibilidade). */
export function senderGate(oficialId: string | undefined, pcId: string | null | undefined): SenderGate {
  if (!oficialId) return { pode: true, motivo: 'sem-designacao' };
  if (!pcId) return { pode: false, motivo: 'sem-identidade' };
  return pcId === oficialId
    ? { pode: true, motivo: 'oficial' }
    : { pode: false, motivo: 'outro-pc' };
}

export interface ClaimState {
  status?: string;
  claimBy?: string;
  claimUntil?: string;
}

/** Decisão pura da reivindicação, aplicada dentro da transação:
 * ganha quem chegar primeiro; o dono da reivindicação renova; outro
 * PC só assume depois do vencimento. Aviso que não está pendente
 * nunca é reivindicado. */
export function decideClaim(
  atual: ClaimState | null,
  pcId: string,
  agoraMs: number,
): { ganha: boolean; claimUntil: string } {
  const claimUntil = new Date(agoraMs + CLAIM_MS).toISOString();
  if (!atual || atual.status !== 'pendente') return { ganha: false, claimUntil };
  const venceEm = atual.claimUntil ? Date.parse(atual.claimUntil) : 0;
  if (atual.claimBy && atual.claimBy !== pcId && venceEm > agoraMs) {
    return { ganha: false, claimUntil };
  }
  return { ganha: true, claimUntil };
}

export interface SenderHeartbeat {
  pcId?: string;
  nomePc?: string;
  numero?: string | null;
  heartbeatAt?: string;
  desde?: string;
  bloqueadoId?: string;
  bloqueadoNome?: string;
  bloqueadoAt?: string;
}

export function senderOnline(hb: SenderHeartbeat | null, agoraMs: number): boolean {
  if (!hb?.heartbeatAt) return false;
  return agoraMs - Date.parse(hb.heartbeatAt) <= HEARTBEAT_ONLINE_MS;
}
