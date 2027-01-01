// Pesquisa de compatibilidade com Gemini (plano gratuito), pedido do
// Dhiego em 27/12/2026. A chave vive SÓ na variável de ambiente
// GEMINI_API_KEY do servidor (Vercel hoje; na cópia Cloudflare,
// secret GEMINI_API_KEY da Edge Function do Supabase); nunca vai
// para o navegador nem para o repo. Sem chave, cota esgotada ou erro, o endpoint responde
// available:false e a tela cai para a pesquisa pública atual.
//
// Entrada: só o nome do modelo do celular e o tipo. Nenhum dado de
// cliente sai da loja. Saída: candidatos estruturados e validados aqui;
// resposta fora do formato é descartada. Nada é compatibilidade
// confirmada — a atendente testa e salva como cadastro manual.

export type CompatKind = 'capa' | 'pelicula';
export type AiConfidence = 'alta' | 'media' | 'baixa';

export interface AiCandidate {
  model: string;
  kind: CompatKind;
  confidence: AiConfidence;
  note: string;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

function normalize(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Valida a entrada: modelo curto e tipo conhecido. */
export function parseAiRequest(body: Record<string, unknown>): {
  model: string;
  kinds: CompatKind[];
} | null {
  const model = typeof body.model === 'string' ? body.model.trim().replace(/\s+/g, ' ') : '';
  if (model.length < 2 || model.length > 80) return null;
  if (/[<>{}[\]\\]/.test(model)) return null;
  const kind = typeof body.kind === 'string' ? body.kind : 'ambos';
  if (kind === 'capa') return { model, kinds: ['capa'] };
  if (kind === 'pelicula') return { model, kinds: ['pelicula'] };
  if (kind === 'ambos') return { model, kinds: ['capa', 'pelicula'] };
  return null;
}

export function buildGeminiPrompt(model: string, kinds: CompatKind[]): string {
  const tipos = kinds.map((k) => (k === 'capa' ? 'capinha' : 'película')).join(' e ');
  return [
    `Você ajuda uma loja brasileira de acessórios de celular. Para o aparelho "${model}", liste modelos equivalentes cuja ${tipos} serve nele.`,
    'Capinha exige mesmo corpo, botões e recorte de câmera. Película depende do tamanho da tela e do furo de câmera/sensor. São listas diferentes.',
    'Só inclua equivalência que você conhece de tabelas de compatibilidade de capas/películas ou de aparelhos renomeados (mesmo hardware, outro nome). Na dúvida, confiança "baixa" e explique a ressalva; se não souber, devolva lista vazia. Nunca invente modelo.',
    'Para cada candidato: model (nome comercial completo), kind ("capa" ou "pelicula"), confidence ("alta", "media" ou "baixa") e note (ressalva prática curta em português, ex.: furo de câmera maior, botão deslocado; pode ser vazia se serve igual).',
    'Máximo de 6 candidatos por tipo. Não inclua o próprio modelo buscado.',
  ].join('\n');
}

export const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    candidates: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          model: { type: 'STRING' },
          kind: { type: 'STRING', enum: ['capa', 'pelicula'] },
          confidence: { type: 'STRING', enum: ['alta', 'media', 'baixa'] },
          note: { type: 'STRING' },
        },
        required: ['model', 'kind', 'confidence', 'note'],
      },
    },
  },
  required: ['candidates'],
} as const;

/** Valida a resposta do Gemini. Qualquer item fora do formato é
 * descartado; estrutura geral inválida devolve null. */
export function parseGeminiCandidates(
  raw: unknown,
  searchedModel: string,
  kinds: CompatKind[],
): AiCandidate[] | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const list = (data as { candidates?: unknown }).candidates;
  if (!Array.isArray(list)) return null;
  const searched = normalize(searchedModel);
  const seen = new Set<string>();
  const out: AiCandidate[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const model = typeof c.model === 'string' ? c.model.trim().replace(/\s+/g, ' ') : '';
    const kind = c.kind === 'capa' || c.kind === 'pelicula' ? c.kind : null;
    const confidence =
      c.confidence === 'alta' || c.confidence === 'media' || c.confidence === 'baixa'
        ? c.confidence
        : null;
    const note = typeof c.note === 'string' ? c.note.trim().slice(0, 240) : '';
    if (!model || model.length > 80 || !kind || !confidence) continue;
    if (!kinds.includes(kind)) continue;
    const key = `${kind}:${normalize(model)}`;
    if (normalize(model) === searched || seen.has(key)) continue;
    seen.add(key);
    out.push({ model, kind, confidence, note });
    if (out.length >= 12) break;
  }
  return out;
}

/** Extrai o texto JSON da resposta generateContent do Gemini. */
export function extractGeminiText(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates) || !candidates.length) return null;
  const content = (candidates[0] as { content?: unknown })?.content;
  if (!content || typeof content !== 'object') return null;
  const parts = (content as { parts?: unknown }).parts;
  if (!Array.isArray(parts)) return null;
  const text = parts
    .map((p) => (p && typeof p === 'object' ? (p as { text?: unknown }).text : ''))
    .filter((t): t is string => typeof t === 'string')
    .join('');
  return text || null;
}

export interface GeminiCallResult {
  ok: boolean;
  candidates: AiCandidate[];
  /** Motivo genérico quando não deu: sem-chave, cota, erro, formato. */
  reason?: string;
}

/** Chama o Gemini com timeout curto. Nunca lança e nunca expõe a chave:
 * erro vira reason genérico para a tela cair no plano B. */
export async function callGemini(
  model: string,
  kinds: CompatKind[],
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<GeminiCallResult> {
  const apiKey = (env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return { ok: false, candidates: [], reason: 'sem-chave' };
  const geminiModel = (env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;
  if (!/^[a-z0-9.-]+$/i.test(geminiModel)) {
    return { ok: false, candidates: [], reason: 'erro' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: buildGeminiPrompt(model, kinds) }] }],
          generationConfig: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            responseSchema: GEMINI_RESPONSE_SCHEMA,
          },
        }),
      },
    );
    if (res.status === 429) return { ok: false, candidates: [], reason: 'cota' };
    if (!res.ok) return { ok: false, candidates: [], reason: 'erro' };
    const payload: unknown = await res.json().catch(() => null);
    const text = extractGeminiText(payload);
    const candidates = text ? parseGeminiCandidates(text, model, kinds) : null;
    if (!candidates) return { ok: false, candidates: [], reason: 'formato' };
    return { ok: true, candidates };
  } catch {
    return { ok: false, candidates: [], reason: 'erro' };
  } finally {
    clearTimeout(timer);
  }
}
