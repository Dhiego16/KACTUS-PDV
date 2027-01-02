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
  // Só o IP que a nossa borda gravou: o Worker da Cloudflare apaga
  // qualquer header de IP vindo do cliente (x-vercel-forwarded-for da
  // era Vercel, x-real-ip, x-forwarded-for — todos forjáveis) e grava
  // x-pdv-client-ip a partir do cf-connecting-ip, assinado; a Edge
  // Function confere a assinatura antes de repassar (chamada direta à
  // Edge sem assinatura cai no cf-connecting-ip do par real).
  const v = req.headers['x-pdv-client-ip'];
  const ip = (Array.isArray(v) ? v[0] : v || '').split(',')[0].trim();
  if (/^[0-9a-fA-F:.]{3,45}$/.test(ip)) return ip;
  return req.socket?.remoteAddress || 'unknown';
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
