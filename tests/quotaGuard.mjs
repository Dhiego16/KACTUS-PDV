// Proteção de cota (29/12/2026): modo econômico e retries espaçados.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const bundleDir = join(process.cwd(), 'node_modules', '.cache', 'kactus-tests');
mkdirSync(bundleDir, { recursive: true });
const out = join(bundleDir, 'kactus-quota-guard.mjs');
buildSync({ entryPoints: ['src/quotaGuard.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const q = await import(out + '?v=' + Date.now());

assert.equal(q.isQuotaError({ code: 'resource-exhausted' }), true);
assert.equal(q.isQuotaError(new Error('8 RESOURCE_EXHAUSTED: Quota exceeded.')), true);
assert.equal(q.isQuotaError({ code: 'permission-denied' }), false);
assert.equal(q.isQuotaError(null), false);

// Listener: cota = 5 min fixos; erro comum = escada curta.
assert.equal(q.listenerRetryDelay(0, true), 300000);
assert.equal(q.listenerRetryDelay(9, true), 300000);
assert.equal(q.listenerRetryDelay(0, false), 5000);
assert.equal(q.listenerRetryDelay(9, false), 60000);

// Fila: cresce até 5 min; econômico já no teto.
assert.equal(q.outboxRetryDelay(0, false), 10000);
assert.equal(q.outboxRetryDelay(3, false), 80000);
assert.equal(q.outboxRetryDelay(9, false), 300000);
assert.equal(q.outboxRetryDelay(0, true), 300000);

// Sinal de vida espaçado e janela online coerente.
assert.equal(q.HEARTBEAT_INTERVAL_MS, 300000);
assert.ok(q.HEARTBEAT_ONLINE_MS > q.HEARTBEAT_INTERVAL_MS * 2);
assert.equal(q.ecoActive(1000, 999), true);
assert.equal(q.ecoActive(1000, 1000), false);

console.log('quotaGuard ok');
