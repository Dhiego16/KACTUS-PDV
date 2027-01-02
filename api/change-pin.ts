// POST /api/change-pin — define/troca a senha (hash scrypt em
// private.credentials, via RPC só-service_role). Backend único:
// Supabase (Firestore fechado em 30/12/2026).
//
// Autenticação: JWT HS256 da equipe (assinatura + expiração) E
// conferência do papel/token_version ATUAIS no banco — token de
// usuário rebaixado/excluído ou de antes da última troca de PIN não
// vale. Trocar o PIN incrementa token_version, revoga refresh tokens
// e limpa a marca de troca obrigatória: sessões antigas caem na hora.
//
// Formas de uso:
//   - admin: { userId, newPin } — define a senha de qualquer usuário.
//   - próprio usuário: { userId, currentPin, newPin } — troca a
//     própria (precisa da atual; admin trocando a própria pode usar
//     o formato admin).
//   - admin: { userId, deleteCredentials: true } — apaga as
//     credenciais (ao excluir o usuário; o login dele passa a falhar
//     até um admin definir senha nova — sem senha inicial conhecida).
//
// Auditoria 30/12/2026: senha nova fraca/óbvia (sequência, repetida,
// óbvia — ver _lib/pinPolicy) é recusada com 400 e mensagem clara,
// para admin e para o próprio usuário.
import { verifyPin } from './_lib/crypto.js';
import { newPinError } from './_lib/pinPolicy.js';
import {
  bearerToken,
  readJsonBody,
  send,
  type ApiRequest,
  type ApiResponse,
} from './_lib/http.js';
import { GENERIC_LOGIN_ERROR, pinHashParams, bootstrapPin, SEED_USER_IDS } from './login.js';
import { resolveBackend } from './_lib/backend.js';
import {
  asAuthLookup,
  getSupabaseDeps,
  SUPABASE_MISSING_ERROR,
  verifyStaffJwt,
  type SupabaseDeps,
} from './_lib/supabase.js';
import { dbErrorMessage } from './_lib/dbError.js';

export const CHANGE_PIN_MIN_LENGTH = 6;

export function createSupabaseChangePinHandler(deps: SupabaseDeps | null) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!deps) {
      send(res, 503, { error: SUPABASE_MISSING_ERROR });
      return;
    }
    const token = bearerToken(req);
    const claims = token ? verifyStaffJwt(deps, token) : null;
    if (!claims) {
      send(res, 401, { error: 'Não autorizado.' });
      return;
    }
    try {
      const caller = asAuthLookup(
        await deps.rpc('auth_lookup_user_by_id', { p_user_id: claims.appUserId }),
      );
      if (
        !caller ||
        caller.user.active === false ||
        caller.user.role !== claims.appRole ||
        caller.credential?.tokenVersion !== claims.tokenVersion ||
        !caller.credential?.hash || !caller.credential?.salt
      ) {
        send(res, 401, { error: 'Não autorizado.' });
        return;
      }
      const body = readJsonBody(req);
      const userId = typeof body.userId === 'string' ? body.userId : '';
      if (!userId) {
        send(res, 400, { error: 'Informe o usuário.' });
        return;
      }
      const isAdmin = caller.user.role === 'admin';
      const isSelf = claims.appUserId === userId;

      if (body.deleteCredentials === true) {
        if (!isAdmin) {
          send(res, 403, { error: 'Somente o dono (admin) pode fazer isso.' });
          return;
        }
        await deps.rpc('auth_delete_credentials', {
          p_user_id: userId,
          p_actor_user_id: claims.appUserId,
        });
        send(res, 200, { ok: true });
        return;
      }

      const newPin = typeof body.newPin === 'string' ? body.newPin.trim() : '';
      const pinErr = newPinError(newPin);
      if (pinErr) {
        send(res, 400, { error: pinErr });
        return;
      }
      if (!isSelf && !isAdmin) {
        send(res, 403, { error: 'Somente o dono (admin) pode fazer isso.' });
        return;
      }
      if (isSelf && !isAdmin) {
        const currentPin =
          typeof body.currentPin === 'string' ? body.currentPin.trim() : '';
        const target = asAuthLookup(
          await deps.rpc('auth_lookup_user_by_id', { p_user_id: userId }),
        );
        if (!target) {
          send(res, 404, { error: 'Usuário não encontrado.' });
          return;
        }
        const cred = target.credential;
        // Mesma trava do login: reserva a tentativa antes de conferir
        // (teto de 5 mesmo em paralelo; travado nem confere). Antes as
        // falhas eram contadas mas o bloqueio nunca era conferido, e
        // uma sessão aberta tentava o PIN atual sem limite.
        if (cred?.salt && cred?.hash) {
          const allowed = await deps.rpc('auth_begin_login_attempt', { p_user_id: userId });
          if (allowed !== true) {
            verifyPin(currentPin, { salt: '00'.repeat(16), hash: '00'.repeat(64) });
            send(res, 401, { error: GENERIC_LOGIN_ERROR });
            return;
          }
        }
        const ok =
          cred?.salt && cred?.hash
            ? verifyPin(currentPin, { salt: cred.salt, hash: cred.hash })
            : SEED_USER_IDS.includes(userId) && bootstrapPin() !== null && currentPin === bootstrapPin();
        if (!ok) {
          // Com hash, a reserva acima já contou a tentativa.
          if (!(cred?.salt && cred?.hash)) {
            await deps.rpc('auth_record_login_failure', { p_user_id: userId }).catch(() => null);
          }
          send(res, 401, { error: GENERIC_LOGIN_ERROR });
          return;
        }
      }
      const params = pinHashParams(newPin);
      await deps.rpc('auth_set_pin', {
        p_user_id: userId,
        p_salt: params.p_salt,
        p_hash: params.p_hash,
        p_params: params.p_params,
        p_actor_user_id: claims.appUserId,
      });
      send(res, 200, { ok: true });
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!resolveBackend(req, res)) return;
  return createSupabaseChangePinHandler(getSupabaseDeps())(req, res);
}
