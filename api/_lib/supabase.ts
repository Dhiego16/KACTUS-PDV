// Cliente do servidor para o Supabase (ramo PDV_BACKEND=supabase).
//
// Sem SDK: fala PostgREST/RPC via fetch com a service_role key, que
// NUNCA sai do servidor (sem prefixo VITE_, nunca no bundle). O JWT de
// acesso da equipe é HS256 assinado aqui com o JWT secret legado do
// projeto (provado aceito por PostgREST e Realtime em 30/12/2026):
// claims sub=users.auth_uuid, aud/role='authenticated' (exigência do
// PostgREST — o papel da loja NUNCA vai na claim role), app_user_id,
// app_role e pdv_token_version (revogação imediata ao trocar o PIN).
//
// Variáveis (só servidor, Vercel):
//   SUPABASE_URL              https://<ref>.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY chave legada service_role (bypassa RLS)
//   SUPABASE_JWT_SECRET       segredo HS256 do projeto
// Sem qualquer uma, getSupabaseDeps() devolve null e os endpoints
// respondem 503 honesto — nunca "senha incorreta", nunca fallback.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ApiRequest, ApiResponse } from './http.js';

export interface SupabaseDeps {
  /** Chama uma RPC do PostgREST. Sem `token`, usa a service_role;
   * com `token` (JWT da equipe), a RPC roda como aquele usuário
   * (RLS/is_admin conferem a claim) — usado no reset-data. */
  rpc(name: string, args: Record<string, unknown>, token?: string): Promise<unknown>;
  /** PostgREST direto com service_role (só servidor; usado pela NFS-e,
   * cuja tabela não é exposta à equipe). Path começa depois de /rest/v1/. */
  rest(path: string, init?: { method?: string; body?: unknown; prefer?: string }): Promise<unknown>;
  jwtSecret: string;
}

/** Erro de infraestrutura do banco: vira 503, nunca erro de credencial. */
export class SupabaseUnavailableError extends Error {
  constructor(message = 'supabase unavailable') {
    super(message);
    this.name = 'SupabaseUnavailableError';
  }
}

export function getSupabaseDeps(
  env: Record<string, string | undefined> = process.env,
): SupabaseDeps | null {
  const url = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/+$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || '';
  const jwtSecret = env.SUPABASE_JWT_SECRET || '';
  if (!url || !serviceKey || !jwtSecret) return null;
  return {
    jwtSecret,
    async rpc(name, args, token) {
      let resp: Response;
      try {
        resp = await fetch(`${url}/rest/v1/rpc/${name}`, {
          method: 'POST',
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${token || serviceKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(args),
        });
      } catch {
        throw new SupabaseUnavailableError('network');
      }
      const text = await resp.text().catch(() => '');
      if (!resp.ok) {
        // Corpo do erro fica no servidor (pode citar tabela/função);
        // para a tela vai só o 503 genérico de dbError.
        throw new SupabaseUnavailableError(`rpc ${name} http ${resp.status}`);
      }
      if (!text) return null;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new SupabaseUnavailableError(`rpc ${name} invalid json`);
      }
    },
    async rest(path, init = {}) {
      let resp: Response;
      try {
        resp = await fetch(`${url}/rest/v1/${path}`, {
          method: init.method || 'GET',
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            'Content-Type': 'application/json',
            ...(init.prefer ? { Prefer: init.prefer } : {}),
          },
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
        });
      } catch {
        throw new SupabaseUnavailableError('network');
      }
      const text = await resp.text().catch(() => '');
      if (!resp.ok) throw new SupabaseUnavailableError(`rest http ${resp.status}`);
      if (!text) return null;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new SupabaseUnavailableError('rest invalid json');
      }
    },
  };
}

export const SUPABASE_MISSING_ERROR =
  'Serviço indisponível: o servidor não tem a configuração do banco de dados (variáveis SUPABASE_*).';

export interface StaffClaims {
  sub: string;
  appUserId: string;
  appRole: string;
  tokenVersion: number;
  exp: number;
}

function b64url(data: Buffer | string): string {
  return Buffer.from(data).toString('base64url');
}

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1h; renovação via cookie

export function signStaffJwt(
  deps: SupabaseDeps,
  user: { id: string; authUuid: string; role: string },
  tokenVersion: number,
  nowMs: number = Date.now(),
): { token: string; expiresAt: string } {
  const now = Math.floor(nowMs / 1000);
  const exp = now + ACCESS_TOKEN_TTL_SECONDS;
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(
    JSON.stringify({
      aud: 'authenticated',
      role: 'authenticated',
      sub: user.authUuid,
      app_user_id: user.id,
      app_role: user.role,
      pdv_token_version: tokenVersion,
      iat: now,
      exp,
      iss: 'supabase',
    }),
  );
  const sig = createHmac('sha256', deps.jwtSecret)
    .update(`${head}.${body}`)
    .digest('base64url');
  return { token: `${head}.${body}.${sig}`, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Confere assinatura HS256 + expiração. Null = token inválido/expirado. */
export function verifyStaffJwt(
  deps: SupabaseDeps,
  token: string,
  nowMs: number = Date.now(),
): StaffClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [head, body, sig] = parts;
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
  if (header.alg !== 'HS256') return null;
  const expected = createHmac('sha256', deps.jwtSecret)
    .update(`${head}.${body}`)
    .digest();
  const actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }
  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  if (!exp || exp * 1000 <= nowMs) return null;
  if (payload.role !== 'authenticated' || payload.aud !== 'authenticated') return null;
  const appUserId = typeof payload.app_user_id === 'string' ? payload.app_user_id : '';
  const appRole = typeof payload.app_role === 'string' ? payload.app_role : '';
  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const tokenVersion =
    typeof payload.pdv_token_version === 'number' ? payload.pdv_token_version : -1;
  if (!appUserId || !appRole || !sub || tokenVersion < 1) return null;
  return { sub, appUserId, appRole, tokenVersion, exp };
}

// ---- Token pendente PIN+Face ID (5 min) ----
// PIN certo em aparelho novo não abre o Dono; este token curto só
// prova que o PIN foi conferido, para gerar/coletar a aprovação por
// QR do iPhone. Não é sessão: verifyStaffJwt o recusa (sem aud/role).
export function signPasskeyPending(
  deps: SupabaseDeps, userId: string, tokenVersion: number, nowMs: number = Date.now(),
): string {
  const now = Math.floor(nowMs / 1000);
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    purpose: 'passkey-pending', app_user_id: userId,
    pdv_token_version: tokenVersion, iat: now, exp: now + 5 * 60,
  }));
  const sig = createHmac('sha256', deps.jwtSecret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
export function verifyPasskeyPending(
  deps: SupabaseDeps, token: string, nowMs: number = Date.now(),
): { appUserId: string; tokenVersion: number } | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
  const expected = createHmac('sha256', deps.jwtSecret).update(`${parts[0]}.${parts[1]}`).digest();
  const actual = Buffer.from(parts[2], 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  if (!exp || exp * 1000 <= nowMs) return null;
  if (payload.purpose !== 'passkey-pending') return null;
  const appUserId = typeof payload.app_user_id === 'string' ? payload.app_user_id : '';
  const tokenVersion = typeof payload.pdv_token_version === 'number' ? payload.pdv_token_version : -1;
  if (!appUserId || tokenVersion < 1) return null;
  return { appUserId, tokenVersion };
}

// ---- Refresh token opaco em cookie HttpOnly (rotação no banco) ----
export const REFRESH_COOKIE = 'pdv_refresh';
export const REFRESH_TTL_DAYS = 30;

export function newRefreshToken(): { token: string; hash: string; familyId: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256Hex(token), familyId: randomUUID() };
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function refreshExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

// Vários Set-Cookie na mesma resposta (sessão + aparelho confiável):
// acumula por resposta, senão o segundo apaga o primeiro.
const cookiesByRes = new WeakMap<object, string[]>();
function appendCookie(res: ApiResponse, cookie: string): void {
  const list = cookiesByRes.get(res) ?? [];
  list.push(cookie);
  cookiesByRes.set(res, list);
  res.setHeader?.('Set-Cookie', list.length === 1 ? list[0] : [...list]);
}
function cookieValue(name: string, token: string, maxAge: number): string {
  return `${name}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=${maxAge}`;
}
function readCookie(req: ApiRequest, wanted: string): string | null {
  const raw = req.headers.cookie;
  const value = Array.isArray(raw) ? raw.join('; ') : raw || '';
  for (const part of value.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === wanted && rest.length) {
      const token = rest.join('=').trim();
      return token || null;
    }
  }
  return null;
}

export function setRefreshCookie(res: ApiResponse, token: string): void {
  appendCookie(res, cookieValue(REFRESH_COOKIE, token, REFRESH_TTL_DAYS * 24 * 60 * 60));
}

export function clearRefreshCookie(res: ApiResponse): void {
  appendCookie(res, cookieValue(REFRESH_COOKIE, '', 0));
}

export function readRefreshCookie(req: ApiRequest): string | null {
  return readCookie(req, REFRESH_COOKIE);
}

// Aparelho confiável do Dono (Face ID confirmado uma vez): cookie
// próprio de 30 dias, separado da sessão — sair ou trocar de usuário
// neste PC não apaga a lembrança. Só o sha256 fica no banco.
export const TRUSTED_COOKIE = 'pdv_trusted';
export const TRUSTED_TTL_DAYS = 30;

export function newTrustedToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: sha256Hex(token) };
}

export function trustedExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + TRUSTED_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
}

export function setTrustedCookie(res: ApiResponse, token: string): void {
  appendCookie(res, cookieValue(TRUSTED_COOKIE, token, TRUSTED_TTL_DAYS * 24 * 60 * 60));
}

export function readTrustedCookie(req: ApiRequest): string | null {
  return readCookie(req, TRUSTED_COOKIE);
}
export function clearTrustedCookie(res: ApiResponse): void {
  appendCookie(res, cookieValue(TRUSTED_COOKIE, '', 0));
}

/** Usuário + credencial como as RPCs auth_lookup_* devolvem. */
export interface AuthLookup {
  user: { id: string; authUuid: string; name: string; role: string; active?: boolean };
  credential: {
    salt: string | null;
    hash: string | null;
    params: Record<string, unknown>;
    failedAttempts: number;
    lockedUntil: string | null;
    tokenVersion: number;
    mustChangePin?: boolean;
  } | null;
}

export function asAuthLookup(value: unknown): AuthLookup | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const user = v.user as Record<string, unknown> | undefined;
  if (!user || typeof user.id !== 'string') return null;
  return value as AuthLookup;
}
