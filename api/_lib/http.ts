// Utilitários HTTP mínimos dos endpoints (sem depender dos tipos do Vercel,
// para os handlers serem testáveis com req/res falsos em Node).
export interface ApiRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  socket?: { remoteAddress?: string };
}

export interface ApiResponse {
  status(code: number): ApiResponse;
  json(body: unknown): void;
  /** Opcional: cookie de renovação do login Supabase (Set-Cookie). */
  setHeader?(name: string, value: string | string[]): void;
}

export function send(res: ApiResponse, code: number, body: unknown): void {
  res.status(code).json(body);
}

/** O Vercel já parseia o JSON do corpo; aceita também string crua. */
export function readJsonBody(req: ApiRequest): Record<string, unknown> {
  const b = req.body;
  if (typeof b === 'string') {
    try {
      const parsed: unknown = JSON.parse(b);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  if (b && typeof b === 'object') return b as Record<string, unknown>;
  return {};
}

export function clientIp(req: ApiRequest): string {
  // Header da plataforma primeiro; XFF cru: último salto (o primeiro é
  // forjável pelo cliente e furava limite por IP).
  const vercel = req.headers['x-vercel-forwarded-for'];
  const real = req.headers['x-real-ip'];
  const pick = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v || '').split(',')[0].trim();
  if (pick(vercel)) return pick(vercel);
  if (pick(real)) return pick(real);
  const fwd = req.headers['x-forwarded-for'];
  const list = (Array.isArray(fwd) ? fwd.join(',') : fwd || '').split(',').map((x) => x.trim()).filter(Boolean);
  return list[list.length - 1] || req.socket?.remoteAddress || 'unknown';
}

/** Encoder de valor em filtro PostgREST (encodeURIComponent deixa ()'*!). */
export function q(v: string): string {
  return encodeURIComponent(v).replace(/[!\'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** Extrai o token de `Authorization: Bearer <token>` (ou null). */
export function bearerToken(req: ApiRequest): string | null {
  const h = req.headers.authorization;
  const value = Array.isArray(h) ? h[0] : h || '';
  const m = /^Bearer\s+(.+)$/i.exec(value.trim());
  return m ? m[1] : null;
}
