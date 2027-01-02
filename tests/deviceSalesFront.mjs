// Venda de aparelhos — front (30/12/2026, desenho aprovado pelo dono):
// aba Venda de aparelho (dono/atendente), cliente digitando, IMEI de 15
// dígitos com trava de duplicado, novo/seminovo, valor/pagamento,
// garantia editável, venda no caixa junto, documento A4 em 2 vias
// com termo completo e reimpressão pela busca.
// Roda com: node tests/deviceSalesFront.mjs
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const outDir = join(tmpdir(), 'kactus-device-sales-front-test');
mkdirSync(outDir, { recursive: true });
buildSync({
  entryPoints: ['src/components/DeviceSales.tsx', 'src/components/PrintDoc.tsx'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outdir: outDir,
});
const ds = await import(join(outDir, 'DeviceSales.js') + '?v=' + Date.now());
const printDoc = await import(join(outDir, 'PrintDoc.js') + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const IMEI = '351234567890123';
const baseForm = {
  customerId: 'c1', newName: '', newPhone: '', cpf: '',
  brand: 'Samsung', model: 'Galaxy A14', imei: IMEI,
  price: 899.9, paymentMethod: 'Pix', received: 0, warrantyMonths: 3,
};

t('IMEI aceita formatado e guarda só dígitos', () => {
  assert.equal(ds.normalizeImei('35 123456 789012 3'), IMEI);
  assert.equal(ds.normalizeImei('35.123456-789012/3'), IMEI);
  assert.equal(ds.normalizeImei(''), '');
});

t('validação: formulário certo passa (cliente da base e cliente novo)', () => {
  assert.equal(ds.validateDeviceSaleForm(baseForm), null);
  assert.equal(ds.validateDeviceSaleForm({
    ...baseForm, customerId: '__new__', newName: 'Maria', newPhone: '62999990000',
    cpf: '529.982.247-25', imei: '35 123456 789012 3',
  }), null);
});

t('validação barra cliente/modelo/IMEI/valor/garantia errados', () => {
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, customerId: '' }), /cliente/);
  assert.match(
    ds.validateDeviceSaleForm({ ...baseForm, customerId: '__new__', newName: 'Maria', newPhone: '' }),
    /nome e telefone/,
  );
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, model: '  ' }), /modelo/);
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, imei: '35123456789012' }), /15 dígitos \(você digitou 14\)/);
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, imei: '' }), /15 dígitos/);
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, price: 0 }), /valor/);
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, cpf: '123' }), /CPF\/CNPJ inválido/);
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, warrantyMonths: -1 }), /Garantia/);
  assert.match(ds.validateDeviceSaleForm({ ...baseForm, warrantyMonths: 2.5 }), /Garantia/);
  assert.equal(ds.validateDeviceSaleForm({ ...baseForm, warrantyMonths: 0 }), null);
  assert.equal(ds.validateDeviceSaleForm({ ...baseForm, warrantyMonths: 12 }), null);
});

t('dinheiro recebido menor que o valor barra; troco fecha', () => {
  assert.match(
    ds.validateDeviceSaleForm({ ...baseForm, paymentMethod: 'Dinheiro', received: 800 }),
    /menor que o valor/,
  );
  assert.equal(
    ds.validateDeviceSaleForm({ ...baseForm, paymentMethod: 'Dinheiro', received: 900 }),
    null,
  );
});

const existing = [{
  id: 'd1', number: 7, customerId: 'c1', customerName: 'José Ivanilson',
  customerPhone: '62999990001', deviceBrand: 'Samsung', deviceModel: 'Galaxy A14',
  imei: IMEI, condition: 'seminovo', price: 899.9, paymentMethod: 'Pix',
  warrantyMonths: 3, cashier: 'Atendente', createdAt: '2026-12-30T15:00:00.000Z',
  saleId: 's1',
}, {
  id: 'd2', number: 8, customerId: 'c2', customerName: 'Maria Souza',
  customerPhone: '62988880003', deviceBrand: 'Apple', deviceModel: 'iPhone 11',
  imei: '359876543210987', condition: 'novo', price: 2499, paymentMethod: 'Dinheiro',
  warrantyMonths: 12, cashier: 'Dono', createdAt: '2026-12-29T15:00:00.000Z',
  saleId: 's2',
}];

t('IMEI duplicado é achado mesmo formatado, com aviso claro', () => {
  const hit = ds.findDeviceSaleByImei(existing, '35 123456 789012 3');
  assert.equal(hit.id, 'd1');
  assert.match(ds.duplicateImeiMessage(hit), /já foi vendido na venda de aparelho #7/);
  assert.match(ds.duplicateImeiMessage(hit), /José Ivanilson/);
  assert.equal(ds.findDeviceSaleByImei(existing, '350000000000000'), undefined);
  assert.equal(ds.findDeviceSaleByImei(existing, ''), undefined);
});

t('registros: venda do aparelho + venda no caixa amarradas', () => {
  const { deviceSale, sale } = ds.buildDeviceSaleRecords({
    deviceSaleId: 'd9', deviceSaleNumber: 9, saleId: 's9', saleNumber: 5009,
    customerId: 'c1', customerName: 'José Ivanilson', customerPhone: '62999990001',
    customerCpf: '52998224725', deviceBrand: 'Samsung', deviceModel: 'Galaxy A14',
    imei: '35 123456 789012 3', condition: 'seminovo', price: 899.9,
    paymentMethod: 'Dinheiro', received: 900, warrantyMonths: 3,
    cashier: 'Atendente', createdAt: '2026-12-30T15:00:00.000Z',
  });
  assert.equal(deviceSale.imei, IMEI);
  assert.equal(deviceSale.customerCpf, '529.982.247-25');
  assert.equal(deviceSale.saleId, 's9');
  assert.equal(deviceSale.condition, 'seminovo');
  assert.equal(deviceSale.warrantyMonths, 3);
  assert.equal(sale.number, 5009);
  assert.equal(sale.total, 899.9);
  assert.equal(sale.subtotal, 899.9);
  assert.equal(sale.discount, 0);
  assert.equal(sale.paymentMethod, 'Dinheiro');
  assert.equal(sale.customerId, 'c1');
  assert.equal(sale.cashier, 'Atendente');
  assert.equal(sale.orderId, null);
  assert.deepEqual(sale.orderIds, []);
  assert.equal(sale.items.length, 1);
  assert.equal(sale.items[0].name, `Aparelho Samsung Galaxy A14 IMEI ${IMEI}`);
  assert.equal(sale.items[0].price, 899.9);
  assert.equal(sale.items[0].productId, null);
  assert.ok(Math.abs(sale.change - 0.1) < 1e-9);
});

t('sem CPF não inventa CPF; Pix não gera troco', () => {
  const { deviceSale, sale } = ds.buildDeviceSaleRecords({
    deviceSaleId: 'd10', deviceSaleNumber: 10, saleId: 's10', saleNumber: 5010,
    customerId: 'c2', customerName: 'Maria Souza', customerPhone: '62988880003',
    deviceBrand: '', deviceModel: 'iPhone 11', imei: '359876543210987',
    condition: 'novo', price: 2499, paymentMethod: 'Pix', received: 0,
    warrantyMonths: 12, cashier: 'Dono', createdAt: '2026-12-30T15:00:00.000Z',
  });
  assert.equal(deviceSale.customerCpf, undefined);
  assert.equal(sale.change, 0);
  assert.equal(sale.items[0].name, 'Aparelho iPhone 11 IMEI 359876543210987');
});

t('busca de venda antiga: cliente, telefone, IMEI, modelo e número', () => {
  assert.deepEqual(ds.searchDeviceSales(existing, ''), []);
  assert.deepEqual(ds.searchDeviceSales(existing, 'jose').map((s) => s.id), ['d1']);
  assert.deepEqual(ds.searchDeviceSales(existing, '99990001').map((s) => s.id), ['d1']);
  assert.deepEqual(ds.searchDeviceSales(existing, '7890123').map((s) => s.id), ['d1']);
  assert.deepEqual(ds.searchDeviceSales(existing, 'iphone').map((s) => s.id), ['d2']);
  assert.deepEqual(ds.searchDeviceSales(existing, 'seminovo').map((s) => s.id), ['d1']);
  assert.deepEqual(ds.searchDeviceSales(existing, '8').map((s) => s.id), ['d2']);
  assert.deepEqual(ds.searchDeviceSales(existing, 'ninguem'), []);
});

t('termo seminovo 3 meses: prazo com ano, ressalva e perda de garantia', () => {
  const lines = printDoc.deviceWarrantyTermLines({
    condition: 'seminovo', warrantyMonths: 3, createdAt: '2026-12-30T15:00:00.000Z',
  });
  const all = lines.join('\n');
  assert.match(all, /Garantia da loja de 3 meses/);
  assert.match(all, /válida até 30\/03\/2027/);
  assert.match(all, /Aparelho seminovo/);
  assert.match(all, /marcas de uso/i);
  assert.match(all, /Perde a garantia em caso de queda ou dano físico, tela trincada/);
  assert.match(all, /líquido ou oxidação/);
  assert.match(all, /abertura ou reparo do aparelho por terceiros/);
  assert.match(all, /Bateria: perde a garantia se molhar ou inchar/);
  assert.match(all, /traga o aparelho e este documento/);
});

t('termo novo sem ressalva de seminovo; 1 mês no singular; 0 sem garantia', () => {
  const novo = printDoc.deviceWarrantyTermLines({
    condition: 'novo', warrantyMonths: 12, createdAt: '2026-12-30T15:00:00.000Z',
  }).join('\n');
  assert.doesNotMatch(novo, /Aparelho seminovo/);
  assert.match(novo, /12 meses/);
  const um = printDoc.deviceWarrantyTermLines({
    condition: 'novo', warrantyMonths: 1, createdAt: '2026-12-30T15:00:00.000Z',
  }).join('\n');
  assert.match(um, /de 1 mês a partir/);
  const zero = printDoc.deviceWarrantyTermLines({
    condition: 'seminovo', warrantyMonths: 0, createdAt: '2026-12-30T15:00:00.000Z',
  }).join('\n');
  assert.match(zero, /vendido sem garantia da loja/);
});

t('aba Venda de aparelho: dono e atendente veem, técnico não; tela ligada', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(readFileSync('src/menuNav.ts', 'utf8'), /\{ id: 'devices', label: 'Venda de aparelho', short: 'Aparelho', roles: \['caixa'\], group: 'atendimento' \}/); // Dono sem Venda de aparelho (02/01/2027)
  assert.match(app, /import\('\.\/components\/DeviceSales'\)/);
  assert.match(app, /tab === 'devices' && <DeviceSales/);
  // Barrinha: nome curto 'Aparelho', completo na dica (menuNav).
});

t('tela: cliente digitando, lista limpa, reimprimir, salvamento único', () => {
  const src = readFileSync('src/components/DeviceSales.tsx', 'utf8');
  assert.match(src, /searchCustomers\(assistance, customerQuery\)/);
  assert.match(src, /assistanceCustomers\(db\)/);
  assert.match(src, /Adicionar novo cliente/);
  assert.match(src, /Ver vendas de aparelhos/);
  assert.match(src, /Reimprimir documento/);
  assert.match(src, /Nova venda de aparelho/);
  assert.match(src, /Salvar venda de aparelho/);
  assert.match(src, /Confirmar venda de aparelho/);
  // Uma atualização só: aparelho + caixa + contadores juntos.
  const updateBlock = src.slice(src.indexOf('update((d) => {'));
  assert.match(updateBlock, /d\.deviceSales\.push\(records\.deviceSale\)/);
  assert.match(updateBlock, /d\.sales\.push\(records\.sale\)/);
  assert.match(updateBlock, /d\.nextDeviceSaleNumber = deviceSaleNumber \+ 1/);
  assert.match(updateBlock, /d\.nextSaleNumber = Math\.max/);
  assert.equal((src.match(/update\(\(d\) => \{/g) || []).length, 1);
  // Duplicado barra antes de salvar e de novo dentro da atualização.
  assert.match(src, /findDeviceSaleByImei\(db\.deviceSales/);
  assert.match(updateBlock, /findDeviceSaleByImei\(d\.deviceSales, imeiDigits\)/);
  // Documento A4 na impressora designada da folha A4 (kind os).
  assert.match(src, /deviceSale=\{printLive\}/);
  assert.match(src, /kind="os"/);
  assert.match(src, /allowedFormats=\{\[OS_PRINT_FORMAT\]\}/);
  // Sem emoji em botão.
  assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
});

t('documento A4: 2 vias rotuladas, assinaturas, IMEI, CPF, garantia', () => {
  const src = readFileSync('src/components/PrintDoc.tsx', 'utf8');
  assert.match(src, /deviceSale \? 'a4'/);
  assert.match(src, /<DeviceSaleA4/);
  const doc = src.slice(src.indexOf('function DeviceSaleA4'), src.indexOf('Modal de imprimir'));
  assert.match(doc, /Venda de aparelho/);
  assert.match(doc, /os-via-label">\{via\}/);
  assert.match(doc, /deviceSale\.customerCpf/);
  assert.match(doc, /deviceSale\.imei/);
  assert.match(doc, /deviceSale\.paymentMethod/);
  assert.match(doc, /brl\(deviceSale\.price\)/);
  assert.match(doc, /Termo de garantia/);
  assert.match(doc, /deviceWarrantyTermLines\(deviceSale\)/);
  assert.match(doc, /Assinatura do cliente/);
  assert.match(doc, /fmtDateTimeFull\(deviceSale\.createdAt\)/);
  assert.match(doc, /válida até \$\{fmtDate\(until\)\}/);
});

console.log(`\ndeviceSalesFront: ${n} testes ok`);
