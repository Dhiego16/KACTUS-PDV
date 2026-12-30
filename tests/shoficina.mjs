// Testes da importação do SHOficina (29/12/2026, filtro corrigido em
// 30/12/2026): SÓ clientes e OS de 01/01/2026 em diante, sem vendas e
// sem estoque/produtos — mesmo que o pacote traga produto ou registro
// antigo (defesa em profundidade). Dedupe de cliente, OS histórica
// sem caixa e idempotência continuam valendo.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const out = join(tmpdir(), 'kactus-shoficina-test.mjs');
buildSync({ entryPoints: ['src/shoficina.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const shof = await import(out + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const ordem = (legacyId, legacyCustomerId, entrada, extra = {}) => ({
  legacyId, legacyCustomerId, entrada, saida: '', pronto: '', previsto: '',
  situacao: 'Equipamento entregue reparado', aparelho: 'Celular', marca: 'Marca',
  modelo: 'Modelo', serie: '', defeito: 'Não liga', laudo: '', obsServico: '',
  parts: [], totalPecas: 0, totalMao: 0, totalOutros: 0, somaParts: 0, ...extra,
});

// Pacote "sujo" de propósito: produto, cliente antigo e OS antiga
// dentro — o front tem que ignorar tudo isso.
const pacote = {
  formato: 'kactus-pdv-shoficina-v1',
  geradoEm: '2026-12-30',
  origem: 'teste',
  clientes: [
    // Antigo, mas ligado a OS de 2026: entra.
    { legacyId: '1', name: 'Cliente Um', phone: '62999998888', cpf: '12345678901', createdAt: '2025-01-10' },
    // Duplicado do Um (telefone sem nono dígito), cadastrado em 2026: mescla.
    { legacyId: '2', name: 'Cliente Um (dup)', phone: '6299998888', cpf: '', createdAt: '2026-02-01' },
    // Sem data de cadastro e só com OS antiga: não entra.
    { legacyId: '3', name: 'Sem Telefone', phone: '', cpf: '', createdAt: '' },
    // Antigo e sem OS de 2026: não entra.
    { legacyId: '4', name: 'Cliente Antigo', phone: '62911112222', cpf: '', createdAt: '2024-05-01' },
    // Novo de 2026 sem nenhuma OS: entra (não se perde).
    { legacyId: '5', name: 'Cliente Novo Sem OS', phone: '62933334444', cpf: '', createdAt: '2026-12-01' },
  ],
  produtos: [
    { legacyId: '10', name: 'Tela X', group: 'Peças', cost: 50, price: 150, stock: 3, minStock: 1, barcode: '' },
    { legacyId: '11', name: 'Serviço genérico', group: '', cost: 0, price: 30, stock: 4867, minStock: 0, barcode: '' },
  ],
  ordens: [
    // OS antiga: ignorada, mesmo com cliente que entra por outra OS.
    ordem('6001', '2', '2025-03-01', {
      saida: '2025-03-03',
      parts: [{ legacyProductId: '10', name: 'Tela X', price: 150, qty: 1 }],
      totalPecas: 240, somaParts: 150,
    }),
    // OS de 2026 aguardando autorização recente: entra aberta.
    ordem('6002', '1', '2026-12-20', {
      situacao: 'Aguardando autorização do orçamento', defeito: 'Tela quebrada',
    }),
    // OS antiga aguardando: ignorada pelo filtro.
    ordem('6003', '3', '2025-01-15', {
      situacao: 'Aguardando autorização do orçamento', totalPecas: 100,
    }),
    // OS de 2026 entregue com peça: histórico com total preservado.
    ordem('6004', '1', '2026-03-01', {
      saida: '2026-03-03',
      parts: [{ legacyProductId: '10', name: 'Tela X', price: 150, qty: 1 }],
      totalPecas: 240, somaParts: 150,
    }),
    // OS de 2026 aguardando há muito tempo: entra arquivada.
    ordem('6005', '5', '2026-01-15', {
      situacao: 'Aguardando autorização do orçamento', totalPecas: 100,
    }),
  ],
};

const dbVazio = { customers: [], products: [], orders: [] };
const opts = { today: '2026-12-30', nowISO: '2026-12-30T12:00:00.000Z' };

t('pacote inválido é recusado; pacote sem lista de produtos é aceito', () => {
  assert.equal(shof.parseShofPacote({ formato: 'outro' }), null);
  assert.ok(shof.parseShofPacote(pacote));
  const semProdutos = { ...pacote };
  delete semProdutos.produtos;
  const lido = shof.parseShofPacote(semProdutos);
  assert.ok(lido);
  assert.deepEqual(lido.produtos, []);
});

t('filtro 2026: cliente antigo com OS nova e cliente novo sem OS entram; antigo sem OS nova fica fora', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  const nomes = r.customers.map((c) => c.name).sort();
  assert.deepEqual(nomes, ['Cliente Novo Sem OS', 'Cliente Um']);
  assert.equal(r.stats.clientesNovos, 2);
  assert.equal(r.stats.clientesMesclados, 1);
  // OS do cliente duplicado (6004 é do 1; a antiga 6001 nem entra).
  const os = r.orders.find((o) => o.legacyId === '6004');
  assert.equal(os.customerId, r.customers.find((c) => c.legacyId === '1').id);
});

t('filtro 2026: OS com entrada antes de 01/01/2026 é ignorada; no corte entra', () => {
  const p = {
    ...pacote,
    clientes: [{ legacyId: '9', name: 'Do Corte', phone: '', cpf: '', createdAt: '2020-01-01' }],
    produtos: [],
    ordens: [
      ordem('7001', '9', '2025-12-31'),
      ordem('7002', '9', '2026-01-01'),
      ordem('7003', '9', ''), // sem entrada legível: não prova ser de 2026
    ],
  };
  const r = shof.mergeShofImport(dbVazio, p, opts);
  assert.deepEqual(r.orders.map((o) => o.legacyId), ['7002']);
  // Cliente antigo entra ligado à OS do corte.
  assert.equal(r.customers.length, 1);
  assert.equal(r.orders[0].customerId, r.customers[0].id);
});

t('produto do pacote é ignorado sempre: não cria, não atualiza, não mexe em estoque', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  assert.deepEqual(r.products, []);
  assert.equal(r.stats.produtosNovos, 0);
  assert.equal(r.stats.produtosAtualizados, 0);
  assert.deepEqual(r.stats.estoqueSuspeito, []);

  const db = {
    customers: [],
    products: [{ id: 'p1', name: 'Tela X', category: 'peca', cost: 40, price: 140, stock: 7, minStock: 1, barcode: '', legacyId: '10' }],
    orders: [],
  };
  const r2 = shof.mergeShofImport(db, pacote, opts);
  assert.equal(r2.products.length, 1);
  assert.equal(r2.products[0].price, 140);
  assert.equal(r2.products[0].stock, 7);
  // A peça da OS liga no produto que já existe no PDV.
  const os = r2.orders.find((o) => o.legacyId === '6004');
  assert.equal(os.parts[0].productId, 'p1');
});

t('OS entregue de 2026 vira histórico pago com total preservado, sem venda', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  const os = r.orders.find((o) => o.legacyId === '6004');
  assert.equal(os.status, 'Entregue');
  assert.equal(os.paid, true);
  assert.equal(os.number, 6004);
  assert.equal(os.legacyNumber, 6004);
  assert.equal(os.deliveredAt, '2026-03-03T12:00:00');
  const total = os.parts.reduce((a, p) => a + p.price * p.qty, 0);
  assert.equal(total, 240);
  assert.equal(os.laborCost, 0);
  assert.ok(!('sales' in r) && !('cashSessions' in r));
});

t('aguardando recente entra aberta; aguardando antiga de 2026 entra arquivada', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  assert.equal(r.orders.find((o) => o.legacyId === '6002').status, 'Aguard. aprovação');
  const arquivada = r.orders.find((o) => o.legacyId === '6005');
  assert.equal(arquivada.status, 'Entregue');
  assert.match(arquivada.internalNotes, /arquivada/);
  assert.equal(r.stats.osAbertasRecentes, 1);
  assert.equal(r.stats.osArquivadas, 1);
  assert.equal(r.stats.osNovas, 3);
});

t('reimportar o mesmo pacote não duplica nem conta como novo', () => {
  const r1 = shof.mergeShofImport(dbVazio, pacote, opts);
  const r2 = shof.mergeShofImport(r1, pacote, opts);
  assert.equal(r2.customers.length, r1.customers.length);
  assert.equal(r2.products.length, r1.products.length);
  assert.equal(r2.orders.length, r1.orders.length);
  assert.equal(r2.stats.clientesNovos, 0);
  assert.equal(r2.stats.produtosNovos, 0);
  assert.equal(r2.stats.osNovas, 0);
  assert.equal(r2.stats.osAtualizadas, 0);
});

t('cliente que já existe no PDV casa por telefone sem duplicar', () => {
  const db = {
    customers: [{ id: 'c1', name: 'Cliente Um', phone: '62999998888', cpf: '', createdAt: '2026-01-01' }],
    products: [],
    orders: [],
  };
  const r = shof.mergeShofImport(db, pacote, opts);
  assert.equal(r.customers.filter((c) => c.name.startsWith('Cliente Um')).length, 1);
  assert.equal(r.customers.find((c) => c.id === 'c1').legacyId, '1');
});


t('venda de aparelho de 2026 entra como histórico seminovo sem caixa; antiga e duplicada conferem', () => {
  const p = {
    formato: 'kactus-pdv-shoficina-v1', geradoEm: '2026-12-30', origem: 'teste',
    clientes: [{ legacyId: '1', name: 'Cliente Um', phone: '62999998888', cpf: '', createdAt: '2024-01-01' }],
    produtos: [], ordens: [],
    aparelhos: [
      { legacyId: '100:1', legacyVendaId: '100', legacyCustomerId: '1', data: '2025-12-31', descricao: 'APARELHO A21S 64GB', imei: '111111111111111', imeiStatus: 'ok', valor: 499 },
      { legacyId: '101:2', legacyVendaId: '101', legacyCustomerId: '1', data: '2026-12-27', descricao: 'APARELHO A21S COR:PRETO 64GB', imei: '222222222222222', imeiStatus: 'ok', valor: 499 },
      { legacyId: '102:3', legacyVendaId: '102', legacyCustomerId: '1', data: '2026-12-28', descricao: 'APARELHO IP 14 128GB', imei: '222222222222222', imeiStatus: 'ok', valor: 2300 },
      { legacyId: '103:4', legacyVendaId: '103', legacyCustomerId: '1', data: '2026-12-29', descricao: 'MOTO E7 64GB', imei: '', imeiStatus: 'sem', valor: 450 },
    ],
  };
  const r = shof.mergeShofImport(dbVazio, p, opts);
  assert.equal(r.deviceSales.length, 3);
  assert.equal(r.stats.aparelhosNovos, 3);
  assert.equal(r.stats.aparelhosConferir, 2);
  const a = r.deviceSales.find((d) => d.legacyId === '101:2');
  assert.equal(a.imei, '222222222222222');
  assert.equal(a.condition, 'seminovo');
  assert.equal(a.warrantyMonths, 3);
  assert.equal(a.paymentMethod, 'Não informado');
  assert.equal(a.saleId, null);
  assert.equal(a.customerName, 'Cliente Um');
  const dup = r.deviceSales.find((d) => d.legacyId === '102:3');
  assert.equal(dup.imei, '');
  assert.match(dup.reviewNote, /repetido/);
  assert.equal(dup.deviceBrand, 'Apple');
  assert.ok(r.nextDeviceSaleNumber > Math.max(...r.deviceSales.map((d) => d.number)));
  const r2 = shof.mergeShofImport(r, p, opts);
  assert.equal(r2.deviceSales.length, 3);
  assert.equal(r2.stats.aparelhosNovos, 0);
});

console.log(`\n${n} testes do SHOficina verdes.`);
