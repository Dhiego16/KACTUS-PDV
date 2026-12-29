// Testes da importação do SHOficina (29/12/2026): dedupe de cliente,
// estoque suspeito, OS histórica sem caixa e idempotência.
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

const pacote = {
  formato: 'kactus-pdv-shoficina-v1',
  geradoEm: '2026-12-29',
  origem: 'teste',
  clientes: [
    { legacyId: '1', name: 'Cliente Um', phone: '62999998888', cpf: '12345678901', createdAt: '2025-01-10' },
    // Mesmo telefone sem o nono dígito: mescla, não duplica.
    { legacyId: '2', name: 'Cliente Um (dup)', phone: '6299998888', cpf: '', createdAt: '2025-02-01' },
    { legacyId: '3', name: 'Sem Telefone', phone: '', cpf: '', createdAt: '' },
  ],
  produtos: [
    { legacyId: '10', name: 'Tela X', group: 'Peças', cost: 50, price: 150, stock: 3, minStock: 1, barcode: '' },
    { legacyId: '11', name: 'Serviço genérico', group: '', cost: 0, price: 30, stock: 4867, minStock: 0, barcode: '' },
    { legacyId: '12', name: 'Item negativo', group: '', cost: 5, price: 20, stock: -2, minStock: 0, barcode: '' },
  ],
  ordens: [
    {
      legacyId: '6001', legacyCustomerId: '2', entrada: '2025-03-01', saida: '2025-03-03',
      pronto: '', previsto: '', situacao: 'Equipamento entregue reparado',
      aparelho: 'Celular', marca: 'Marca', modelo: 'Modelo', serie: '', defeito: 'Não liga',
      laudo: '', obsServico: '',
      parts: [{ legacyProductId: '10', name: 'Tela X', price: 150, qty: 1 }],
      totalPecas: 240, totalMao: 0, totalOutros: 0, somaParts: 150,
    },
    {
      legacyId: '6002', legacyCustomerId: '1', entrada: '2026-12-20', saida: '',
      pronto: '', previsto: '', situacao: 'Aguardando autorização do orçamento',
      aparelho: '', marca: 'Marca', modelo: 'Outro', serie: '', defeito: 'Tela quebrada',
      laudo: '', obsServico: '', parts: [], totalPecas: 0, totalMao: 0, totalOutros: 0, somaParts: 0,
    },
    {
      legacyId: '6003', legacyCustomerId: '3', entrada: '2025-01-15', saida: '',
      pronto: '', previsto: '', situacao: 'Aguardando autorização do orçamento',
      aparelho: '', marca: '', modelo: '', serie: '', defeito: '', laudo: '', obsServico: '',
      parts: [], totalPecas: 100, totalMao: 0, totalOutros: 0, somaParts: 0,
    },
  ],
};

const dbVazio = { customers: [], products: [], orders: [] };
const opts = { zerarEstoqueSuspeito: true, today: '2026-12-29', nowISO: '2026-12-29T12:00:00.000Z' };

t('pacote inválido é recusado', () => {
  assert.equal(shof.parseShofPacote({ formato: 'outro' }), null);
  assert.ok(shof.parseShofPacote(pacote));
});

t('cliente dedupe por telefone com/sem nono dígito; sem telefone entra', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  assert.equal(r.customers.length, 2);
  assert.equal(r.stats.clientesNovos, 2);
  assert.equal(r.stats.clientesMesclados, 1);
  // OS do cliente duplicado liga no cliente que ficou.
  const os = r.orders.find((o) => o.legacyId === '6001');
  assert.equal(os.customerId, r.customers[0].id);
});

t('estoque gigante e negativo zeram com a opção ligada', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  assert.equal(r.stats.estoqueSuspeito.length, 2);
  assert.equal(r.products.find((p) => p.legacyId === '11').stock, 0);
  assert.equal(r.products.find((p) => p.legacyId === '12').stock, 0);
  assert.equal(r.products.find((p) => p.legacyId === '10').stock, 3);
  const semZerar = shof.mergeShofImport(dbVazio, pacote, { ...opts, zerarEstoqueSuspeito: false });
  assert.equal(semZerar.products.find((p) => p.legacyId === '11').stock, 4867);
  assert.equal(semZerar.products.find((p) => p.legacyId === '12').stock, 0);
});

t('OS entregue vira histórico pago com total preservado, sem venda', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  const os = r.orders.find((o) => o.legacyId === '6001');
  assert.equal(os.status, 'Entregue');
  assert.equal(os.paid, true);
  assert.equal(os.number, 6001);
  assert.equal(os.legacyNumber, 6001);
  assert.equal(os.deliveredAt, '2025-03-03T12:00:00');
  const total = os.parts.reduce((a, p) => a + p.price * p.qty, 0);
  assert.equal(total, 240);
  assert.equal(os.laborCost, 0);
});

t('aguardando recente entra aberta; antiga entra arquivada', () => {
  const r = shof.mergeShofImport(dbVazio, pacote, opts);
  assert.equal(r.orders.find((o) => o.legacyId === '6002').status, 'Aguard. aprovação');
  const antiga = r.orders.find((o) => o.legacyId === '6003');
  assert.equal(antiga.status, 'Entregue');
  assert.match(antiga.internalNotes, /arquivada/);
  assert.equal(r.stats.osAbertasRecentes, 1);
  assert.equal(r.stats.osArquivadas, 1);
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

t('cliente/produto que já existem no PDV casam sem duplicar e estoque fica', () => {
  const db = {
    customers: [{ id: 'c1', name: 'Cliente Um', phone: '62999998888', cpf: '', createdAt: '2026-01-01' }],
    products: [{ id: 'p1', name: 'Tela X', category: 'peca', cost: 40, price: 140, stock: 7, minStock: 1, barcode: '' }],
    orders: [],
  };
  const r = shof.mergeShofImport(db, pacote, opts);
  assert.equal(r.customers.filter((c) => c.name.startsWith('Cliente Um')).length, 1);
  const prod = r.products.find((p) => p.id === 'p1');
  assert.equal(prod.stock, 7);
  assert.equal(prod.price, 150);
  assert.equal(prod.legacyId, '10');
});

console.log(`\n${n} testes do SHOficina verdes.`);
