// POST /api/compatibility-ai — pesquisa de compatibilidade com Gemini
// (plano gratuito), pedido do Dhiego em 27/12/2026.
//
// Autenticação: Authorization: Bearer <idToken> de usuário logado do
// PDV (qualquer papel da equipe). A chave do Gemini vive só na variável
// GEMINI_API_KEY do Vercel e nunca sai do servidor.
//
// Entrada: { model, kind? } — só o nome do modelo e o tipo
// ("capa" | "pelicula" | "ambos"). Nenhum dado de cliente.
// Saída: { available, candidates, reason? }. Sem chave, cota esgotada
// ou erro: available:false e a tela cai para a pesquisa pública atual.
//
// É a 5ª função serverless do PDV (login, change-pin, reset-data,
// status, esta) — folga no teto do plano gratuito do Vercel.
import { getAdmin, type AdminDeps } from './_lib/admin.js';
import {
  bearerToken,
  clientIp,
  readJsonBody,
  send,
  type ApiRequest,
  type ApiResponse,
} from './_lib/http.js';
import { rateLimited } from './_lib/rateLimit.js';
import { callGemini, parseAiRequest, type GeminiCallResult } from './_lib/geminiCompat.js';

const STAFF_ROLES = ['admin', 'caixa', 'tecnico'];

export function createCompatibilityAiHandler(
  admin: AdminDeps | null,
  call: typeof callGemini = callGemini,
) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!admin) {
      send(res, 200, { available: false, candidates: [], reason: 'erro' });
      return;
    }
    const token = bearerToken(req);
    if (!token) {
      send(res, 401, { error: 'Faça login para pesquisar.' });
      return;
    }
    let uid = '';
    let role = '';
    try {
      const decoded = await admin.auth.verifyIdToken(token);
      uid = decoded.uid;
      role = decoded.role || '';
    } catch {
      send(res, 401, { error: 'Sessão inválida. Entre de novo.' });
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
    // Limite por usuário e por aparelho/IP para não queimar a cota
    // gratuita: 30 pesquisas por hora por usuário, 60 por IP.
    if (
      rateLimited(`gemini-user:${uid}`, 30, 60 * 60 * 1000) ||
      rateLimited(`gemini-ip:${clientIp(req)}`, 60, 60 * 60 * 1000)
    ) {
      send(res, 200, { available: false, candidates: [], reason: 'limite' });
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

export default createCompatibilityAiHandler(getAdmin());
