import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
const out=join(tmpdir(),'kactus-wa-official-test.mjs');
buildSync({entryPoints:['src/whatsappOfficial.ts','api/_lib/whatsappOfficial.ts','api/whatsapp-official.ts','api/whatsapp-webhook.ts'],bundle:true,format:'esm',platform:'node',outdir:tmpdir(),outExtension:{'.js':'.mjs'}});
const cfg=await import(join(tmpdir(),'src/whatsappOfficial.mjs')+'?v='+Date.now());
assert.equal(cfg.defaultWhatsappOfficialConfig().enabled,false);
assert.equal(cfg.normalizeWhatsappOfficialConfig({enabled:true,mode:'desligado'}).enabled,false,'desligado nunca envia');
assert.equal(cfg.WHATSAPP_OFFICIAL_ENABLED,false,'painel escondido por flag a pedido do Dono');
assert.equal(cfg.normalizeWhatsappOfficialConfig({enabled:true,mode:'oficial'}).enabled,false,'flag desligada trava envio oficial');
assert.equal(cfg.whatsappOfficialEstimate(211,2,0.035),14.77);
const lib=await import(join(tmpdir(),'api/_lib/whatsappOfficial.mjs')+'?v='+Date.now());
assert.equal(lib.buildWaPayload({phone:'62 99999-9999',message:'Oi\nOS pronta',within24h:false,templateName:'kactus_aviso_os',language:'pt_BR'}).type,'template');
assert.equal(lib.buildWaPayload({phone:'5562999999999',message:'Oi',within24h:true,templateName:'x',language:'pt_BR'}).type,'text');
assert.equal(lib.isStoreClosedWa(new Date('2027-01-01T15:00:00Z')),true,'feriado segura');
assert.equal(lib.isBusinessTime(new Date('2027-01-02T12:00:00Z')),true,'sábado 9h Brasília libera');
const env={WHATSAPP_OFFICIAL_ENCRYPTION_KEY:Buffer.alloc(32,4).toString('base64')};
const cipher=lib.encryptWa(env,lib.WA_TOKEN_AAD,'token-secreto-de-teste');
assert.ok(cipher&&!cipher.includes('token-secreto'));
assert.equal(lib.decryptWa(env,lib.WA_TOKEN_AAD,cipher),'token-secreto-de-teste');
assert.equal(lib.decryptWa(env,lib.WA_APP_SECRET_AAD,cipher),'');
const raw=JSON.stringify({entry:[]}); const sig='sha256='+createHmac('sha256','app-secret').update(raw).digest('hex');
assert.equal(lib.verifyMetaSignature(raw,sig,'app-secret'),true);
assert.equal(lib.verifyMetaSignature(raw,sig,'outro'),false);
// Handler desligado: sendPending não chama Meta.
const api=await import(join(tmpdir(),'api/whatsapp-official.mjs')+'?v='+Date.now());
const { signStaffJwt }=await import(join(tmpdir(),'api/_lib/supabase.mjs')+'?v='+Date.now()).catch(()=>({}));
assert.ok(api.createWhatsappOfficialHandler);
const notif=readFileSync('src/components/Notifications.tsx','utf8');
assert.match(notif,/WhatsappOfficial/);
assert.match(notif,/WHATSAPP_OFFICIAL_ENABLED && \(/,'painel só aparece com a flag ligada');
const comp=readFileSync('src/components/WhatsappOfficial.tsx','utf8');
assert.match(comp,/Está \{cfg\.mode/); assert.match(comp,/coexistência/); assert.match(comp,/Custo estimado/);
const app=readFileSync('src/App.tsx','utf8');
assert.match(app,/cfg\.mode !== 'oficial'/); assert.match(app,/officialError/);
assert.match(app,/!WHATSAPP_OFFICIAL_ENABLED \|\| !user/,'envio oficial travado com a flag desligada');
const mig=readFileSync('supabase/migrations/20261231000017_whatsapp_oficial.sql','utf8');
assert.match(mig,/whatsapp_official_secrets/); assert.match(mig,/revoke all/);
console.log('whatsappOfficial: ok');
// Auditoria 02/01/2027 (código dormente, oficial continua desligado):
// telefone ruim não trava a fila, aceite sem gravação não duplica e
// webhook com falha de gravação responde erro para a Meta reenviar.
{
  // Relógio fixo em horário comercial (sábado 12h Brasília) para a
  // trava de feriado/horário não segurar o envio do teste.
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : ['2027-01-02T15:00:00Z'])); }
    static now() { return RealDate.parse('2027-01-02T15:00:00Z'); }
  };
  const waEnv = { WHATSAPP_OFFICIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') };
  const secretRow = {
    token_ciphertext: lib.encryptWa(waEnv, lib.WA_TOKEN_AAD, 'token-meta-teste'),
    app_secret_ciphertext: lib.encryptWa(waEnv, lib.WA_APP_SECRET_AAD, 'app-secret'),
    webhook_verify_ciphertext: lib.encryptWa(waEnv, lib.WA_VERIFY_AAD, 'verify-teste'),
  };
  const cfgRow = [{ whatsapp_official_config: { enabled: true, mode: 'oficial', wabaId: '1', phoneNumberId: '2', templateOs: 'kactus_aviso_os', templateUnitv: 'kactus_aviso_unitv', fallbackLocal: false } }];
  const supa = await import(join(tmpdir(), 'api/_lib/supabase.mjs') + '?v=' + Date.now()).catch(() => null);
  // signStaffJwt vem do bundle da api via _lib/supabase se disponível;
  // sem ele, monta o JWT HS256 na mão com o mesmo segredo do fake.
  const { createHmac: hmac } = await import('node:crypto');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const nowS = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT' });
  const bodyJwt = b64({ aud: 'authenticated', role: 'authenticated', sub: 'uuid-dono', exp: nowS + 3600, iat: nowS, app_user_id: 'u-admin', app_role: 'admin', pdv_token_version: 1 });
  const sigJwt = createHmac('sha256', 'segredo-teste').update(`${head}.${bodyJwt}`).digest('base64url');
  const token = `${head}.${bodyJwt}.${sigJwt}`;
  const caller = { user: { id: 'u-admin', role: 'admin', active: true }, credential: { hash: 'h', salt: 's', tokenVersion: 1, mustChangePin: false } };
  function makeDeps(rows, patches, failEnviado = false) {
    return {
      jwtSecret: 'segredo-teste',
      async rpc(name) { if (name === 'auth_lookup_user_by_id') return caller; throw new Error('rpc ' + name); },
      async rest(path, opts = {}) {
        if (path.startsWith('settings?')) return cfgRow;
        if (path.startsWith('whatsapp_official_secrets?')) return [secretRow];
        if (path.startsWith('whatsapp_official_conversations?')) return [];
        if (path.startsWith('notifications?status=eq.pendente')) return rows;
        if (path.startsWith('notifications?id=eq.')) {
          patches.push({ path, body: opts.body });
          if (failEnviado && opts.body?.status === 'enviado') throw new Error('banco fora');
          if (opts.body?.claim_by === 'whatsapp-oficial' && !opts.body?.official_status) return [{ id: 'x' }];
          return [];
        }
        return [];
      },
    };
  }
  const fakeRes = () => ({ code: null, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; } });
  const reqSend = { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { action: 'sendPending' } };
  // Telefone ruim na frente não bloqueia o bom de trás.
  {
    const patches = []; let metaCalls = 0;
    const rows = [
      { id: 'n-ruim', phone: '123', message: 'oi', kind: 'os' },
      { id: 'n-bom', phone: '62999998888', message: 'OS pronta', kind: 'os' },
    ];
    const fetchFn = async () => { metaCalls++; return { ok: true, json: async () => ({ messages: [{ id: 'wamid.1' }] }) }; };
    const res = fakeRes();
    await api.createWhatsappOfficialHandler(makeDeps(rows, patches), waEnv, fetchFn)(reqSend, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.sent, 1, 'mensagem boa atrás da ruim foi enviada: '+JSON.stringify(res.body));
    assert.equal(metaCalls, 1, 'Meta só chamada para o telefone bom');
    assert.ok(patches.some((p) => p.path.includes('n-ruim') && p.body.official_status === 'falhou'), 'telefone ruim marcado');
    assert.ok(patches.some((p) => p.path.includes('n-bom') && p.body.status === 'enviado'), 'boa gravada como enviada');
  }
  // Meta aceitou mas gravar falhou: não marca falhou nem libera p/ reenvio.
  {
    const patches = [];
    const rows = [{ id: 'n-incerto', phone: '62999998888', message: 'OS pronta', kind: 'os' }];
    const fetchFn = async () => ({ ok: true, json: async () => ({ messages: [{ id: 'wamid.2' }] }) });
    const res = fakeRes();
    await api.createWhatsappOfficialHandler(makeDeps(rows, patches, true), waEnv, fetchFn)(reqSend, res);
    assert.equal(res.body.sent, 0);
    assert.ok(!patches.some((p) => p.body.official_status === 'falhou'), 'aceite sem gravação não vira falhou');
    assert.ok(patches.some((p) => p.body.claim_by === 'whatsapp-oficial-enviando'), 'marca de envio incerto mantida');
    // Rodada seguinte com a marca: não chama a Meta de novo.
    let metaCalls = 0;
    const rows2 = [{ id: 'n-incerto', phone: '62999998888', message: 'OS pronta', kind: 'os', claim_by: 'whatsapp-oficial-enviando' }];
    const res2 = fakeRes();
    await api.createWhatsappOfficialHandler(makeDeps(rows2, []), waEnv, async () => { metaCalls++; return { ok: true, json: async () => ({ messages: [{ id: 'wamid.3' }] }) }; })(reqSend, res2);
    assert.equal(metaCalls, 0, 'envio incerto não é reenviado');
  }
  // Webhook: falha ao gravar resposta do cliente -> 500 p/ Meta reenviar.
  {
    const webhook = await import(join(tmpdir(), 'api/whatsapp-webhook.mjs') + '?v=' + Date.now());
    const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: 'wamid.in1', from: '5562999998888', timestamp: '1798860000', type: 'text', text: { body: 'oi' } }] } }] }] });
    const sig = 'sha256=' + createHmac('sha256', 'app-secret').update(payload).digest('hex');
    const depsFalha = { async rest(path) { if (path.startsWith('whatsapp_official_secrets?')) return [secretRow]; throw new Error('banco fora'); } };
    const res = fakeRes();
    await webhook.createWhatsappWebhookHandler(depsFalha, waEnv)({ method: 'POST', headers: { 'x-hub-signature-256': sig }, rawBody: payload }, res);
    assert.equal(res.code, 500, 'webhook não responde 200 perdendo a resposta');
    const depsOk = { async rest(path) { if (path.startsWith('whatsapp_official_secrets?')) return [secretRow]; return []; } };
    const res2 = fakeRes();
    await webhook.createWhatsappWebhookHandler(depsOk, waEnv)({ method: 'POST', headers: { 'x-hub-signature-256': sig }, rawBody: payload }, res2);
    assert.equal(res2.code, 200);
  }
  globalThis.Date = RealDate;
  console.log('whatsappOfficial auditoria-claude: ok');
}
