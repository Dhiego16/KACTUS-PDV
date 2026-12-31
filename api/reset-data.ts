// POST /api/reset-data — limpeza total dos dados da loja (só Dono/admin).
//
// Apaga clientes, produtos, OS, vendas, despesas, sessões de caixa,
// avisos, assinaturas e vendas de aparelho, zera a numeração (próxima
// OS #1001, próxima venda #5001) e incrementa a geração dos dados.
// Preserva usuários, credenciais/PINs e configurações da loja.
// A geração nova é a trava contra ressurreição: aparelho com geração
// antiga descarta a fila offline e aceita os contadores zerados.
//
// Backend único: Supabase (Firestore fechado em 30/12/2026). A limpeza
// é UMA transação no banco (RPC reset_shop_data: cerca de época +1,
// apaga, recarimba compatibilidades, zera créditos). A RPC roda COM O
// JWT do usuário (is_admin confere claim + papel atual); o servidor
// confere antes assinatura, papel atual e token_version, como no
// change-pin. O corpo precisa trazer a confirmação exata
// { confirm: 'APAGAR_TODOS_OS_DADOS' }.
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

/** Coleções apagadas (nomes da tela). Usuários/senhas/config ficam. */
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
        caller.credential?.tokenVersion !== claims.tokenVersion ||
      !caller.credential?.hash || caller.credential?.mustChangePin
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
  if (!resolveBackend(req, res)) return;
  return createSupabaseResetDataHandler(getSupabaseDeps())(req, res);
}
