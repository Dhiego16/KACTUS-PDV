// Excluir OS só o Dono (pedido do Dhiego em 02/01/2027): permissão,
// bloqueio por venda/conta a receber, confirmação com número/cliente/
// sem volta/aviso SHOficina, aviso pendente descartado junto, contador
// não abaixa e o delete sincroniza sem ressuscitar (tombstone).
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const out = join(tmpdir(), 'kactus-order-delete-test.mjs');
buildSync({ entryPoints: ['src/orderDelete.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const { canDeleteOrderRole, orderDeleteBlocker, orderDeleteConfirmText, deleteOrderFromDb } = await import(out + '?v=' + Date.now());

const outSync = join(tmpdir(), 'kactus-order-delete-sync-test.mjs');
buildSync({ entryPoints: ['src/cloudSync.ts'], bundle: true, format: 'esm', platform: 'node', outfile: outSync });
const sync = await import(outSync + '?v=' + Date.now());
const outSupa = join(tmpdir(), 'kactus-order-delete-supa-test.mjs');
buildSync({ entryPoints: ['src/cloudSupabase.ts'], bundle: true, format: 'esm', platform: 'node', outfile: outSupa });
const supa = await import(outSupa + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const order = (extra = {}) => ({ id: 'os1', number: 10544, customerId: 'c1', ...extra });
const baseDb = () => ({
  orders: [order(), order({ id: 'os2', number: 10545 })],
  sales: [], receivables: [],
  notifications: [
    { id: 'n1', orderId: 'os1', orderNumber: 10544, status: 'pendente', claimBy: 'pc1' },
    { id: 'n2', orderId: 'os1', orderNumber: 10544, status: 'enviado' },
    { id: 'n3', orderId: 'os2', orderNumber: 10545, status: 'pendente' },
  ],
  nextOrderNumber: 10546,
});

t('só o Dono pode excluir: atendente e técnico não', () => {
  assert.equal(canDeleteOrderRole('admin'), true);
  assert.equal(canDeleteOrderRole('caixa'), false);
  assert.equal(canDeleteOrderRole('tecnico'), false);
});

t('venda ligada bloqueia (orderId, orderIds e item)', () => {
  for (const sale of [
    { id: 's1', number: 5001, orderId: 'os1', orderIds: [], items: [] },
    { id: 's1', number: 5001, orderId: null, orderIds: ['os1'], items: [] },
    { id: 's1', number: 5001, orderId: null, orderIds: [], items: [{ orderId: 'os1' }] },
  ]) {
    const db = baseDb(); db.sales = [sale];
    assert.match(orderDeleteBlocker(db, order()), /venda #5001/);
  }
});

t('conta a receber ligada bloqueia; cancelada não', () => {
  const db = baseDb();
  db.receivables = [{ id: 'r1', sourceType: 'os', sourceId: 'os1', status: 'aberta' }];
  assert.match(orderDeleteBlocker(db, order()), /conta a receber/);
  db.receivables[0].status = 'cancelada';
  assert.equal(orderDeleteBlocker(db, order()), null);
});

t('confirmação diz número, cliente, sem volta e buraco na sequência', () => {
  const txt = orderDeleteConfirmText(order(), 'Maria Silva');
  assert.match(txt, /OS #10544 de Maria Silva/);
  assert.match(txt, /não tem volta/);
  assert.match(txt, /buraco na sequência/);
  assert.doesNotMatch(txt, /SHOficina/);
});

t('OS do SHOficina avisa que a sincronização pode trazer de volta', () => {
  const txt = orderDeleteConfirmText(order({ legacyId: '123' }), 'Maria Silva');
  assert.match(txt, /veio do SHOficina/);
  assert.match(txt, /pode trazer de volta/);
});

t('exclui, descarta aviso pendente, mantém enviado e contador não abaixa', () => {
  const db = baseDb();
  assert.equal(deleteOrderFromDb(db, 'os1'), true);
  assert.deepEqual(db.orders.map((o) => o.id), ['os2']);
  assert.equal(db.notifications.find((x) => x.id === 'n1').status, 'descartado');
  assert.equal(db.notifications.find((x) => x.id === 'n1').claimBy, undefined);
  assert.equal(db.notifications.find((x) => x.id === 'n2').status, 'enviado');
  assert.equal(db.notifications.find((x) => x.id === 'n3').status, 'pendente');
  assert.equal(db.nextOrderNumber, 10546);
  assert.equal(deleteOrderFromDb(db, 'os1'), false);
});

t('delete vira tombstone no diff e não ressuscita no outro aparelho', () => {
  const antes = { ...baseDb(), users: [], customers: [], products: [], subscriptions: [], deviceSales: [], commissionRules: [], expenses: [], cashSessions: [], compatibilities: [], panelCredits: 0, settings: {}, nextSaleNumber: 5001, nextDeviceSaleNumber: 1, dataEpoch: 0 };
  const depois = structuredClone(antes);
  deleteOrderFromDb(depois, 'os1');
  const diff = sync.diffDB(antes, depois);
  assert.ok(diff.deletes.some((d) => d.collection === 'orders' && d.id === 'os1'), 'diff leva o delete da OS');
  const outro = { orders: { os1: { id: 'os1' }, os2: { id: 'os2' } } };
  const aplicado = supa.applySyncChanges(outro, [{ collection: 'orders', id: 'os1', op: 'delete' }]);
  assert.deepEqual(Object.keys(aplicado.orders), ['os2']);
});

t('servidor: migration barra não-Dono, vínculo e registra auditoria', () => {
  const sql = readFileSync('supabase/migrations/20270102000005_excluir_os_dono.sql', 'utf8');
  assert.match(sql, /admin_delete on public\.orders/);
  assert.match(sql, /only_admin: excluir OS/);
  assert.match(sql, /nfse_invoices/);
  assert.match(sql, /receivables/);
  assert.match(sql, /audit_log/);
  assert.match(sql, /order_deleted/);
});

t('tela: botão só para o Dono, com confirmação e conferência de nota', () => {
  const ui = readFileSync('src/components/Orders.tsx', 'utf8');
  assert.match(ui, /canDeleteOrderRole\(user\.role\) && \(/);
  assert.match(ui, /Excluir OS/);
  assert.match(ui, /nfseOrderState\(order\.id\)/);
  assert.match(ui, /confirmPopup\(orderDeleteConfirmText/);
});

console.log(`\n${n} testes de exclusão de OS verdes`);
