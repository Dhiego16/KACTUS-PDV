// Proteção de cota do Firestore (29/12/2026, pedido do Dhiego depois
// do estouro): lógica pura, testável no Node (tests/quotaGuard.mjs).
//
// Medir a cota total do dia sem faturamento (Blaze) o Firebase não
// deixa — não existe leitura de uso no plano gratuito. O que dá para
// fazer, e é o que este módulo governa:
// 1. Cortar o consumo repetido (sinal de vida, conferências).
// 2. Ao detectar erro de cota, entrar em MODO ECONÔMICO: parar de
//    martelar o banco com retry curto (cada tentativa é leitura/
//    escrita cobrada e não vai passar até o reset), espaçar tudo e
//    avisar na tela — sem travar a loja, que segue no backup local.

/** Sinal de vida do enviador: no máximo a cada 5 min (era 20s, depois
 * 2 min). Cada batida é 1 escrita + 1 leitura da transação + 1 leitura
 * em CADA aparelho com listener de avisos. */
export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
/** Janela "online" do enviador: 2 batidas + folga. */
export const HEARTBEAT_ONLINE_MS = 12 * 60 * 1000;
/** Conferência do sinal na tela de Avisos (leitura forçada do servidor). */
export const HEARTBEAT_CHECK_MS = 5 * 60 * 1000;

/** Quanto tempo o modo econômico dura após um erro de cota. */
export const ECO_MODE_MS = 30 * 60 * 1000;

export function isQuotaError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  const msg = (err as { message?: unknown })?.message;
  const status = (err as { status?: unknown })?.status;
  return (
    (typeof code === 'string' && code.includes('resource-exhausted')) ||
    code === 8 ||
    // Supabase/PostgREST: limite temporário chega como HTTP 429.
    status === 429 ||
    (typeof msg === 'string' && /RESOURCE_EXHAUSTED|Quota exceeded|too many requests/i.test(msg))
  );
}

/** Espera para reinscrever listener que caiu. Erro de cota: 5 min
 * fixos — reinscrever a cada 5-60s contra cota estourada só gasta
 * tentativa e não volta antes do reset. Erro comum: escada curta. */
export function listenerRetryDelay(attempt: number, quota: boolean): number {
  if (quota) return 5 * 60 * 1000;
  const delays = [5000, 15000, 30000, 60000];
  return delays[Math.min(attempt, delays.length - 1)];
}

/** Espera para retentar a fila de envio presa. Cresce até 5 min;
 * em modo econômico já começa no teto. */
export function outboxRetryDelay(attempt: number, eco: boolean): number {
  if (eco) return 5 * 60 * 1000;
  return Math.min(10000 * 2 ** attempt, 5 * 60 * 1000);
}

export function ecoActive(ecoUntilMs: number, nowMs: number): boolean {
  return ecoUntilMs > nowMs;
}
