// POST /api/login — { username, pin } → { token, user: { id, name, role } }
//
// - Busca o usuário pelo nome (case-insensitive) via Admin SDK.
// - Verifica o PIN contra o hash scrypt em `credentials/{userId}`.
// - Migração (primeiro login via servidor): se não há credencial e o doc
//   do usuário ainda tem o PIN legado em texto puro, confere contra ele;
//   se bater, cria o hash e APAGA o campo `pin` do usuário.
// - Bootstrap de primeira implantação: usuário seedado (u-admin, u-caixa
//   ou u-tecnico) sem credencial e sem PIN legado entra com '1234' e o
//   hash é criado na hora.
// - Bloqueio: após 5 tentativas erradas, o usuário fica bloqueado por
//   15 minutos (failedAttempts/lockedUntil no doc de credencial).
// - Erros sempre genéricos ("Usuário ou senha incorretos."), exceto 503
//   quando a variável FIREBASE_SERVICE_ACCOUNT não existe — e NUNCA há
//   fallback para verificação local de PIN (fail closed).
// - Devolve um custom token com claim { role }; o uid é o id do usuário.
import { getAdmin, type AdminDeps } from './_lib/admin.js';
import { DELETE_FIELD } from './_lib/types.js';
import { hashPin, verifyPin } from './_lib/crypto.js';
import { readJsonBody, send, type ApiRequest, type ApiResponse } from './_lib/http.js';
import { dbErrorMessage } from './_lib/dbError.js';
import { resolveBackend } from './_lib/backend.js';
import {
  asAuthLookup,
  getSupabaseDeps,
  newRefreshToken,
  refreshExpiresAt,
  setRefreshCookie,
  signStaffJwt,
  SUPABASE_MISSING_ERROR,
  type SupabaseDeps,
} from './_lib/supabase.js';

export const GENERIC_LOGIN_ERROR = 'Usuário ou senha incorretos.';
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCK_MINUTES = 15;
export const SEED_USER_IDS = ['u-admin', 'u-caixa', 'u-tecnico'];
export const SEED_PIN = '1234';

export const SERVICE_ACCOUNT_MISSING_ERROR =
  'Login indisponível: o servidor não tem a chave da conta de serviço do Firebase (variável FIREBASE_SERVICE_ACCOUNT).';

export function createLoginHandler(admin: AdminDeps | null) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!admin) {
      send(res, 503, { error: SERVICE_ACCOUNT_MISSING_ERROR });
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

    // A coleção de usuários é pequena (equipe da loja): varredura por nome.
    const snap = await admin.firestore.collection('users').get();
    const userDoc = snap.docs.find((d) => {
      const data = d.data();
      return (
        typeof data?.name === 'string' &&
        data.name.trim().toLocaleLowerCase('pt-BR') === username.toLocaleLowerCase('pt-BR')
      );
    });
    if (!userDoc) {
      send(res, 401, { error: GENERIC_LOGIN_ERROR });
      return;
    }
    const user = userDoc.data() as Record<string, unknown>;
    const userId = userDoc.id;
    const credRef = admin.firestore.collection('credentials').doc(userId);
    const credSnap = await credRef.get();
    const cred = credSnap.exists ? (credSnap.data() as Record<string, unknown>) : null;
    const now = Date.now();

    // Bloqueado: erro genérico, sem revelar o bloqueio.
    if (cred && typeof cred.lockedUntil === 'number' && cred.lockedUntil > now) {
      send(res, 401, { error: GENERIC_LOGIN_ERROR });
      return;
    }

    let ok = false;
    let migrated = false;
    if (cred && typeof cred.salt === 'string' && typeof cred.hash === 'string') {
      ok = verifyPin(pin, cred as { salt: string; hash: string });
    } else if (typeof user.pin === 'string' && user.pin) {
      // Migração do PIN legado (texto puro) — uma única vez.
      ok = user.pin === pin;
      if (ok) migrated = true;
    } else if (SEED_USER_IDS.includes(userId) && pin === SEED_PIN) {
      // Bootstrap dos usuários seedados na primeira implantação.
      ok = true;
      migrated = true;
    }

    if (!ok) {
      const failed = (typeof cred?.failedAttempts === 'number' ? cred.failedAttempts : 0) + 1;
      const patch: Record<string, unknown> = { failedAttempts: failed };
      if (failed >= MAX_FAILED_ATTEMPTS) {
        patch.lockedUntil = now + LOCK_MINUTES * 60 * 1000;
      }
      await credRef.set(patch, { merge: true });
      send(res, 401, { error: GENERIC_LOGIN_ERROR });
      return;
    }

    // Login ok: (re)cria o hash, zera as tentativas e destrava.
    await credRef.set({ ...hashPin(pin), failedAttempts: 0, lockedUntil: 0 }, { merge: true });
    if (migrated && typeof user.pin === 'string') {
      await admin.firestore
        .collection('users')
        .doc(userId)
        .update({ pin: DELETE_FIELD });
    }
    const token = await admin.auth.createCustomToken(userId, { role: user.role });
    send(res, 200, {
      token,
      user: { id: userId, name: user.name, role: user.role },
    });
    } catch (err) {
      // Cota estourada / banco fora: 503 honesto, nunca "senha incorreta"
      // (29/12/2026 a cota gratuita estourou e parecia senha errada).
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

// ---- Ramo Supabase (PDV_BACKEND=supabase) ----
// Mesmo contrato do ramo Firestore, mais `expiresAt` e cookie HttpOnly
// de renovação (POST /api/refresh). PIN conferido contra o hash scrypt
// migrado (private.credentials via RPC só-service_role); bloqueio
// 5 tentativas/15 min preservado; qualquer erro de infra = 503
// honesto, nunca "senha incorreta" (lição de 29/12/2026).
export function createSupabaseLoginHandler(deps: SupabaseDeps | null) {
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
      } else if (SEED_USER_IDS.includes(user.id) && pin === SEED_PIN) {
        ok = true;
        bootstrap = true;
      }
      if (!ok) {
        await deps.rpc('auth_record_login_failure', { p_user_id: user.id });
        send(res, 401, { error: GENERIC_LOGIN_ERROR });
        return;
      }
      const success = (await deps.rpc('auth_record_login_success', {
        p_user_id: user.id,
        // Hash novo só no bootstrap; login normal preserva o hash
        // migrado (ninguém troca de senha na migração).
        p_salt: bootstrap ? undefined : null,
        ...(bootstrap ? pinHashParams(pin) : {}),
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
  const backend = resolveBackend(req, res);
  if (!backend) return;
  if (backend === 'supabase') {
    return createSupabaseLoginHandler(getSupabaseDeps())(req, res);
  }
  return createLoginHandler(getAdmin())(req, res);
}
