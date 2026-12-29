// Cota do Firestore estourada (29/12/2026): login responde 503 honesto,
// nunca "senha incorreta". Credencial errada de verdade segue 401.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const bundleDir = join(process.cwd(), 'node_modules', '.cache', 'kactus-tests');
mkdirSync(bundleDir, { recursive: true });
function bundle(entry, outName) {
  const out = join(bundleDir, outName);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', external: ['firebase-admin', 'firebase-admin/*'], outfile: out });
  return out;
}
const loginMod = await import(bundle('api/login.ts', 'kactus-login-quota.mjs') + '?v=' + Date.now());
const syncMod = await import(bundle('src/cloudSync.ts', 'kactus-cloudsync-quota.mjs') + '?v=' + Date.now());

function res() {
  return { statusCode: 0, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; } };
}
const quotaAdmin = {
  firestore: { collection: () => ({ get: async () => { const e = new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.'); e.code = 8; throw e; } }) },
  auth: { createCustomToken: async () => 'tok' },
};
let r = res();
await loginMod.createLoginHandler(quotaAdmin)({ method: 'POST', headers: {}, body: { username: 'DONO', pin: '1234' } }, r);
assert.equal(r.statusCode, 503, 'cota estourada = 503');
assert.match(r.body.error, /Limite de uso do banco de dados atingido/);
assert.doesNotMatch(r.body.error, /incorretos/);

// Credencial errada de verdade continua genérica.
const emptyAdmin = {
  firestore: { collection: () => ({ get: async () => ({ docs: [], empty: true }) }) },
  auth: { createCustomToken: async () => 'tok' },
};
r = res();
await loginMod.createLoginHandler(emptyAdmin)({ method: 'POST', headers: {}, body: { username: 'ninguem', pin: '9999' } }, r);
assert.equal(r.statusCode, 401);
assert.equal(r.body.error, 'Usuário ou senha incorretos.');

// Erro de sincronização por cota tem mensagem clara para o Dono.
assert.match(
  syncMod.describeSyncError({ code: 'resource-exhausted' }, 'leitura de customers'),
  /Limite de uso do banco de dados atingido/,
);

console.log('quotaLogin: OK');
