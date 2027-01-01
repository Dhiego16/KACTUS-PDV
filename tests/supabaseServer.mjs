// Testes do ramo Supabase dos endpoints (PDV_BACKEND=supabase) com
// deps falsas em memória — sem rede nem credencial real.
// Roda com: node tests/supabaseServer.mjs
// (entrar na cadeia do npm test é com o front-end, dono do package.json)
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const bundleDir = join(process.cwd(), 'node_modules', '.cache', 'kactus-tests');
mkdirSync(bundleDir, { recursive: true });
function bundle(entry, outName) {
  const out = join(bundleDir, outName);
  buildSync({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
  });
  return out;
}
const loginMod = await import(bundle('api/login.ts', 'sb-login.mjs') + '?v=' + Date.now());
const sessionMod = await import(bundle('api/refresh.ts', 'sb-refresh.mjs') + '?v=' + Date.now());
const changePinMod = await import(bundle('api/change-pin.ts', 'sb-changepin.mjs') + '?v=' + Date.now());
const resetMod = await import(bundle('api/reset-data.ts', 'sb-reset.mjs') + '?v=' + Date.now());
const statusMod = await import(bundle('api/status.ts', 'sb-status.mjs') + '?v=' + Date.now());
const cryptoMod = await import(bundle('api/_lib/crypto.ts', 'sb-crypto.mjs') + '?v=' + Date.now());
const supabaseMod = await import(bundle('api/_lib/supabase.ts', 'sb-lib.mjs') + '?v=' + Date.now());
const backendMod = await import(bundle('api/_lib/backend.ts', 'sb-backend.mjs') + '?v=' + Date.now());

// ---------- Fake das RPCs auth_* / reset / status ----------
function makeDeps({ failRpc = false } = {}) {
  const users = new Map([
    ['u-admin', { id: 'u-admin', authUuid: '00000000-0000-4000-8000-000000000001', name: 'Dono', role: 'admin', active: true }],
    ['u-caixa', { id: 'u-caixa', authUuid: '00000000-0000-4000-8000-000000000002', name: 'Caixa', role: 'caixa', active: true }],
  ]);
  const creds = new Map([
    ['u-admin', { ...cryptoMod.hashPin('9999'), params: {}, failedAttempts: 0, lockedUntil: null, tokenVersion: 3 }],
    ['u-caixa', { ...cryptoMod.hashPin('1234'), params: {}, failedAttempts: 0, lockedUntil: null, tokenVersion: 1 }],
  ]);
  const refresh = new Map(); // hash -> {userId, familyId, used, revoked}
  const lookup = (u) =>
    u
      ? {
          user: { ...u },
          credential: creds.has(u.id)
            ? {
                salt: creds.get(u.id).salt,
                hash: creds.get(u.id).hash,
                params: {},
                failedAttempts: creds.get(u.id).failedAttempts,
                lockedUntil: creds.get(u.id).lockedUntil,
                tokenVersion: creds.get(u.id).tokenVersion,
              }
            : null,
        }
      : null;
  const deps = {
    jwtSecret: 'segredo-de-teste',
    async rest() { return []; }, // sem Face ID cadastrado neste fake
    async rpc(name, args) {
      if (failRpc) throw new supabaseMod.SupabaseUnavailableError('fake down');
      switch (name) {
        case 'auth_lookup_user': {
          const u = [...users.values()].find(
            (x) => x.name.toLowerCase() === String(args.p_username).toLowerCase() && x.active,
          );
          return lookup(u);
        }
        case 'auth_lookup_user_by_id':
          return lookup(users.get(args.p_user_id));
        case 'consume_rate_limit': return true;
        case 'auth_begin_login_attempt': {
          const c = creds.get(args.p_user_id);
          if (!c?.hash) return false;
          if (c.lockedUntil && Date.parse(c.lockedUntil) > Date.now()) return false;
          c.failedAttempts = c.lockedUntil ? 1 : c.failedAttempts + 1;
          c.lockedUntil = c.failedAttempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
          return true;
        }
        case 'auth_record_login_failure': {
          const c = creds.get(args.p_user_id);
          c.failedAttempts += 1;
          if (c.failedAttempts >= 5)
            c.lockedUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
          return { failedAttempts: c.failedAttempts, lockedUntil: c.lockedUntil };
        }
        case 'auth_record_login_success': {
          const c = creds.get(args.p_user_id);
          if (args.p_salt) { c.salt = args.p_salt; c.hash = args.p_hash; }
          c.failedAttempts = 0; c.lockedUntil = null;
          if (typeof args.p_must_change_pin === 'boolean') c.mustChangePin = args.p_must_change_pin;
          return { tokenVersion: c.tokenVersion };
        }
        case 'auth_create_refresh_token':
          refresh.set(args.p_token_hash, { userId: args.p_user_id, familyId: args.p_family_id, used: false, revoked: false });
          return 'id';
        case 'auth_rotate_refresh_token': {
          const old = refresh.get(args.p_old_token_hash);
          if (!old) return { result: 'invalid' };
          if (old.used) {
            for (const r of refresh.values()) if (r.familyId === old.familyId) r.revoked = true;
            return { result: 'reuse_detected' };
          }
          if (old.revoked) return { result: 'invalid' };
          old.used = true;
          refresh.set(args.p_new_token_hash, { userId: old.userId, familyId: old.familyId, used: false, revoked: false });
          const u = users.get(old.userId);
          return { result: 'ok', user: { ...u, tokenVersion: creds.get(u.id).tokenVersion } };
        }
        case 'auth_revoke_refresh_token': {
          const r = refresh.get(args.p_token_hash);
          if (!r) return false;
          for (const x of refresh.values()) if (x.familyId === r.familyId) x.revoked = true;
          return true;
        }
        case 'auth_set_pin': {
          const c = creds.get(args.p_user_id);
          c.salt = args.p_salt; c.hash = args.p_hash;
          c.failedAttempts = 0; c.lockedUntil = null; c.tokenVersion += 1;
          for (const r of refresh.values()) if (r.userId === args.p_user_id) r.revoked = true;
          return { tokenVersion: c.tokenVersion };
        }
        case 'auth_delete_credentials':
          creds.delete(args.p_user_id);
          return true;
        case 'reset_shop_data':
          return {
            ok: true, dataEpoch: 7, nextOrderNumber: 1001, nextSaleNumber: 5001,
            deleted: { customers: 2, products: 1, orders: 3, sales: 1, expenses: 0, cash_sessions: 1, notifications: 4, subscriptions: 5 },
          };
        case 'public_order_status':
          if (args.p_number === 1001 && String(args.p_phone).endsWith('7777'))
            return { result: 'ok', data: { number: 1001, status: 'Pronto', deviceBrand: 'M', deviceModel: 'X', expectedDate: '', diagnosis: 'd', serviceDone: 's', total: 90, paid: false, warrantyMonths: 3, warrantyValidUntil: null, shopPhone: '62', imei: 'NAO-PODE-VAZAR' } };
          if (args.p_number === 9999) return { result: 'rate_limited' };
          return { result: 'not_found' };
        default:
          throw new Error('rpc desconhecida ' + name);
      }
    },
  };
  return { deps, users, creds, refresh };
}

function fakeRes() {
  return {
    code: null, body: null, headers: {},
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; },
    setHeader(n, v) { this.headers[n] = v; },
  };
}
const req = (body, headers = {}) => ({ method: 'POST', headers, body });

// login ok + claims + cookie
{
  const { deps } = makeDeps();
  const res = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'dono', pin: '9999' }), res);
  assert.equal(res.code, 200);
  assert.equal(res.body.user.role, 'admin');
  assert.ok(res.body.expiresAt);
  assert.match(res.headers['Set-Cookie'], /pdv_refresh=.+HttpOnly/);
  const claims = supabaseMod.verifyStaffJwt(deps, res.body.token);
  assert.equal(claims.appUserId, 'u-admin');
  assert.equal(claims.appRole, 'admin');
  assert.equal(claims.tokenVersion, 3);
}
// senha errada / usuário inexistente: mesmo genérico; infra: 503
{
  const { deps } = makeDeps();
  const r1 = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Dono', pin: '0000' }), r1);
  const r2 = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Ninguem', pin: '0000' }), r2);
  assert.equal(r1.code, 401); assert.equal(r2.code, 401);
  assert.equal(r1.body.error, r2.body.error);
  const r3 = fakeRes();
  await loginMod.createSupabaseLoginHandler(makeDeps({ failRpc: true }).deps)(
    req({ username: 'Dono', pin: '9999' }), r3);
  assert.equal(r3.code, 503);
  assert.notEqual(r3.body.error, r1.body.error);
  const r4 = fakeRes();
  await loginMod.createSupabaseLoginHandler(null)(req({ username: 'Dono', pin: '9999' }), r4);
  assert.equal(r4.code, 503);
}
// bloqueio 5/15
{
  const { deps } = makeDeps();
  for (let i = 0; i < 5; i++) {
    const r = fakeRes();
    await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Caixa', pin: '0000' }), r);
    assert.equal(r.code, 401);
  }
  const r = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Caixa', pin: '1234' }), r);
  assert.equal(r.code, 401, 'senha certa também barrada no bloqueio');
}
// sessão: rotação + reuso revoga família + logout
{
  const { deps } = makeDeps();
  const login = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Caixa', pin: '1234' }), login);
  const cookie1 = login.headers['Set-Cookie'].split(';')[0];
  const s1 = fakeRes();
  await sessionMod.createRefreshHandler(deps)(req({}, { cookie: cookie1 }), s1);
  assert.equal(s1.code, 200);
  assert.ok(s1.body.token);
  const cookie2 = s1.headers['Set-Cookie'].split(';')[0];
  assert.notEqual(cookie1, cookie2);
  const reuse = fakeRes();
  await sessionMod.createRefreshHandler(deps)(req({}, { cookie: cookie1 }), reuse);
  assert.equal(reuse.code, 401);
  const after = fakeRes();
  await sessionMod.createRefreshHandler(deps)(req({}, { cookie: cookie2 }), after);
  assert.equal(after.code, 401, 'família revogada após reuso');
}
// change-pin: próprio com atual, outro sem ser admin, token velho
{
  const { deps, creds } = makeDeps();
  const login = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Caixa', pin: '1234' }), login);
  const tok = login.body.token;
  const bad = fakeRes();
  await changePinMod.createSupabaseChangePinHandler(deps)(
    req({ userId: 'u-caixa', currentPin: '0000', newPin: '481516' }, { authorization: `Bearer ${tok}` }), bad);
  assert.equal(bad.code, 401);
  const other = fakeRes();
  await changePinMod.createSupabaseChangePinHandler(deps)(
    req({ userId: 'u-admin', newPin: '481516' }, { authorization: `Bearer ${tok}` }), other);
  assert.equal(other.code, 403);
  const ok = fakeRes();
  await changePinMod.createSupabaseChangePinHandler(deps)(
    req({ userId: 'u-caixa', currentPin: '1234', newPin: '481516' }, { authorization: `Bearer ${tok}` }), ok);
  assert.equal(ok.code, 200);
  assert.equal(creds.get('u-caixa').tokenVersion, 2);
  const stale = fakeRes();
  await changePinMod.createSupabaseChangePinHandler(deps)(
    req({ userId: 'u-caixa', currentPin: '481516', newPin: '902731' }, { authorization: `Bearer ${tok}` }), stale);
  assert.equal(stale.code, 401, 'token de antes da troca não vale');
}
// reset: admin ok no formato atual, caixa 403, confirmação errada 400
{
  const { deps } = makeDeps();
  const loginAdmin = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Dono', pin: '9999' }), loginAdmin);
  const loginCaixa = fakeRes();
  await loginMod.createSupabaseLoginHandler(deps)(req({ username: 'Caixa', pin: '1234' }), loginCaixa);
  const ok = fakeRes();
  await resetMod.createSupabaseResetDataHandler(deps)(
    req({ confirm: 'APAGAR_TODOS_OS_DADOS' }, { authorization: `Bearer ${loginAdmin.body.token}` }), ok);
  assert.equal(ok.code, 200);
  assert.equal(ok.body.dataEpoch, 7);
  assert.equal(ok.body.deleted.cashSessions, 1);
  assert.equal(ok.body.remaining.customers, 0);
  const no = fakeRes();
  await resetMod.createSupabaseResetDataHandler(deps)(
    req({ confirm: 'APAGAR_TODOS_OS_DADOS' }, { authorization: `Bearer ${loginCaixa.body.token}` }), no);
  assert.equal(no.code, 403);
  const badConfirm = fakeRes();
  await resetMod.createSupabaseResetDataHandler(deps)(
    req({ confirm: 'apagar' }, { authorization: `Bearer ${loginAdmin.body.token}` }), badConfirm);
  assert.equal(badConfirm.code, 400);
}
// status público: lista fechada, 404 genérico, 429
{
  const { deps } = makeDeps();
  const ok = fakeRes();
  await statusMod.createSupabaseStatusHandler(deps)(
    req({ number: 1001, phone: '62988887777' }, { 'x-forwarded-for': '1.2.3.4' }), ok);
  assert.equal(ok.code, 200);
  assert.equal(ok.body.total, 90);
  assert.ok(!('imei' in ok.body), 'campo extra da RPC não vaza');
  const nf = fakeRes();
  await statusMod.createSupabaseStatusHandler(deps)(
    req({ number: 1001, phone: '11111111' }, { 'x-forwarded-for': '1.2.3.5' }), nf);
  assert.equal(nf.code, 404);
  const rl = fakeRes();
  await statusMod.createSupabaseStatusHandler(deps)(
    req({ number: 9999, phone: '62988887777' }, { 'x-forwarded-for': '1.2.3.6' }), rl);
  assert.equal(rl.code, 429);
}
// backend único Supabase: cliente antigo declarando outro banco = 503
{
  assert.equal(backendMod.serverBackend(), 'supabase');
  const res = fakeRes();
  assert.equal(backendMod.resolveBackend(req({ backend: 'firestore' }), res), null);
  assert.equal(res.code, 503);
  const res2 = fakeRes();
  assert.equal(backendMod.resolveBackend(req({ backend: 'supabase' }), res2), 'supabase');
  const res3 = fakeRes();
  assert.equal(backendMod.resolveBackend(req({}), res3), 'supabase');
}

console.log('supabaseServer: todos os testes passaram');
