// Testes de segurança do servidor que continuam valendo no backend
// único Supabase (Firestore fechado em 30/12/2026): hash scrypt,
// rate limit em memória (primeira barreira), phoneMatches e cliente
// nunca guardando PIN. Login/change-pin/status/reset no Supabase:
// tests/supabaseServer.mjs + tests/auditoriaApp.mjs.
// Roda com: node tests/serverAuth.mjs  (ou: npm test)
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const bundleDir = join(process.cwd(), 'node_modules', '.cache', 'kactus-tests');
mkdirSync(bundleDir, { recursive: true });
function bundle(entry, outName) {
  const out = join(bundleDir, outName);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return out;
}
const cryptoMod = await import(bundle('api/_lib/crypto.ts', 'kactus-crypto-test.mjs') + '?v=' + Date.now());
const phoneMod = await import(bundle('api/_lib/phone.ts', 'kactus-phone-test.mjs') + '?v=' + Date.now());
const rateMod = await import(bundle('api/_lib/rateLimit.ts', 'kactus-rate-test.mjs') + '?v=' + Date.now());

let n = 0;
const t = async (name, fn) => {
  n += 1;
  await fn();
  console.log(`ok ${n} — ${name}`);
};
const eq = assert.equal;

// ---------- 1. crypto: hash scrypt ----------
await t('scrypt: hash verifica o PIN certo e rejeita o errado', () => {
  const h = cryptoMod.hashPin('1234');
  eq(h.algo, 'scrypt');
  eq(h.salt.length, 32);
  assert.equal(cryptoMod.verifyPin('1234', h), true);
  assert.equal(cryptoMod.verifyPin('0000', h), false);
  assert.equal(cryptoMod.verifyPin('1234', { salt: '00', hash: '00' }), false);
  // Sal aleatório: dois hashes do mesmo PIN são diferentes.
  assert.notEqual(cryptoMod.hashPin('1234').hash, h.hash);
});

// ---------- 9. rate limit unitário ----------
await t('rateLimited: janela e contagem', () => {
  rateMod.resetRateLimits();
  const { rateLimited } = rateMod;
  assert.equal(rateLimited('k', 2, 60000, 1000), false);
  assert.equal(rateLimited('k', 2, 60000, 2000), false);
  assert.equal(rateLimited('k', 2, 60000, 3000), true);
  assert.equal(rateLimited('k', 2, 60000, 1000 + 60000), false); // janela nova
});

// ---------- 10. phoneMatches (cópia do servidor) ----------
await t('phoneMatches do servidor: mesmas regras do cliente', () => {
  const { phoneMatches } = phoneMod;
  assert.equal(phoneMatches('(62) 99999-1111', '(62) 99999-1111'), true);
  assert.equal(phoneMatches('(62) 99999-1111', '999991111'), true);
  assert.equal(phoneMatches('(62) 99999-1111', ''), false);
  assert.equal(phoneMatches('(62) 99999-1111', '1234'), false);
  assert.equal(phoneMatches('', '(62) 99999-1111'), false);
});

// ---------- 12. cliente nunca mais guarda/envia PIN ----------
const storeOut = join(tmpdir(), 'kactus-store-sec-test.mjs');
buildSync({ entryPoints: ['src/store.ts'], bundle: true, format: 'esm', platform: 'node', outfile: storeOut });
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, v),
  removeItem: (k) => mem.delete(k),
};
const store = await import(storeOut + '?v=' + Date.now());
const cloudOut = join(tmpdir(), 'kactus-cloudsync-sec-test.mjs');
buildSync({ entryPoints: ['src/cloudSync.ts'], bundle: true, format: 'esm', platform: 'node', outfile: cloudOut });
const cloud = await import(cloudOut + '?v=' + Date.now());

await t('cliente: seed sem pin; normalizeDB descarta pin de backup antigo; dbToDocs não envia pin', () => {
  assert.ok(store.seedDB().users.every((u) => !('pin' in u)));
  const legacy = store.seedDB();
  legacy.users[0] = { ...legacy.users[0], pin: '1234' };
  const normalized = store.normalizeDB(legacy);
  assert.ok(normalized.users.every((u) => !('pin' in u)));
  assert.equal(typeof store.findUserForLogin, 'undefined');
  const docs = cloud.dbToDocs(legacy);
  assert.ok(Object.values(docs.collections.users).every((u) => !('pin' in u)));
});

console.log(`OK — ${n} grupos de asserções passaram.`);
