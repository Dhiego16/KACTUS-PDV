// POST /api/compatibility-ai — pesquisa de compatibilidade com Gemini
// (plano gratuito), pedido do Dhiego em 27/12/2026.
//
// Autenticação: Authorization: Bearer <JWT da equipe> de usuário
// logado do PDV (qualquer papel), com conferência do papel/
// token_version ATUAIS no banco, igual ao change-pin. Backend único:
// Supabase (Firestore fechado em 30/12/2026). A chave do Gemini vive
// só na variável GEMINI_API_KEY do servidor (Vercel hoje; na
// cópia Cloudflare, secret da Edge Function) e nunca sai dele.
//
// Entrada: { model, kind? } — só o nome do modelo e o tipo
// ("capa" | "pelicula" | "ambos"). Nenhum dado de cliente.
// Saída: { available, candidates, reason? }. Sem chave, cota esgotada
// ou erro: available:false e a tela avisa o motivo (nunca silêncio).
//
// Limite de uso PERSISTENTE e compartilhado (auditoria 30/12/2026):
// tabela private.rate_limit_buckets no Supabase via RPC
// consume_rate_limit (só service_role), sem mensalidade — 30
// pesquisas/hora por usuário e 60/hora por IP (hash, nunca IP cru),
// valendo entre instâncias serverless e cold starts. O limite em
// memória continua como primeira barreira barata. Se o banco do
// limite falhar, a IA responde reason 'erro' (não queima cota sem
// controle) e a tela avisa.
import {
  bearerToken,
  clientIp,
  readJsonBody,
  send,
  type ApiRequest,
  type ApiResponse,
} from './_lib/http.js';
import { rateLimited } from './_lib/rateLimit.js';
import { resolveBackend } from './_lib/backend.js';
import {
  asAuthLookup,
  getSupabaseDeps,
  sha256Hex,
  verifyStaffJwt,
  type SupabaseDeps,
} from './_lib/supabase.js';
import { callGemini, parseAiRequest, type GeminiCallResult } from './_lib/geminiCompat.js';

const STAFF_ROLES = ['admin', 'caixa', 'tecnico'];
export const AI_USER_LIMIT = 30;
export const AI_IP_LIMIT = 60;
export const AI_WINDOW_SECONDS = 60 * 60;

export function createSupabaseCompatibilityAiHandler(
  deps: SupabaseDeps | null,
  call: typeof callGemini = callGemini,
) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!deps) {
      send(res, 200, { available: false, candidates: [], reason: 'erro' });
      return;
    }
    const token = bearerToken(req);
    if (!token) {
      send(res, 401, { error: 'Faça login para pesquisar.' });
      return;
    }
    const claims = verifyStaffJwt(deps, token);
    if (!claims) {
      send(res, 401, { error: 'Sessão inválida. Entre de novo.' });
      return;
    }
    let role = '';
    try {
      const caller = asAuthLookup(
        await deps.rpc('auth_lookup_user_by_id', { p_user_id: claims.appUserId }),
      );
      if (
        !caller ||
        caller.user.active === false ||
        caller.user.role !== claims.appRole ||
        caller.credential?.tokenVersion !== claims.tokenVersion ||
      !caller.credential?.hash || caller.credential?.mustChangePin
      ) {
        send(res, 401, { error: 'Sessão inválida. Entre de novo.' });
        return;
      }
      role = caller.user.role;
    } catch {
      send(res, 200, { available: false, candidates: [], reason: 'erro' });
      return;
    }
    if (!STAFF_ROLES.includes(role)) {
      send(res, 403, { error: 'Sem permissão para pesquisar.' });
      return;
    }
    const parsed = parseAiRequest(readJsonBody(req));
    if (!parsed) {
      send(res, 400, { error: 'Informe um modelo válido.' });
      return;
    }
    // Primeira barreira em memória (barata, por instância).
    if (
      rateLimited(`gemini-user:${claims.appUserId}`, AI_USER_LIMIT, AI_WINDOW_SECONDS * 1000) ||
      rateLimited(`gemini-ip:${clientIp(req)}`, AI_IP_LIMIT, AI_WINDOW_SECONDS * 1000)
    ) {
      send(res, 200, { available: false, candidates: [], reason: 'limite' });
      return;
    }
    // Limite que vale de verdade: persistente no banco, compartilhado.
    try {
      const userOk = await deps.rpc('consume_rate_limit', {
        p_key: `gemini-user:${claims.appUserId}`,
        p_limit: AI_USER_LIMIT,
        p_window_seconds: AI_WINDOW_SECONDS,
      });
      const ipOk = await deps.rpc('consume_rate_limit', {
        p_key: `gemini-ip:${sha256Hex(clientIp(req))}`,
        p_limit: AI_IP_LIMIT,
        p_window_seconds: AI_WINDOW_SECONDS,
      });
      if (userOk !== true || ipOk !== true) {
        send(res, 200, { available: false, candidates: [], reason: 'limite' });
        return;
      }
    } catch {
      send(res, 200, { available: false, candidates: [], reason: 'erro' });
      return;
    }
    let result: GeminiCallResult;
    try {
      result = await call(parsed.model, parsed.kinds);
    } catch {
      result = { ok: false, candidates: [], reason: 'erro' };
    }
    send(res, 200, {
      available: result.ok,
      candidates: result.candidates,
      ...(result.ok ? {} : { reason: result.reason || 'erro' }),
    });
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!resolveBackend(req, res)) return;
  return createSupabaseCompatibilityAiHandler(getSupabaseDeps())(req, res);
}
