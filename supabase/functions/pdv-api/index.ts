// Wrapper de produção (Cloudflare -> Edge Function pdv-api).
// Mesmo desenho da versão anterior: process.env vem dos secrets da
// Edge Function (GEMINI_API_KEY entra aqui quando for cadastrada),
// com PDV_JWT_SECRET mapeado para o nome que o código espera.
import { Buffer } from 'node:buffer';
(globalThis as any).Buffer = Buffer;
// node-forge (rota fiscal) referencia window ao carregar no bundle
// da Edge; sem isso a rota inteira caía com 503 (02/01/2027).
if (typeof (globalThis as any).window === 'undefined') (globalThis as any).window = globalThis;
(globalThis as any).process = {
  env: { ...Deno.env.toObject(), SUPABASE_JWT_SECRET: Deno.env.get('PDV_JWT_SECRET') },
  // node-forge decide Node x navegador por process.versions.node;
  // sem isso ele procura window e a rota fiscal cai com 503.
  versions: { node: '20.0.0' },
};
const routes: Record<string, () => Promise<any>> = {
  'login': () => import('../../../api/login.ts'),
  'refresh': () => import('../../../api/refresh.ts'),
  'logout': () => import('../../../api/logout.ts'),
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
  // IP confiável: o Worker grava x-pdv-client-ip a partir do
  // cf-connecting-ip da borda e assina com segredo compartilhado.
  // Assinatura válida = veio do Worker. Sem assinatura válida
  // (chamada direta à Edge), vale o cf-connecting-ip que a
  // Cloudflare do Supabase pôs com o IP real de quem conectou.
  // Header de IP mandado pelo cliente nunca é aceito.
  const ipSecret = Deno.env.get('PDV_IP_SIGNING_SECRET') || '';
  const claimedIp = headers['x-pdv-client-ip'] || '';
  const claimedSig = headers['x-pdv-client-ip-sig'] || '';
  let ipOk = false;
  if (ipSecret && claimedIp && /^[0-9a-f]{64}$/.test(claimedSig)) {
    try {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(ipSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
      const sigBytes = new Uint8Array(claimedSig.match(/../g)!.map((h) => parseInt(h, 16)));
      ipOk = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(claimedIp));
    } catch { ipOk = false; }
  }
  if (!ipOk) {
    if (headers['cf-connecting-ip']) headers['x-pdv-client-ip'] = headers['cf-connecting-ip'];
    else delete headers['x-pdv-client-ip'];
  }
  delete headers['x-pdv-client-ip-sig'];
  delete headers['x-vercel-forwarded-for'];
  delete headers['x-real-ip'];
  delete headers['x-forwarded-for'];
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
