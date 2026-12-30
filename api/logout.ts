// POST /api/logout — revoga a família do refresh token do cookie
// HttpOnly e limpa o cookie (só ramo Supabase). Idempotente: sem
// cookie ou token desconhecido, responde ok do mesmo jeito.
import { send, type ApiRequest, type ApiResponse } from './_lib/http.js';
import { dbErrorMessage } from './_lib/dbError.js';
import { resolveBackend } from './_lib/backend.js';
import {
  clearRefreshCookie,
  getSupabaseDeps,
  readRefreshCookie,
  sha256Hex,
  SUPABASE_MISSING_ERROR,
  type SupabaseDeps,
} from './_lib/supabase.js';

export function createLogoutHandler(deps: SupabaseDeps | null) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!deps) {
      send(res, 503, { error: SUPABASE_MISSING_ERROR });
      return;
    }
    try {
      const refreshToken = readRefreshCookie(req);
      if (refreshToken) {
        await deps.rpc('auth_revoke_refresh_token', {
          p_token_hash: sha256Hex(refreshToken),
        });
      }
      clearRefreshCookie(res);
      send(res, 200, { ok: true });
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const backend = resolveBackend(req, res);
  if (!backend) return;
  if (backend !== 'supabase') {
    send(res, 503, { error: SUPABASE_MISSING_ERROR });
    return;
  }
  return createLogoutHandler(getSupabaseDeps())(req, res);
}
