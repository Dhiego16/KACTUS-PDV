// Flag de backend do servidor (migração Firestore → Supabase).
//
// PDV_BACKEND = 'firestore' | 'supabase'. Sem a variável, o padrão é
// 'firestore' — o comportamento de produção de hoje não muda até a
// virada ser feita de propósito nos dois lados (VITE_PDV_BACKEND no
// cliente + PDV_BACKEND aqui). Sem dual-write: um backend por vez.
//
// Divergência falha FECHADO com 503: valor inválido na variável, ou o
// cliente declarando outro backend no corpo da requisição
// ({ backend: 'supabase' | 'firestore' }, campo aditivo que o front
// manda nas chamadas /api/*), nunca mistura login num banco com dados
// no outro em silêncio.
import { readJsonBody, send, type ApiRequest, type ApiResponse } from './http.js';

export type PdvBackend = 'firestore' | 'supabase';

export const BACKEND_MISMATCH_ERROR =
  'Configuração do servidor inconsistente (banco de dados). Avise o dono — nada foi alterado.';

/** Backend configurado no servidor, ou null se a variável é inválida. */
export function serverBackend(
  env: Record<string, string | undefined> = process.env,
): PdvBackend | null {
  const raw = (env.PDV_BACKEND || 'firestore').trim().toLowerCase();
  if (raw === 'firestore' || raw === 'supabase') return raw;
  return null;
}

/**
 * Decide o backend da requisição. Devolve o backend, ou null depois de
 * já responder 503 (variável inválida ou cliente declarando outro
 * backend). Cliente antigo que não manda `backend` segue pelo servidor.
 */
export function resolveBackend(
  req: ApiRequest,
  res: ApiResponse,
  env: Record<string, string | undefined> = process.env,
): PdvBackend | null {
  const backend = serverBackend(env);
  if (!backend) {
    send(res, 503, { error: BACKEND_MISMATCH_ERROR });
    return null;
  }
  const declared = readJsonBody(req).backend;
  if (
    typeof declared === 'string' &&
    declared.trim() !== '' &&
    declared.trim().toLowerCase() !== backend
  ) {
    send(res, 503, { error: BACKEND_MISMATCH_ERROR });
    return null;
  }
  return backend;
}
