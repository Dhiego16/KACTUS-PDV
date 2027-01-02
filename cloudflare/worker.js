const SECURITY_HEADERS = {
  'Content-Security-Policy': "script-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(self)',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};
function withHeaders(response, url) {
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  if (url.pathname.startsWith('/assets/')) headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5);
      const target = 'https://lsfilgvjrmtbtwychexy.supabase.co/functions/v1/pdv-api/' + name + url.search;
      const headers = new Headers(request.headers);
      headers.set('x-forwarded-host', url.host);
      headers.set('x-pdv-origin-host', url.host);
      // IP do cliente só da borda: apaga header de IP forjável que o
      // cliente tenha mandado e grava o cf-connecting-ip (que a
      // Cloudflare põe e o cliente não consegue forjar), assinado
      // para a Edge Function conferir que veio daqui.
      for (const h of ['x-vercel-forwarded-for', 'x-real-ip', 'x-forwarded-for', 'x-pdv-client-ip', 'x-pdv-client-ip-sig']) headers.delete(h);
      const clientIp = request.headers.get('cf-connecting-ip') || '';
      if (clientIp) {
        headers.set('x-pdv-client-ip', clientIp);
        if (env.PDV_IP_SIGNING_SECRET) {
          const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.PDV_IP_SIGNING_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
          const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(clientIp));
          headers.set('x-pdv-client-ip-sig', [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join(''));
        }
      }
      const response = await fetch(target, {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
        redirect: 'manual',
      });
      return withHeaders(response, url);
    }
    return withHeaders(await env.ASSETS.fetch(request), url);
  },
};
