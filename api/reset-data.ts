// POST /api/reset-data — limpeza total dos dados da loja (só Dono/admin).
//
// Apaga clientes, produtos, OS, vendas, despesas, sessões de caixa e
// avisos na nuvem, zera a numeração (próxima OS #1001, próxima venda
// #5001) e incrementa a geração dos dados (meta/counters.dataEpoch).
// Preserva usuários, credenciais/PINs (coleção `credentials`, nem é
// tocada) e configurações da loja (meta/settings).
//
// A geração nova é a trava contra ressurreição: aparelho com a versão
// atual descarta a fila offline antiga e aceita os contadores zerados
// (cloudSync.applyRemoteDB / cloud.noteEpoch), e as regras do Firestore
// recusam escrita de dado com geração antiga (firestore.rules).
//
// Autenticação: Authorization: Bearer <idToken> com claim role=admin
// (mesmo caminho de /api/change-pin). O corpo precisa trazer a
// confirmação exata { confirm: 'APAGAR_TODOS_OS_DADOS' } — a tela pede
// confirmação forte com o nome da ação antes de chamar.
import { getAdmin, type AdminDeps } from './_lib/admin.js';
import {
  bearerToken,
  readJsonBody,
  send,
  type ApiRequest,
  type ApiResponse,
} from './_lib/http.js';
import { dbErrorMessage } from './_lib/dbError.js';
import { resolveBackend } from './_lib/backend.js';
import {
  asAuthLookup,
  getSupabaseDeps,
  SUPABASE_MISSING_ERROR,
  verifyStaffJwt,
  type SupabaseDeps,
} from './_lib/supabase.js';

export const RESET_CONFIRM = 'APAGAR_TODOS_OS_DADOS';

/** Coleções apagadas. `users`, `credentials` e `meta/settings` ficam. */
export const RESET_COLLECTIONS = [
  'customers',
  'products',
  'orders',
  'sales',
  'expenses',
  'cashSessions',
  'notifications',
  'subscriptions',
  'deviceSales',
] as const;

export function createResetDataHandler(admin: AdminDeps | null) {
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
    if (claims.role !== 'admin') {
      send(res, 403, { error: 'Somente o dono (admin) pode apagar os dados da loja.' });
      return;
    }
    // A claim do token pode estar velha (admin rebaixado/excluído há
    // pouco): para o endpoint mais destrutivo, confere o papel atual.
    const callerSnap = await admin.firestore.collection('users').doc(claims.uid).get();
    const caller = callerSnap.exists
      ? (callerSnap.data() as Record<string, unknown>)
      : null;
    if (!caller || caller.role !== 'admin') {
      send(res, 403, { error: 'Somente o dono (admin) pode apagar os dados da loja.' });
      return;
    }
    const body = readJsonBody(req);
    if (body.confirm !== RESET_CONFIRM) {
      send(res, 400, { error: 'Confirmação da limpeza não confere.' });
      return;
    }

    const countersRef = admin.firestore.collection('meta').doc('counters');
    const countersSnap = await countersRef.get();
    const current = countersSnap.exists
      ? (countersSnap.data() as Record<string, unknown>)
      : {};
    const currentEpoch =
      typeof current.dataEpoch === 'number' && Number.isInteger(current.dataEpoch)
        ? current.dataEpoch
        : 0;
    const dataEpoch = currentEpoch + 1;

    try {
    // Cerca primeiro: geração nova + contadores zerados antes de apagar.
    // A partir daqui, escrita de geração antiga é recusada pelas regras
    // e descartada pelos aparelhos atualizados.
    await countersRef.set(
      {
        nextOrderNumber: 1001,
        nextSaleNumber: 5001,
        nextDeviceSaleNumber: 1,
        dataEpoch,
        resetAt: new Date().toISOString(),
        resetBy: claims.uid,
      },
      { merge: true },
    );

    // Apaga em rodadas até esvaziar: pega também escrita antiga que
    // entrou na janela da limpeza. A tela avisa para não usar o PDV
    // durante a limpeza, então nada legítimo nasce nesse intervalo.
    const deleted: Record<string, number> = {};
    for (const name of RESET_COLLECTIONS) {
      let total = 0;
      for (let round = 0; round < 10; round++) {
        const snap = await admin.firestore.collection(name).get();
        if (snap.empty) break;
        for (const doc of snap.docs) {
          await admin.firestore.collection(name).doc(doc.id).delete();
          total += 1;
        }
      }
      deleted[name] = total;
    }

    // Compatibilidades confirmadas na loja ficam (conhecimento do
    // balcão), mas precisam migrar para a geração nova no servidor:
    // sem o carimbo, a próxima edição seria recusada pelas regras
    // (epochOk) e envenenaria a fila de sincronização do aparelho.
    const compatSnap = await admin.firestore.collection('compatibilities').get();
    for (const doc of compatSnap.docs) {
      await admin.firestore.collection('compatibilities').doc(doc.id).update({ dataEpoch });
    }

    // Créditos do painel zeram junto, já na geração nova.
    await admin.firestore.collection('meta').doc('panelCredits').set(
      { credits: 0, dataEpoch },
      { merge: true },
    );

    // Conferência final: contagens zeradas na nuvem.
    const remaining: Record<string, number> = {};
    for (const name of RESET_COLLECTIONS) {
      const snap = await admin.firestore.collection(name).get();
      remaining[name] = snap.docs.length;
    }

    send(res, 200, {
      ok: true,
      dataEpoch,
      nextOrderNumber: 1001,
      nextSaleNumber: 5001,
      nextDeviceSaleNumber: 1,
      deleted,
      remaining,
    });
    } catch {
      // Falha no meio: a cerca já pode ter subido e parte já apagado.
      // A mensagem não promete que nada aconteceu; rodar de novo é
      // seguro (idempotente nas contagens, geração avança outra vez).
      send(res, 500, {
        error:
          'A limpeza falhou no meio e pode ter sido parcial. Confira as contagens e tente de novo.',
        dataEpoch,
      });
    }
  };
}

// ---- Ramo Supabase (PDV_BACKEND=supabase) ----
// A limpeza vira UMA transação no banco (RPC reset_shop_data: cerca de
// época +1, apaga, recarimba compatibilidades, zera créditos) — sem a
// janela de falha parcial do Firestore. A RPC roda COM O JWT do
// usuário (is_admin confere claim + papel atual); o servidor confere
// antes assinatura, papel atual e token_version, como no change-pin.
// Resposta no mesmo formato do ramo Firestore (nomes de coleção).
const TABLE_TO_COLLECTION: Record<string, string> = {
  customers: 'customers',
  products: 'products',
  orders: 'orders',
  sales: 'sales',
  expenses: 'expenses',
  cash_sessions: 'cashSessions',
  notifications: 'notifications',
  subscriptions: 'subscriptions',
  device_sales: 'deviceSales',
};

export function createSupabaseResetDataHandler(deps: SupabaseDeps | null) {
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
        caller.credential?.tokenVersion !== claims.tokenVersion
      ) {
        send(res, 401, { error: 'Não autorizado.' });
        return;
      }
      if (caller.user.role !== 'admin') {
        send(res, 403, {
          error: 'Somente o dono (admin) pode apagar os dados da loja.',
        });
        return;
      }
      const body = readJsonBody(req);
      if (body.confirm !== RESET_CONFIRM) {
        send(res, 400, { error: 'Confirmação da limpeza não confere.' });
        return;
      }
      const result = (await deps.rpc(
        'reset_shop_data',
        { p_confirm: RESET_CONFIRM },
        token as string,
      )) as {
        dataEpoch?: number;
        nextOrderNumber?: number;
        nextSaleNumber?: number;
        nextDeviceSaleNumber?: number;
        deleted?: Record<string, number>;
      } | null;
      if (!result || typeof result.dataEpoch !== 'number') {
        send(res, 503, { error: dbErrorMessage(new Error('reset sem retorno')) });
        return;
      }
      const deleted: Record<string, number> = {};
      const remaining: Record<string, number> = {};
      for (const name of RESET_COLLECTIONS) {
        const table =
          Object.entries(TABLE_TO_COLLECTION).find(([, c]) => c === name)?.[0] ??
          name;
        deleted[name] = result.deleted?.[table] ?? 0;
        remaining[name] = 0;
      }
      send(res, 200, {
        ok: true,
        dataEpoch: result.dataEpoch,
        nextOrderNumber: result.nextOrderNumber ?? 1001,
        nextSaleNumber: result.nextSaleNumber ?? 5001,
        nextDeviceSaleNumber: result.nextDeviceSaleNumber ?? 1,
        deleted,
        remaining,
      });
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const backend = resolveBackend(req, res);
  if (!backend) return;
  if (backend === 'supabase') {
    return createSupabaseResetDataHandler(getSupabaseDeps())(req, res);
  }
  return createResetDataHandler(getAdmin())(req, res);
}
