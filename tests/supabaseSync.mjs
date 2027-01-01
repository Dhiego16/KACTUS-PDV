// Camada Supabase (migração 30/12/2026): mapeamento campo a campo,
// delta/tombstone, paginação >1000, outbox id/retry/época, flag/env,
// erros PostgREST/RLS/JWT, aviso nunca para o autor e fotos separadas.
// Puro/mockado — nenhuma rede, nenhum dado real.
// Roda com: node tests/supabaseSync.mjs
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

function bundle(entry, name) {
  const out = join(tmpdir(), name);
  buildSync({
    entryPoints: [entry], bundle: true, format: 'esm', platform: 'node',
    outfile: out,
  });
  return import(out + '?v=' + Date.now());
}
const sb = await bundle('src/cloudSupabase.ts', 'kactus-supabase-sync-test.mjs');
const cs = await bundle('src/cloudSync.ts', 'kactus-supabase-cloudsync-test.mjs');
const snap = await bundle('src/localSnapshot.ts', 'kactus-supabase-snapshot-test.mjs');
const toast = await bundle('src/statusToast.ts', 'kactus-supabase-toast-test.mjs');

let n = 0;
function t(name, fn) {
  return Promise.resolve().then(fn).then(() => { n += 1; console.log(`ok ${n} — ${name}`); });
}

// ---------- mapeamento ida/volta por entidade ----------
const docs = {
  users: { id: 'u1', name: 'Dono', role: 'admin', pin: 'nunca-sobe' },
  customers: {
    id: 'c1', name: 'Cliente', phone: '(62) 99999-0000', cpf: '123', address: '',
    lastContactedAt: '2026-12-01T10:00:00.000Z', legacyId: 'leg-c1',
    createdAt: '2025-01-02T03:04:05.000Z', dataEpoch: 2,
  },
  products: {
    id: 'p1', name: 'Tela', category: 'peca', cost: 10.5, price: 99.9,
    stock: 3, minStock: 1, barcode: '789', legacyId: 'leg-p1', createdAt: '2026-11-01T10:00:00.000Z', dataEpoch: 2,
  },
  orders: {
    id: 'o1', number: 1001, customerId: 'c1', technicianId: 'u1',
    deviceBrand: 'Marca', deviceModel: 'Modelo', imei: 'imei-x',
    devicePassword: 'senha-x', defect: 'não liga', diagnosis: 'placa',
    serviceDone: 'troca', priority: 'Alta', status: 'Pronto', statusChangedAt: '2026-12-02T10:00:00.000Z', hasChip: true,
    expectedDate: '2026-12-31T18:00', laborCost: 50, discount: 5,
    parts: [{ productId: 'p1', name: 'Tela', price: 99.9, qty: 1 }],
    paid: true, paymentMethod: 'pix', internalNotes: 'nota interna',
    createdAt: '2026-12-01T10:00:00.000Z', deliveredAt: '',
    photos: [{ id: 'f1', dataUrl: 'data:image/jpeg;base64,AAA', createdAt: '2026-12-01T10:00:00.000Z' }],
    legacyId: 'leg-o1', legacyNumber: 77, dataEpoch: 2,
  },
  sales: {
    id: 's1', number: 5001,
    items: [{ productId: 'p1', name: 'Tela', price: 99.9, qty: 1, orderId: 'o1' }],
    subtotal: 99.9, discount: 0, total: 99.9, paymentMethod: 'pix',
    change: 0, orderId: 'o1', orderIds: ['o1'], customerId: 'c1',
    cashier: 'Atendente', createdAt: '2026-12-01T11:00:00.000Z', dataEpoch: 2,
  },
  expenses: {
    id: 'e1', description: 'Luz', amount: 120.35, kind: 'despesa',
    createdAt: '2026-12-01T12:00:00.000Z', dataEpoch: 2,
  },
  cashSessions: {
    id: 'cx1', openedAt: '2026-12-01T08:00:00.000Z', closedAt: null,
    openingBalance: 100, closingBalance: null, openedBy: 'Atendente',
    closedBy: null, dataEpoch: 2,
  },
  notifications: {
    id: 'n1', kind: 'unitv', subscriptionId: 'sub1', unitvStage: 'hoje',
    cycleExpiresAt: '2026-12-31', title: 'Vence hoje', orderId: '',
    orderNumber: 0, phone: '62999990000', message: 'aviso',
    status: 'pendente', createdAt: '2026-12-01T09:00:00.000Z',
    createdBy: { id: 'u1', name: 'Dono' }, claimBy: 'pc1',
    claimNome: 'PC balcão', claimAt: '2026-12-01T09:01:00.000Z',
    claimUntil: '2026-12-01T09:11:00.000Z', dataEpoch: 2,
  },
  compatibilities: {
    id: 'cp1', kind: 'capa', models: ['Modelo A', 'Modelo B'],
    confidence: 'media', note: 'serve', source: 'loja',
    createdAt: '2026-12-01T09:00:00.000Z', dataEpoch: 2,
  },
  subscriptions: {
    id: 'sub1', name: 'Assinante', phone: '62999990000', plan: 'mensal',
    price: 30, startedAt: '2026-12-01', expiresAt: '2026-12-31',
    username: 'usuario-x', createdAt: '2026-12-01T09:00:00.000Z',
    lastRenewedAt: '2026-12-01T09:30:00.000Z', dataEpoch: 2,
  },
};

await t('mapeamento ida/volta preserva campos de todas as entidades', () => {
  for (const [collection, doc] of Object.entries(docs)) {
    const row = sb.docToRow(collection, doc.id, doc, 2);
    assert.equal(row.id, doc.id, collection);
    if (collection !== 'users') assert.equal(row.data_epoch, 2, collection);
    const back = sb.rowToDoc(collection, row);
    const { dataEpoch: _e, pin: _p, photos: _f, ...expected } = doc;
    if (collection === 'orders') expected.photos = [];
    if (collection === 'notifications') { delete expected.orderId; expected.orderId = ''; }
    assert.deepEqual(back, expected, collection);
  }
});

await t('PIN nunca sobe e users não carrega active/auth_uuid', () => {
  const row = sb.docToRow('users', 'u1', docs.users, 0);
  assert.deepEqual(Object.keys(row).sort(), ['id', 'name', 'role']);
});

await t('fotos fora da linha da OS; order_photos com teto de 4 e posição', () => {
  const row = sb.docToRow('orders', 'o1', docs.orders, 2);
  assert.ok(!('photos' in row));
  const many = { photos: Array.from({ length: 6 }, (_, i) => ({
    id: `f${i}`, dataUrl: 'data:image/jpeg;base64,AAA', createdAt: '2026-12-01T10:00:00.000Z',
  })) };
  const rows = sb.photoRowsFromDoc('o1', many, 2);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.position), [0, 1, 2, 3]);
  assert.equal(rows[0].order_id, 'o1');
  assert.deepEqual(sb.photoRowToPhoto(rows[0]), many.photos[0]);
});

await t('patch parcial só carrega campos presentes (+id/época)', () => {
  const row = sb.docToRow('orders', 'o1', { status: 'Entregue', dataEpoch: 3 }, 3, true);
  assert.deepEqual(row, { id: 'o1', status: 'Entregue', data_epoch: 3 });
});

await t('settings/counters/panel_credits ida/volta', () => {
  const settings = {
    shopName: 'Loja', address: 'Rua', phone: '62', cnpj: '00',
    warrantyMonths: 3, commissionPercent: 0, unitvWhatsappAuto: false,
    printerOs: 'A4', printerCupom: 'Termica',
    whatsappEnviadorId: 'pc1', whatsappEnviadorNome: 'PC',
    whatsappEnviadorDesde: '2026-12-01T08:00:00.000Z',
    templates: { Pronto: 'oi' }, marginTargetPercent: 30,
  };
  assert.deepEqual(sb.rowToSettings(sb.settingsToRow(settings)), settings);
  assert.deepEqual(
    sb.rowToCounters({ next_order_number: 1002, next_sale_number: 5002, next_device_sale_number: 3, data_epoch: 4 }),
    { nextOrderNumber: 1002, nextSaleNumber: 5002, nextDeviceSaleNumber: 3, dataEpoch: 4 },
  );
  assert.deepEqual(sb.rowToPanelCredits({ credits: 7, data_epoch: 4 }), { credits: 7, dataEpoch: 4 });
});

await t('numeric como string do PostgREST volta número', () => {
  const doc = sb.rowToDoc('products', {
    id: 'p1', name: 'Tela', category: 'peca', cost: '10.50', price: '99.90',
    stock: 3, min_stock: 1, barcode: null,
  });
  assert.equal(doc.cost, 10.5);
  assert.equal(doc.price, 99.9);
  assert.equal(doc.barcode, '');
});

// ---------- delta / tombstone / paginação ----------
await t('delta aplica upsert e tombstone sem ressuscitar apagado', () => {
  const before = { customers: { c1: { id: 'c1', name: 'A' }, c2: { id: 'c2', name: 'B' } } };
  const after = sb.applySyncChanges(before, [
    { collection: 'customers', id: 'c2', op: 'delete' },
    { collection: 'customers', id: 'c3', op: 'upsert', doc: { id: 'c3', name: 'C' } },
    { collection: 'customers', id: 'c1', op: 'upsert', doc: { id: 'c1', name: 'A2' } },
  ]);
  assert.deepEqual(Object.keys(after.customers).sort(), ['c1', 'c3']);
  assert.equal(after.customers.c1.name, 'A2');
  assert.ok(before.customers.c2, 'original intacto (imutável)');
});

await t('paginação passa de 1000 sem truncar (6.814 clientes)', async () => {
  const total = 6814;
  const all = await sb.fetchAllPages(async (from, to) => {
    const page = [];
    for (let i = from; i <= Math.min(to, total - 1); i += 1) page.push(i);
    return page;
  });
  assert.equal(all.length, total);
  assert.equal(all[total - 1], total - 1);
});

// ---------- outbox id / retry / época ----------
await t('diff nasce com id; fila antiga sem id ganha id e preserva no serialize', () => {
  const { seedDB } = cs.__seed ?? {};
  void seedDB;
  const old = cs.parseOutbox(JSON.stringify({
    v: 1, diffs: [{ dataEpoch: 0, upserts: [], deletes: [] }],
  }));
  assert.equal(typeof old[0].id, 'string');
  assert.ok(old[0].id.length > 0);
  const again = cs.parseOutbox(cs.serializeOutbox(old));
  assert.equal(again[0].id, old[0].id, 'reenvio carrega o mesmo id (idempotência)');
});

await t('outbox é a fila do Supabase (backend único)', () => {
  assert.equal(cs.outboxStorageKey(), 'kactus-pdv-outbox-v1:supabase');
  assert.equal(cs.outboxStorageKey('supabase'), 'kactus-pdv-outbox-v1:supabase');
});

await t('snapshot de outro backend não entra; mesmo backend entra', () => {
  const db = {
    customers: [{ id: 'c1' }], orders: [], products: [], sales: [],
    subscriptions: [], dataEpoch: 0,
  };
  const s = snap.makeSnapshot(db, 1000, { backend: 'supabase', cursor: 42 });
  assert.equal(s.backend, 'supabase');
  assert.equal(s.cursor, 42);
  const empty = { customers: [], orders: [], products: [], sales: [], subscriptions: [], dataEpoch: 0 };
  assert.equal(snap.shouldUseSnapshot(empty, s, 0), true);
  const legacy = snap.makeSnapshot(db, 1000, {});
  assert.equal(snap.shouldUseSnapshot(empty, legacy, 0), false, 'backup da era Firestore nunca entra');
});

// ---------- flag / missing env ----------
await t('backend único Supabase: exige env, outro valor falha fechado', () => {
  assert.ok('error' in cs.pdvBackendFromEnv({}), 'sem env do Supabase não entra');
  assert.ok('error' in cs.pdvBackendFromEnv({ VITE_PDV_BACKEND: 'firestore' }), 'flag antiga falha fechado');
  const missing = cs.pdvBackendFromEnv({ VITE_PDV_BACKEND: 'supabase' });
  assert.ok('error' in missing, 'supabase sem env não cai para outro banco');
  assert.deepEqual(
    cs.pdvBackendFromEnv({
      VITE_PDV_BACKEND: 'supabase', VITE_SUPABASE_URL: 'https://x.supabase.co',
      VITE_SUPABASE_ANON_KEY: 'sb_publishable_chaveDeTeste1234567890',
    }),
    { backend: 'supabase' },
  );
  // Regressão 01/01/2027: bundle com só o prefixo da chave subiu e a
  // nuvem respondeu "Invalid API key" — truncada falha fechado.
  assert.equal(cs.isValidSupabasePublicKey('sb_publishable_'), false, 'prefixo sozinho não é chave');
  assert.equal(cs.isValidSupabasePublicKey('sb_publishable_chaveDeTeste1234567890'), true);
  assert.equal(cs.isValidSupabasePublicKey('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.assinaturaDeTeste123'), true, 'anon legada JWT vale');
  assert.ok('error' in cs.pdvBackendFromEnv({
    VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_ANON_KEY: 'sb_publishable_',
  }), 'chave truncada não sincroniza');
  assert.ok('error' in cs.pdvBackendFromEnv({ VITE_PDV_BACKEND: 'outro' }));
});

// ---------- erros ----------
await t('erros PostgREST/RLS/JWT/época classificados e descritos sem culpar senha', () => {
  assert.equal(sb.classifySupabaseError({ message: 'data_epoch_mismatch: x' }), 'epoch');
  assert.equal(sb.classifySupabaseError({ code: '42501', message: 'new row violates row-level security' }), 'rls');
  assert.equal(sb.classifySupabaseError({ status: 401, message: 'JWT expired' }), 'jwt');
  assert.equal(sb.classifySupabaseError({ status: 429, message: 'Too many requests' }), 'quota');
  assert.equal(sb.classifySupabaseError({ code: 'PGRST205', message: "Could not find the table" }), 'missing-table');
  assert.match(cs.describeSyncError({ status: 401, message: 'JWT expired' }, 'leitura'), /Sessão expirada/);
  assert.match(cs.describeSyncError({ code: '42501', message: 'rls' }, 'escrita em orders'), /RLS/);
  assert.match(cs.describeSyncError({ message: 'data_epoch_mismatch' }, 'escrita'), /limpos em outro aparelho/);
  assert.doesNotMatch(cs.describeSyncError({ status: 503, message: 'down' }, 'leitura'), /senha incorreta/i);
});

await t('JWT da loja: claims lidas sem verificar; lixo volta null', () => {
  const payload = Buffer.from(JSON.stringify({
    role: 'authenticated', app_user_id: 'u1', app_role: 'admin', exp: 1893456000,
  })).toString('base64url');
  const claims = sb.decodeJwtClaims(`header.${payload}.assinatura`);
  assert.equal(claims.app_user_id, 'u1');
  assert.equal(sb.decodeJwtClaims('lixo'), null);
});

// ---------- aviso nunca para o autor ----------
await t('aviso de status chega ao outro e nunca a quem mudou', () => {
  const aviso = {
    id: 'n-toast', orderId: 'o1', orderNumber: 1001, phone: '',
    message: 'status mudou', status: 'pendente',
    createdAt: new Date().toISOString(),
    createdBy: { id: 'u-tecnico', name: 'Técnico' },
  };
  assert.equal(toast.pickNewToasts([], [aviso], new Set(), 'u-caixa', 'caixa').toasts.length, 1);
  assert.equal(toast.pickNewToasts([], [aviso], new Set(), 'u-tecnico', 'tecnico').toasts.length, 0);
});

// ---------- fiação (texto): fachada, RPCs, sem segredo no cliente ----------
await t('fachada importa dinamicamente e falha fechado sem dual-write', () => {
  const facade = readFileSync('src/cloud.ts', 'utf8');
  assert.match(facade, /import\('\.\/cloudSupabase'\)/);
  assert.doesNotMatch(facade, /cloudFirestore/);
  assert.doesNotMatch(facade, /from 'firebase|from '@supabase/);
});

await t('cloudSupabase usa RPCs do contrato e nenhum segredo de servidor', () => {
  const src = readFileSync('src/cloudSupabase.ts', 'utf8');
  for (const rpc of ['apply_diff', 'reserve_order_number', 'reserve_sale_number',
    'claim_notification', 'whatsapp_heartbeat_beat', 'whatsapp_register_blocked',
    'sync_cursor_status']) {
    assert.ok(src.includes(`'${rpc}'`), rpc);
  }
  assert.doesNotMatch(src, /SERVICE_ROLE|service_role_key|JWT_SECRET/);
  assert.doesNotMatch(src, /localStorage\.setItem\([^)]*(token|pin)/i);
  assert.match(src, /x-pdv-epoch/);
  assert.match(src, /\/api\/refresh/);
  assert.match(src, /\/api\/logout/);
});

console.log(`supabaseSync: ${n} testes ok`);
