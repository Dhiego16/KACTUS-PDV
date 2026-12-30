// Testes da venda de aparelhos (30/12/2026): coleção deviceSales,
// contador nextDeviceSaleNumber (começa em 1), IMEI único (só dígitos),
// normalize de backup antigo, backup roundtrip, sync (diff/docs),
// mapeamento Supabase, limpeza total e regras do Firestore (rollback).
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const bundle = (entry, name) => {
  const out = join(tmpdir(), name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return import(out + '?v=' + Date.now());
};
const store = await bundle('src/store.ts', 'kactus-store-device-test.mjs');
const cloud = await bundle('src/cloudSync.ts', 'kactus-cloud-device-test.mjs');
const supa = await bundle('src/cloudSupabase.ts', 'kactus-supa-device-test.mjs');
const snap = await bundle('src/localSnapshot.ts', 'kactus-snap-device-test.mjs');

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const mkSale = (over = {}) => ({
  id: 'ds1',
  number: 1,
  customerId: 'c1',
  customerName: 'Maria Silva',
  customerPhone: '(62) 99999-0000',
  customerCpf: '123.456.789-09',
  deviceBrand: 'Samsung',
  deviceModel: 'Galaxy A15',
  imei: '351234567890123',
  condition: 'seminovo',
  price: 899.9,
  paymentMethod: 'Pix',
  warrantyMonths: 3,
  cashier: 'Atendente',
  createdAt: '2026-12-30T15:00:00.000Z',
  saleId: 'sale1',
  ...over,
});

t('seed: deviceSales vazio e contador começando em 1', () => {
  const seed = store.seedDB();
  assert.deepEqual(seed.deviceSales, []);
  assert.equal(seed.nextDeviceSaleNumber, 1);
  assert.ok(cloud.COLLECTIONS.includes('deviceSales'));
});

t('backup antigo sem deviceSales/contador carrega com padrões', () => {
  const old = store.seedDB();
  delete old.deviceSales;
  delete old.nextDeviceSaleNumber;
  const db = store.normalizeDB(JSON.parse(JSON.stringify(old)));
  assert.deepEqual(db.deviceSales, []);
  assert.equal(db.nextDeviceSaleNumber, 1);
});

t('normalize completa padrões e descarta registro sem id', () => {
  const db = store.normalizeDB({
    ...store.seedDB(),
    deviceSales: [
      mkSale(),
      { id: 'ds2', number: 2, imei: ' 359999999999999 ', condition: 'usado', customerCpf: '  ' },
      { number: 3, imei: '350000000000000' },
      null,
    ],
    nextDeviceSaleNumber: 2,
  });
  assert.equal(db.deviceSales.length, 2);
  assert.deepEqual(db.deviceSales[0], mkSale());
  const d2 = db.deviceSales[1];
  assert.equal(d2.imei, '359999999999999');
  assert.equal(d2.condition, 'novo'); // valor fora do contrato cai em novo
  assert.equal(d2.warrantyMonths, 3); // garantia padrão da loja
  assert.equal(d2.price, 0);
  assert.equal(d2.saleId, null);
  assert.ok(!('customerCpf' in d2)); // CPF vazio não fica guardado
  // Contador nunca abaixo do maior número usado (backup atrasado).
  assert.equal(db.nextDeviceSaleNumber, 3);
});

t('IMEI duplicado: comparação só de dígitos, exceptId e vazio', () => {
  const list = [mkSale(), mkSale({ id: 'ds2', number: 2, imei: '359999999999999' })];
  assert.equal(store.imeiDigits('35 123456-789012.3'), '351234567890123');
  assert.equal(store.findDeviceSaleByImei(list, '35 123456 789012 3')?.id, 'ds1');
  assert.equal(store.findDeviceSaleByImei(list, '351234567890123', 'ds1'), undefined);
  assert.equal(store.findDeviceSaleByImei(list, '350000000000000'), undefined);
  assert.equal(store.findDeviceSaleByImei(list, ''), undefined);
  assert.equal(store.findDeviceSaleByImei(list, 'sem numero'), undefined);
});

t('backup roundtrip: JSON do DB volta igual (coleção + contador)', () => {
  const db = store.normalizeDB({
    ...store.seedDB(),
    deviceSales: [mkSale(), mkSale({ id: 'ds2', number: 2, imei: '359999999999999', saleId: null, customerCpf: undefined })],
    nextDeviceSaleNumber: 3,
  });
  const back = store.normalizeDB(JSON.parse(JSON.stringify(db)));
  assert.deepEqual(back.deviceSales, db.deviceSales);
  assert.equal(back.nextDeviceSaleNumber, 3);
});

t('diff: venda nova sobe como upsert; contador sozinho não entra no diff', () => {
  const prev = store.seedDB();
  const next = { ...prev, deviceSales: [mkSale()], nextDeviceSaleNumber: 2 };
  const d = cloud.diffDB(prev, next);
  assert.equal(d.upserts.length, 1);
  assert.equal(d.upserts[0].collection, 'deviceSales');
  assert.equal(d.upserts[0].id, 'ds1');
  assert.equal(d.upserts[0].data.imei, '351234567890123');
  const soContador = cloud.diffDB(prev, { ...prev, nextDeviceSaleNumber: 5 });
  assert.ok(cloud.diffIsEmpty(soContador));
});

t('docs roundtrip: coleção e contador nos meta/counters', () => {
  const db = { ...store.seedDB(), deviceSales: [mkSale()], nextDeviceSaleNumber: 7, dataEpoch: 2 };
  const docs = cloud.dbToDocs(db);
  assert.equal(docs.counters.nextDeviceSaleNumber, 7);
  assert.equal(docs.collections.deviceSales.ds1.number, 1);
  const back = cloud.docsToDb(docs);
  assert.deepEqual(back.deviceSales, [mkSale()]);
  assert.equal(back.nextDeviceSaleNumber, 7);
});

t('applyRemoteDB fica com o maior contador; clearedDB zera coleção e contador', () => {
  const local = { ...store.seedDB(), nextDeviceSaleNumber: 9 };
  const remote = { ...store.seedDB(), nextDeviceSaleNumber: 4 };
  assert.equal(cloud.applyRemoteDB(local, remote).nextDeviceSaleNumber, 9);
  const cleared = cloud.clearedDB(
    { ...store.seedDB(), deviceSales: [mkSale()], nextDeviceSaleNumber: 9 },
    3,
  );
  assert.deepEqual(cleared.deviceSales, []);
  assert.equal(cleared.nextDeviceSaleNumber, 1);
  assert.equal(cleared.dataEpoch, 3);
});

t('mapeamento Supabase doc<->linha (device_sales) e contador', () => {
  assert.equal(supa.TABLE_BY_COLLECTION.deviceSales, 'device_sales');
  assert.equal(supa.COLLECTION_BY_TABLE.device_sales, 'deviceSales');
  const doc = { ...mkSale(), dataEpoch: 2 };
  const row = supa.docToRow('deviceSales', 'ds1', doc, 2);
  assert.equal(row.number, 1);
  assert.equal(row.customer_id, 'c1');
  assert.equal(row.customer_cpf, '123.456.789-09');
  assert.equal(row.device_brand, 'Samsung');
  assert.equal(row.condition, 'seminovo');
  assert.equal(row.price, 899.9);
  assert.equal(row.warranty_months, 3);
  assert.equal(row.sale_id, 'sale1');
  assert.equal(row.data_epoch, 2);
  assert.ok(!('imei_digits' in row)); // coluna gerada nunca sobe
  const back = supa.rowToDoc('deviceSales', { ...row, imei_digits: '351234567890123', updated_at: 'x' });
  assert.deepEqual(back, mkSale());
  // Sem CPF/venda no caixa: null na linha, ausente/null no doc.
  const row2 = supa.docToRow('deviceSales', 'ds2', mkSale({ id: 'ds2', customerCpf: undefined, saleId: null }), 0);
  assert.equal(row2.customer_cpf, null);
  assert.equal(row2.sale_id, null);
  const counters = supa.rowToCounters({ next_order_number: 1002, next_sale_number: 5006, next_device_sale_number: 4, data_epoch: 2 });
  assert.equal(counters.nextDeviceSaleNumber, 4);
  // Linha de counters antiga (antes da migração) não quebra: começa em 1.
  assert.equal(supa.rowToCounters({ data_epoch: 0 }).nextDeviceSaleNumber, 1);
});

t('erro de IMEI duplicado do banco vira mensagem honesta', () => {
  const msg = cloud.describeSyncError(
    { code: '23505', message: 'duplicate key value violates unique constraint "device_sales_imei_digits_uidx"' },
    'escrita na nuvem',
  );
  assert.match(msg, /IMEI já tem uma venda de aparelho/);
});

t('backup local conta deviceSales e não quebra com DB antigo', () => {
  const db = { ...store.seedDB(), deviceSales: [mkSale()] };
  assert.equal(snap.snapshotRecordCount(db), snap.snapshotRecordCount(store.seedDB()) + 1);
  const old = store.seedDB();
  delete old.deviceSales;
  assert.equal(typeof snap.snapshotRecordCount(old), 'number');
});

t('reset e regras do Firestore incluem deviceSales', () => {
  const reset = readFileSync('api/reset-data.ts', 'utf8');
  assert.match(reset, /'deviceSales',\n\] as const;/);
  assert.match(reset, /device_sales: 'deviceSales'/);
  assert.match(reset, /nextDeviceSaleNumber: 1/);
  const rules = readFileSync('firestore.rules', 'utf8');
  assert.match(rules, /match \/deviceSales\/\{id\}/);
  assert.match(rules, /allow create, update: if isAdminOrCaixa\(\) && epochOk\(\);/);
});

console.log(`\n${n} testes de venda de aparelhos passaram.`);
