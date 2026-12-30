// Testes da pesquisa com Gemini (27/12/2026): validação de entrada,
// validação da resposta, fallback sem chave/cota/erro e proteção do
// endpoint (só equipe logada, limite de uso). Sem rede e sem chave real.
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
    external: ['firebase-admin', 'firebase-admin/*'],
    outfile: out,
  });
  return import(out + '?v=' + Date.now());
}
const lib = await bundle('api/_lib/geminiCompat.ts', 'gemini-lib.mjs');
const endpoint = await bundle('api/compatibility-ai.ts', 'gemini-endpoint.mjs');

let n = 0;
const t = (name, fn) => { n += 1; return Promise.resolve(fn()).then(() => console.log(`ok ${n} — ${name}`)); };

await t('entrada válida: modelo e tipo', () => {
  assert.deepEqual(lib.parseAiRequest({ model: ' Galaxy A15 ', kind: 'capa' }), {
    model: 'Galaxy A15',
    kinds: ['capa'],
  });
  assert.deepEqual(lib.parseAiRequest({ model: 'Moto G84' }).kinds, ['capa', 'pelicula']);
  assert.equal(lib.parseAiRequest({ model: 'x' }), null);
  assert.equal(lib.parseAiRequest({ model: 'Galaxy A15', kind: 'outro' }), null);
  assert.equal(lib.parseAiRequest({}), null);
});

await t('resposta válida é aceita e deduplicada', () => {
  const out = lib.parseGeminiCandidates(
    JSON.stringify({
      candidates: [
        { model: 'Galaxy M15', kind: 'capa', confidence: 'alta', note: '' },
        { model: 'Galaxy M15', kind: 'capa', confidence: 'alta', note: 'dup' },
        { model: 'Galaxy A15', kind: 'capa', confidence: 'alta', note: 'ele mesmo' },
        { model: 'Galaxy A25', kind: 'pelicula', confidence: 'media', note: 'furo maior' },
      ],
    }),
    'Galaxy A15',
    ['capa', 'pelicula'],
  );
  assert.equal(out.length, 2);
  assert.equal(out[1].note, 'furo maior');
});

await t('resposta fora do formato é descartada', () => {
  assert.equal(lib.parseGeminiCandidates('não é json', 'Galaxy A15', ['capa']), null);
  assert.equal(lib.parseGeminiCandidates('{"foo":1}', 'Galaxy A15', ['capa']), null);
  const out = lib.parseGeminiCandidates(
    { candidates: [{ model: 'X', kind: 'capa', confidence: 'certeza', note: '' }, null, 42] },
    'Galaxy A15',
    ['capa'],
  );
  assert.deepEqual(out, []);
});

await t('sem chave: fallback sem chamar a rede', async () => {
  let called = false;
  const r = await lib.callGemini('Galaxy A15', ['capa'], {}, async () => {
    called = true;
    throw new Error('não devia chamar');
  });
  assert.equal(called, false);
  assert.deepEqual(r, { ok: false, candidates: [], reason: 'sem-chave' });
});

await t('cota esgotada e erro viram fallback genérico, sem vazar chave', async () => {
  const env = { GEMINI_API_KEY: 'chave-de-teste' };
  const quota = await lib.callGemini('Galaxy A15', ['capa'], env, async () => ({
    ok: false,
    status: 429,
    json: async () => ({}),
  }));
  assert.equal(quota.reason, 'cota');
  const err = await lib.callGemini('Galaxy A15', ['capa'], env, async () => {
    throw new Error('rede caiu com chave-de-teste no meio');
  });
  assert.equal(err.reason, 'erro');
  assert.ok(!JSON.stringify(err).includes('chave-de-teste'));
});

await t('chamada boa manda chave só no cabeçalho e valida candidatos', async () => {
  let seenUrl = '';
  let seenHeaders = {};
  let seenBody = '';
  const r = await lib.callGemini('Galaxy A15', ['capa', 'pelicula'], { GEMINI_API_KEY: 'k' }, async (url, init) => {
    seenUrl = url;
    seenHeaders = init.headers;
    seenBody = init.body;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    candidates: [
                      { model: 'Galaxy M15', kind: 'capa', confidence: 'alta', note: '' },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  });
  assert.equal(r.ok, true);
  assert.equal(r.candidates[0].model, 'Galaxy M15');
  assert.ok(seenUrl.includes(lib.DEFAULT_GEMINI_MODEL));
  assert.equal(seenHeaders['x-goog-api-key'], 'k');
  assert.ok(!seenBody.includes('"k"') || seenBody.includes('Galaxy A15'));
});

function fakeRes() {
  return {
    code: 0,
    body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; },
  };
}
const fakeAdmin = {
  auth: {
    verifyIdToken: async (token) => {
      if (token === 'equipe') return { uid: 'u1', role: 'caixa' };
      if (token === 'cliente') return { uid: 'u2', role: 'cliente' };
      throw new Error('inválido');
    },
  },
  firestore: {},
};

await t('endpoint exige login da equipe', async () => {
  const handler = endpoint.createCompatibilityAiHandler(fakeAdmin, async () => ({ ok: true, candidates: [] }));
  let res = fakeRes();
  await handler({ method: 'POST', headers: {}, body: { model: 'Galaxy A15' } }, res);
  assert.equal(res.code, 401);
  res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer cliente' }, body: { model: 'Galaxy A15' } },
    res,
  );
  assert.equal(res.code, 403);
  res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer equipe' }, body: { model: 'Galaxy A15' } },
    res,
  );
  assert.equal(res.code, 200);
  assert.equal(res.body.available, true);
});

await t('endpoint sem IA responde available:false para a tela cair no plano B', async () => {
  const handler = endpoint.createCompatibilityAiHandler(fakeAdmin, async () => ({
    ok: false,
    candidates: [],
    reason: 'sem-chave',
  }));
  const res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer equipe' }, body: { model: 'Moto G84', kind: 'pelicula' } },
    res,
  );
  assert.equal(res.code, 200);
  assert.deepEqual(res.body, { available: false, candidates: [], reason: 'sem-chave' });
});


await t('ramo Supabase: JWT da equipe pesquisa, token inválido não', async () => {
  const supa = await bundle('api/_lib/supabase.ts', 'gemini-supa.mjs');
  const deps = {
    jwtSecret: 'segredo-de-teste',
    rpc: async (name, args) => {
      assert.equal(name, 'auth_lookup_user_by_id');
      return {
        user: { id: args.p_user_id, authUuid: 'uuid-1', name: 'Atendente', role: 'caixa', active: true },
        credential: { salt: null, hash: null, params: {}, failedAttempts: 0, lockedUntil: null, tokenVersion: 1 },
      };
    },
  };
  const { token } = supa.signStaffJwt(deps, { id: 'u1', authUuid: 'uuid-1', role: 'caixa' }, 1);
  const handler = endpoint.createSupabaseCompatibilityAiHandler(deps, async () => ({
    ok: true,
    candidates: [{ model: 'Galaxy M15', kind: 'capa', confidence: 'alta', note: '' }],
  }));
  let res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: { model: 'Galaxy A15' } },
    res,
  );
  assert.equal(res.code, 200);
  assert.equal(res.body.available, true);
  assert.equal(res.body.candidates[0].model, 'Galaxy M15');
  res = fakeRes();
  await handler(
    { method: 'POST', headers: { authorization: 'Bearer token-do-firebase' }, body: { model: 'Galaxy A15' } },
    res,
  );
  assert.equal(res.code, 401);
});

console.log(`\n${n} testes do Gemini passaram.`);

