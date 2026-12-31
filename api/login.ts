// POST /api/login — { username, pin } → { token, expiresAt, user,
// mustChangePin } + cookie HttpOnly de renovação (POST /api/refresh).
//
// Backend único: Supabase (Firestore fechado em 30/12/2026). PIN
// conferido contra o hash scrypt (private.credentials via RPC
// só-service_role); bloqueio 5 tentativas/15 min; qualquer erro de
// infra = 503 honesto, nunca "senha incorreta" (lição de 29/12/2026).
//
// Auditoria 30/12/2026 (PIN):
// - NÃO existe mais senha inicial conhecida no código público. O
//   bootstrap de um acesso seedado sem credencial só acontece com a
//   variável BOOTSTRAP_PIN definida no servidor (mín. 6, fora da
//   política de senha fraca) — sem ela, ninguém entra sem credencial
//   e o dono define a senha pela tela Equipe.
// - Quem entra com senha fraca/óbvia (ex.: a inicial antiga) recebe
//   mustChangePin=true e a tela obriga a trocar antes de usar o PDV;
//   a marca fica no banco (credentials.must_change_pin) para o
//   refresh na abertura não burlar a troca. Quem já tem senha própria
//   não óbvia entra normal, sem troca forçada.
import { hashPin, verifyPin } from './_lib/crypto.js';
import { isWeakPin } from './_lib/pinPolicy.js';
import { clientIp, readJsonBody, send, type ApiRequest, type ApiResponse } from './_lib/http.js';
import { dbErrorMessage } from './_lib/dbError.js';
import { resolveBackend } from './_lib/backend.js';
import {
  asAuthLookup,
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

export const GENERIC_LOGIN_ERROR = 'Usuário ou senha incorretos.';
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;
export const SEED_USER_IDS = ['u-admin', 'u-caixa', 'u-tecnico'];

/**
 * Senha de bootstrap vinda do servidor (BOOTSTRAP_PIN), ou null.
 * Fraca/curta demais é ignorada (fail closed): bootstrap nunca pode
 * ser uma senha adivinhável, nem por engano de configuração.
 */
export function bootstrapPin(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = (env.BOOTSTRAP_PIN || '').trim();
  if (raw.length < 6 || isWeakPin(raw)) return null;
  return raw;
}

export function createSupabaseLoginHandler(
  deps: SupabaseDeps | null,
  env: Record<string, string | undefined> = process.env,
) {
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
      const body = readJsonBody(req);
      const username = typeof body.username === 'string' ? body.username.trim() : '';
      const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
      if (!username || !pin) {
        send(res, 401, { error: GENERIC_LOGIN_ERROR });
        return;
      }
      const lookup = asAuthLookup(
        await deps.rpc('auth_lookup_user', { p_username: username }),
      );
      if (!lookup) {
        // Usuário inexistente: confere contra hash dummy para o tempo
        // de resposta não revelar existência, e responde o genérico.
        verifyPin(pin, { salt: '00'.repeat(16), hash: '00'.repeat(64) });
        send(res, 401, { error: GENERIC_LOGIN_ERROR });
        return;
      }
      const { user, credential } = lookup;
      const lockedUntil = credential?.lockedUntil
        ? Date.parse(credential.lockedUntil)
        : 0;
      if (lockedUntil > Date.now()) {
        send(res, 401, { error: GENERIC_LOGIN_ERROR });
        return;
      }
      let ok = false;
      let bootstrap = false;
      if (credential?.salt && credential?.hash) {
        ok = verifyPin(pin, { salt: credential.salt, hash: credential.hash });
      } else if (SEED_USER_IDS.includes(user.id)) {
        const boot = bootstrapPin(env);
        if (boot && pin === boot) {
          ok = true;
          bootstrap = true;
        }
      }
      if (!ok) {
        await deps.rpc('auth_record_login_failure', { p_user_id: user.id });
        if (user.role === 'admin') {
          if (typeof deps.rest === 'function') if (typeof deps.rest === 'function') await deps.rest('passkey_login_attempts', { method: 'POST', body: { user_id: user.id, kind: 'pin_errado', ip: clientIp(req) } }).catch(() => null);
        }
        send(res, 401, { error: GENERIC_LOGIN_ERROR });
        return;
      }
      // Dono com Face ID cadastrado: PIN adivinhado NÃO abre sozinho
      // em aparelho novo. Aparelho conhecido (cookie de renovação
      // válido dele) entra; aparelho novo pede PIN + Face ID (a tela
      // chama /api/passkey na sequência, inclusive QR do iPhone no PC).
      if (user.role === 'admin' && !bootstrap) {
        const creds = (typeof deps.rest === 'function'
          ? await deps.rest(
            `passkey_credentials?select=credential_id&user_id=eq.${encodeURIComponent(user.id)}&revoked_at=is.null&limit=1`,
          ).catch(() => [])
          : []) as unknown[];
        if (Array.isArray(creds) && creds.length > 0) {
          const cookie = readRefreshCookie(req);
          const owner = cookie
            ? await deps.rpc('auth_refresh_token_owner', { p_token_hash: sha256Hex(cookie) }).catch(() => null)
            : null;
          const knownDevice = owner === user.id;
          if (typeof deps.rest === 'function') await deps.rest('passkey_login_attempts', {
            method: 'POST',
            body: { user_id: user.id, kind: knownDevice ? 'pin_aparelho_conhecido' : 'pin_ok_aguardando_faceid', ip: clientIp(req) },
          }).catch(() => null);
          if (!knownDevice) {
            send(res, 200, {
              requiresPasskey: true,
              user: { id: user.id, name: user.name, role: user.role },
              error: 'PIN certo. Agora confirme com Face ID para abrir o Dono neste aparelho.',
            });
            return;
          }
        }
      }
      // Troca obrigatória: bootstrap ou senha fraca/óbvia (inclui a
      // inicial antiga) ou marca já gravada no banco.
      const mustChangePin =
        bootstrap || isWeakPin(pin) || credential?.mustChangePin === true;
      const success = (await deps.rpc('auth_record_login_success', {
        p_user_id: user.id,
        // Hash novo só no bootstrap; login normal preserva o hash
        // atual (ninguém troca de senha sem pedir).
        p_salt: bootstrap ? undefined : null,
        ...(bootstrap ? pinHashParams(pin) : {}),
        p_must_change_pin: mustChangePin,
      })) as { tokenVersion?: number } | null;
      const tokenVersion =
        typeof success?.tokenVersion === 'number'
          ? success.tokenVersion
          : credential?.tokenVersion ?? 1;
      const refresh = newRefreshToken();
      await deps.rpc('auth_create_refresh_token', {
        p_user_id: user.id,
        p_token_hash: refresh.hash,
        p_family_id: refresh.familyId,
        p_expires_at: refreshExpiresAt(),
      });
      setRefreshCookie(res, refresh.token);
      const { token, expiresAt } = signStaffJwt(deps, user, tokenVersion);
      send(res, 200, {
        token,
        expiresAt,
        mustChangePin,
        user: { id: user.id, name: user.name, role: user.role },
      });
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

/** hashPin no formato dos parâmetros das RPCs auth_*. */
export function pinHashParams(pin: string): {
  p_salt: string;
  p_hash: string;
  p_params: Record<string, unknown>;
} {
  const h = hashPin(pin);
  return {
    p_salt: h.salt,
    p_hash: h.hash,
    p_params: { algo: 'scrypt', N: 16384, r: 8, p: 1, keylen: 64, encoding: 'hex' },
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!resolveBackend(req, res)) return;
  return createSupabaseLoginHandler(getSupabaseDeps())(req, res);
}
