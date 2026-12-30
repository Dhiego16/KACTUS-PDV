// Limite simples por IP, em memória (mapa do processo).
//
// É só a PRIMEIRA barreira (barata, por instância — zera a cada cold
// start). O limite que vale de verdade é o persistente no Supabase
// (private.rate_limit_buckets): /api/status dentro da RPC
// public_order_status e a IA via consume_rate_limit, compartilhados
// entre instâncias e sem mensalidade (auditoria 30/12/2026).
export interface RateBucket {
  count: number;
  resetAt: number;
}

const hits = new Map<string, RateBucket>();

/** Devolve true quando a chave já estourou `limit` requisições na janela. */
export function rateLimited(
  key: string,
  limit: number,
  windowMs: number,
  now: number = Date.now(),
): boolean {
  const cur = hits.get(key);
  if (!cur || now >= cur.resetAt) {
    hits.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  cur.count += 1;
  return cur.count > limit;
}

/** Só para testes. */
export function resetRateLimits(): void {
  hits.clear();
}
