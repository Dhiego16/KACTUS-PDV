// Wrapper de produção (Cloudflare -> Edge Function pdv-api).
// Mesmo desenho da versão anterior: process.env vem dos secrets da
// Edge Function (GEMINI_API_KEY entra aqui quando for cadastrada),
// com PDV_JWT_SECRET mapeado para o nome que o código espera.
import { Buffer } from 'node:buffer';
(globalThis as any).Buffer = Buffer;
(globalThis as any).process = { env: { ...Deno.env.toObject(), SUPABASE_JWT_SECRET: Deno.env.get('PDV_JWT_SECRET') } };
const routes: Record<string, () => Promise<any>> = {
  'login': () => import('../../../api/login.ts'),
  'refresh': () => import('../../../api/refresh.ts'),
  'logout': () => import('../../../api/logout.ts'),
  'status': () => import('../../../api/status.ts'),
  'change-pin': () => import('../../../api/change-pin.ts'),
  'reset-data': () => import('../../../api/reset-data.ts'),
  'passkey': () => import('../../../api/passkey.ts'),
  'compatibility-ai': () => import('../../../api/compatibility-ai.ts'),
  'nfse': () => import('../../../api/nfse.ts'),
  'whatsapp-official': () => import('../../../api/whatsapp-official.ts'),
  'whatsapp-webhook': () => import('../../../api/whatsapp-webhook.ts'),
};
Deno.serve(async (request: Request) => {
  const url = new URL(request.url);
  const name = url.pathname.split('/').filter(Boolean).pop() || '';
  const load = routes[name];
  if (!load) return Response.json({ error: 'Rota não encontrada.' }, { status: 404 });
  const raw = request.method === 'GET' || request.method === 'HEAD' ? '' : await request.text();
  let body: unknown = {};
  if (raw) { try { body = JSON.parse(raw); } catch { body = raw; } }
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  if (headers['cf-connecting-ip']) headers['x-real-ip'] = headers['cf-connecting-ip'];
  let status = 200;
  let payload: unknown = {};
  const outHeaders = new Headers({ 'Content-Type': 'application/json' });
  const res = {
    status(code: number) { status = code; return res; },
    json(b: unknown) { payload = b; },
    send(b: unknown) { payload = b; },
    setHeader(n: string, v: string | string[]) {
      if (Array.isArray(v)) v.forEach((x) => outHeaders.append(n, x));
      else outHeaders.append(n, v);
    },
  };
  try {
    const mod = await load();
    await mod.default({ method: request.method, headers, body, rawBody: raw, url: request.url }, res);
  } catch (e) {
    console.error('pdv-api', name, String(e).slice(0, 300));
    return Response.json({ error: 'Serviço indisponível.' }, { status: 503 });
  }
  return new Response(typeof payload === 'string' ? payload : JSON.stringify(payload), { status, headers: outHeaders });
});
