// POST /api/refresh — renova o JWT de acesso a partir do cookie
// HttpOnly de renovação emitido no login (só ramo Supabase).
// Logout é POST /api/logout (api/logout.ts).
//
// Rotação com detecção de reuso no banco (auth_rotate_refresh_token):
// token já usado apresentado de novo revoga a família inteira. O JWT
// novo sai com claims frescas (papel/token_version atuais). Sessão
// inválida/expirada = 401 genérico; infra fora = 503 honesto.
import { send, type ApiRequest, type ApiResponse } from './_lib/http.js';
import { dbErrorMessage } from './_lib/dbError.js';
import { resolveBackend } from './_lib/backend.js';
import {
  clearRefreshCookie,
  getSupabaseDeps,
  newRefreshToken,
  readRefreshCookie,
  refreshExpiresAt,
  setRefreshCookie,
  sha256Hex,
  signStaffJwt,
  SUPABASE_MISSING_ERROR,
  type SupabaseDeps,
} from './_lib/supabase.js';

export const SESSION_INVALID_ERROR = 'Sessão expirada. Entre novamente.';

export function createRefreshHandler(deps: SupabaseDeps | null) {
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
      if (!refreshToken) {
        send(res, 401, { error: SESSION_INVALID_ERROR });
        return;
      }
      const next = newRefreshToken();
      const rotated = (await deps.rpc('auth_rotate_refresh_token', {
        p_old_token_hash: sha256Hex(refreshToken),
        p_new_token_hash: next.hash,
        p_expires_at: refreshExpiresAt(),
      })) as {
        result?: string;
        user?: {
          id: string;
          authUuid: string;
          name: string;
          role: string;
          tokenVersion: number;
        };
      } | null;
      if (!rotated || rotated.result !== 'ok' || !rotated.user) {
        clearRefreshCookie(res);
        send(res, 401, { error: SESSION_INVALID_ERROR });
        return;
      }
      setRefreshCookie(res, next.token);
      const { token, expiresAt } = signStaffJwt(
        deps,
        rotated.user,
        rotated.user.tokenVersion,
      );
      send(res, 200, {
        token,
        expiresAt,
        user: { id: rotated.user.id, name: rotated.user.name, role: rotated.user.role },
      });
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const backend = resolveBackend(req, res);
  if (!backend) return;
  if (backend !== 'supabase') {
    // Sessão por cookie só existe no ramo Supabase; no Firestore quem
    // renova é o SDK. Falha fechado em vez de fingir sucesso.
    send(res, 503, { error: SUPABASE_MISSING_ERROR });
    return;
  }
  return createRefreshHandler(getSupabaseDeps())(req, res);
}
