// Banco indisponível (lição de 29/12/2026): login responde 503
// honesto, nunca "senha incorreta". Credencial errada segue 401.
// Backend único Supabase (Firestore fechado em 30/12/2026).
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const bundleDir = join(process.cwd(), 'node_modules', '.cache', 'kactus-tests');
mkdirSync(bundleDir, { recursive: true });
function bundle(entry, outName) {
  const out = join(bundleDir, outName);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return out;
}
const loginMod = await import(bundle('api/login.ts', 'kactus-login-quota.mjs') + '?v=' + Date.now());
const syncMod = await import(bundle('src/cloudSync.ts', 'kactus-cloudsync-quota.mjs') + '?v=' + Date.now());

function res() {
  return { statusCode: 0, body: null, headers: {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; }, setHeader(k, v) { this.headers[k] = v; } };
}
const downDeps = {
  jwtSecret: 'teste',
  async rest() { return []; },
  rpc: async () => { throw new Error('banco fora'); },
};
let r = res();
await loginMod.createSupabaseLoginHandler(downDeps, {})(
  { method: 'POST', headers: {}, body: { username: 'DONO', pin: '4815' } }, r);
assert.equal(r.statusCode, 503, 'banco fora = 503');
assert.match(r.body.error, /indisponível/);
assert.doesNotMatch(r.body.error, /incorretos/);

// Sem configuração do servidor também é 503, sem fallback local.
r = res();
await loginMod.createSupabaseLoginHandler(null, {})(
  { method: 'POST', headers: {}, body: { username: 'DONO', pin: '4815' } }, r);
assert.equal(r.statusCode, 503);

// Credencial errada de verdade continua genérica.
const emptyDeps = { jwtSecret: 'teste',
  async rest() { return []; }, rpc: async (name) => name === 'consume_rate_limit' ? true : null };
r = res();
await loginMod.createSupabaseLoginHandler(emptyDeps, {})(
  { method: 'POST', headers: {}, body: { username: 'ninguem', pin: '9999' } }, r);
assert.equal(r.statusCode, 401);
assert.equal(r.body.error, 'Usuário ou senha incorretos.');

// Erro de sincronização por cota tem mensagem clara para o Dono.
assert.match(
  syncMod.describeSyncError({ code: 'resource-exhausted' }, 'leitura de customers'),
  /Limite de uso do banco de dados atingido/,
);

console.log('quotaLogin: OK');
