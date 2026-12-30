// Backend único do PDV: Supabase (Firestore fechado em 30/12/2026,
// backup final no Drive do dono; o caminho Firestore foi removido do
// código nesta auditoria).
//
// Cliente antigo em cache que ainda declare outro backend no corpo
// ({ backend: 'firestore' }) falha FECHADO com 503 e mensagem clara —
// nunca mistura login num banco com dados no outro em silêncio.
// Cliente que não declara nada, ou declara 'supabase', segue normal.
import { readJsonBody, send, type ApiRequest, type ApiResponse } from './http.js';

export type PdvBackend = 'supabase';

export const BACKEND_MISMATCH_ERROR =
  'Esta versão do sistema está desatualizada (banco de dados antigo). Feche e abra o PDV de novo para atualizar — nada foi alterado.';

/** Backend do servidor: sempre Supabase desde o fechamento do Firestore. */
export function serverBackend(): PdvBackend {
  return 'supabase';
}

/**
 * Confere a declaração de backend do cliente. Devolve 'supabase', ou
 * null depois de já responder 503 (cliente declarando outro backend).
 */
export function resolveBackend(
  req: ApiRequest,
  res: ApiResponse,
): PdvBackend | null {
  const declared = readJsonBody(req).backend;
  if (
    typeof declared === 'string' &&
    declared.trim() !== '' &&
    declared.trim().toLowerCase() !== 'supabase'
  ) {
    send(res, 503, { error: BACKEND_MISMATCH_ERROR });
    return null;
  }
  return 'supabase';
}
