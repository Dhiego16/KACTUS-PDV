// POST /api/change-pin — gerencia as credenciais (hash scrypt) em
// `credentials/{userId}`. Nenhum cliente lê/escreve nessa coleção
// (ver firestore.rules); só o Admin SDK.
//
// Autenticação: Authorization: Bearer <idToken> (verifyIdToken + claim
// role). Formas de uso:
//   - admin: { userId, newPin } — define a senha de qualquer usuário.
//   - próprio usuário: { userId, currentPin, newPin } — troca a própria
//     senha (precisa da senha atual; o admin trocando a própria também
//     pode usar este formato, mas o formato admin não exige currentPin).
//   - admin: { userId, deleteCredentials: true } — apaga as credenciais
//     (usado ao excluir o usuário; o login dele passa a falhar até que
//     um admin defina uma senha nova, ou via bootstrap se for seedado).
//
// A senha nova precisa ter pelo menos 4 caracteres. Ao trocar, o PIN
// legado em texto puro (se ainda existir no doc do usuário) é apagado.
import { getAdmin, type AdminDeps } from './_lib/admin.js';
import { DELETE_FIELD } from './_lib/types.js';
import { hashPin, verifyPin } from './_lib/crypto.js';
import {
  bearerToken,
  readJsonBody,
  send,
  type ApiRequest,
  type ApiResponse,
} from './_lib/http.js';
import { GENERIC_LOGIN_ERROR, pinHashParams, SEED_PIN, SEED_USER_IDS } from './login.js';
import { resolveBackend } from './_lib/backend.js';
import {
  asAuthLookup,
  getSupabaseDeps,
  SUPABASE_MISSING_ERROR,
  verifyStaffJwt,
  type SupabaseDeps,
} from './_lib/supabase.js';
import { dbErrorMessage } from './_lib/dbError.js';

export const CHANGE_PIN_MIN_LENGTH = 4;

/** Confere a senha atual de um usuário (hash, PIN legado ou bootstrap do
 * seed). Não conta tentativa errada — o bloqueio por tentativas é feito
 * no login. */
async function verifyCurrentPin(
  admin: AdminDeps,
  userId: string,
  userData: Record<string, unknown>,
  currentPin: string,
): Promise<boolean> {
  const credSnap = await admin.firestore.collection('credentials').doc(userId).get();
  const cred = credSnap.exists ? (credSnap.data() as Record<string, unknown>) : null;
  if (cred && typeof cred.salt === 'string' && typeof cred.hash === 'string') {
    return verifyPin(currentPin, cred as { salt: string; hash: string });
  }
  if (typeof userData.pin === 'string' && userData.pin) return userData.pin === currentPin;
  if (SEED_USER_IDS.includes(userId) && currentPin === SEED_PIN) return true;
  return false;
}

export function createChangePinHandler(admin: AdminDeps | null) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!admin) {
      send(res, 503, {
        error:
          'Serviço indisponível: o servidor não tem a chave da conta de serviço do Firebase (variável FIREBASE_SERVICE_ACCOUNT).',
      });
      return;
    }
    const token = bearerToken(req);
    if (!token) {
      send(res, 401, { error: 'Não autorizado.' });
      return;
    }
    let claims: { uid: string; role?: string };
    try {
      claims = await admin.auth.verifyIdToken(token);
    } catch {
      send(res, 401, { error: 'Não autorizado.' });
      return;
    }
    try {
    const body = readJsonBody(req);
    const userId = typeof body.userId === 'string' ? body.userId : '';
    if (!userId) {
      send(res, 400, { error: 'Informe o usuário.' });
      return;
    }
    const isAdmin = claims.role === 'admin';
    const isSelf = claims.uid === userId;

    if (body.deleteCredentials === true) {
      if (!isAdmin) {
        send(res, 403, { error: 'Somente o dono (admin) pode fazer isso.' });
        return;
      }
      await admin.firestore.collection('credentials').doc(userId).delete();
      send(res, 200, { ok: true });
      return;
    }

    const newPin = typeof body.newPin === 'string' ? body.newPin.trim() : '';
    if (newPin.length < CHANGE_PIN_MIN_LENGTH) {
      send(res, 400, { error: 'A nova senha precisa ter pelo menos 4 dígitos.' });
      return;
    }
    if (!isSelf && !isAdmin) {
      send(res, 403, { error: 'Somente o dono (admin) pode fazer isso.' });
      return;
    }
    if (isSelf && !isAdmin) {
      const currentPin = typeof body.currentPin === 'string' ? body.currentPin.trim() : '';
      const userSnap = await admin.firestore.collection('users').doc(userId).get();
      if (!userSnap.exists) {
        send(res, 404, { error: 'Usuário não encontrado.' });
        return;
      }
      const ok = await verifyCurrentPin(
        admin,
        userId,
        userSnap.data() as Record<string, unknown>,
        currentPin,
      );
      if (!ok) {
        send(res, 401, { error: GENERIC_LOGIN_ERROR });
        return;
      }
    }

    await admin.firestore
      .collection('credentials')
      .doc(userId)
      .set({ ...hashPin(newPin), failedAttempts: 0, lockedUntil: 0 }, { merge: true });
    // Apaga um eventual PIN legado em texto puro que ainda esteja no doc.
    try {
      await admin.firestore.collection('users').doc(userId).update({ pin: DELETE_FIELD });
    } catch {
      // O doc pode não existir (usuário apagado no meio do caminho);
      // a credencial já foi gravada, então não falha a requisição.
    }
    send(res, 200, { ok: true });
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

// ---- Ramo Supabase (PDV_BACKEND=supabase) ----
// Mesmas regras do ramo Firestore. Autenticação: JWT HS256 da equipe
// (assinatura + expiração) E conferência do papel/token_version
// ATUAIS no banco — token de usuário rebaixado/excluído ou de antes da
// última troca de PIN não vale. Trocar o PIN incrementa token_version
// e revoga refresh tokens: sessões antigas caem na hora.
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
        caller.credential?.tokenVersion !== claims.tokenVersion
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
      if (newPin.length < CHANGE_PIN_MIN_LENGTH) {
        send(res, 400, { error: 'A nova senha precisa ter pelo menos 4 dígitos.' });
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
        const ok =
          cred?.salt && cred?.hash
            ? verifyPin(currentPin, { salt: cred.salt, hash: cred.hash })
            : SEED_USER_IDS.includes(userId) && currentPin === SEED_PIN;
        if (!ok) {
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
  const backend = resolveBackend(req, res);
  if (!backend) return;
  if (backend === 'supabase') {
    return createSupabaseChangePinHandler(getSupabaseDeps())(req, res);
  }
  return createChangePinHandler(getAdmin())(req, res);
}
