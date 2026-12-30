// Testes da sincronização automática SHOficina → PDV (30/12/2026):
// baseline por hash, só novo/alterado entra, lançamento do PDV nunca é
// sobrescrito, divergência dos dois lados vira conflito visível, OS é
// histórico sem venda e estoque de existente não é mexido.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const out = join(tmpdir(), 'kactus-shoficina-sync-test.mjs');
buildSync({ entryPoints: ['src/shoficina.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const shof = await import(out + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const pacote = {
  formato: 'kactus-pdv-shoficina-v1',
  geradoEm: '2026-12-30',
  origem: 'teste',
  clientes: [
    { legacyId: '1', name: 'Cliente Um', phone: '62999998888', cpf: '12345678901', createdAt: '2025-01-10' },
    // Mesmo telefone sem o nono dígito: duplicado mesclado na importação.
    { legacyId: '2', name: 'Cliente Um (dup)', phone: '6299998888', cpf: '', createdAt: '2025-02-01' },
    { legacyId: '3', name: 'Sem Telefone', phone: '', cpf: '', createdAt: '' },
  ],
  produtos: [
    { legacyId: '10', name: 'Tela X', group: 'Peças', cost: 50, price: 150, stock: 3, minStock: 1, barcode: '' },
    { legacyId: '11', name: 'Serviço genérico', group: '', cost: 0, price: 30, stock: 4867, minStock: 0, barcode: '' },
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

const opts = { today: '2026-12-30', nowISO: '2026-12-30T12:00:00.000Z' };
const clone = (x) => structuredClone(x);
// Base como ficou depois da importação manual de 29/12.
const base = shof.mergeShofImport(
  { customers: [], products: [], orders: [] },
  pacote,
  { zerarEstoqueSuspeito: true, ...opts },
);
const primeira = shof.mergeShofSync(base, pacote, {}, opts);
const estado = primeira.novoEstado;

t('primeira sincronização sobre base já importada: 0 novos, 0 atualizados, 0 conflitos', () => {
  const st = primeira.stats;
  assert.equal(st.clientesNovos + st.produtosNovos + st.osNovas, 0);
  assert.equal(st.clientesAtualizados + st.produtosAtualizados + st.osAtualizadas, 0);
  assert.equal(st.conflitos, 0);
  assert.deepEqual(primeira.conflitos, []);
  // Nada muda nas coleções: só o baseline é gravado.
  assert.equal(JSON.stringify(primeira.customers), JSON.stringify(base.customers));
  assert.equal(JSON.stringify(primeira.products), JSON.stringify(base.products));
  assert.equal(JSON.stringify(primeira.orders), JSON.stringify(base.orders));
  for (const chave of ['cliente:1', 'cliente:2', 'cliente:3', 'produto:10', 'produto:11', 'os:6001', 'os:6002', 'os:6003']) {
    assert.ok(estado[chave]?.shof && estado[chave]?.pdv, `baseline de ${chave}`);
  }
});

t('segunda sincronização do mesmo pacote também é zero a zero', () => {
  const r = shof.mergeShofSync(primeira, pacote, estado, opts);
  assert.equal(r.stats.clientesNovos + r.stats.produtosNovos + r.stats.osNovas, 0);
  assert.equal(r.stats.clientesAtualizados + r.stats.produtosAtualizados + r.stats.osAtualizadas, 0);
  assert.equal(r.stats.conflitos, 0);
});

t('registro novo entra (cliente, produto e OS ligada nos dois), sem gerar venda', () => {
  const p = clone(pacote);
  p.clientes.push({ legacyId: '4', name: 'Cliente Novo', phone: '62988887777', cpf: '', createdAt: '2026-12-30' });
  p.produtos.push({ legacyId: '13', name: 'Bateria Y', group: 'Peças', cost: 40, price: 120, stock: 5000, minStock: 2, barcode: '7890001' });
  p.ordens.push({
    legacyId: '6004', legacyCustomerId: '4', entrada: '2026-12-30', saida: '2026-12-30',
    pronto: '', previsto: '', situacao: 'Equipamento entregue reparado',
    aparelho: 'Celular', marca: 'Marca', modelo: 'Novo', serie: '', defeito: 'Bateria',
    laudo: '', obsServico: '',
    parts: [{ legacyProductId: '13', name: 'Bateria Y', price: 120, qty: 1 }],
    totalPecas: 120, totalMao: 0, totalOutros: 0, somaParts: 120,
  });
  const r = shof.mergeShofSync(base, p, estado, opts);
  assert.equal(r.stats.clientesNovos, 1);
  assert.equal(r.stats.produtosNovos, 1);
  assert.equal(r.stats.osNovas, 1);
  assert.equal(r.stats.conflitos, 0);
  const os = r.orders.find((o) => o.legacyId === '6004');
  assert.equal(os.customerId, r.customers.find((c) => c.legacyId === '4').id);
  assert.equal(os.parts[0].productId, r.products.find((x) => x.legacyId === '13').id);
  assert.equal(os.status, 'Entregue');
  // OS sincronizada é histórico: nenhuma venda/caixa é produzida.
  assert.ok(!('sales' in r) && !('cashSessions' in r));
  // Estoque suspeito de produto novo entra zerado para conferir.
  assert.equal(r.products.find((x) => x.legacyId === '13').stock, 0);
  assert.equal(r.stats.estoqueSuspeito.length, 1);
  assert.ok(r.novoEstado['os:6004']);
});

t('alterado no SHOficina com PDV intacto atualiza; estoque e campos só-do-PDV ficam', () => {
  const db = clone(base);
  const osBase = db.orders.find((o) => o.legacyId === '6001');
  osBase.photos = [{ id: 'f1', dataUrl: 'data:,', createdAt: '2026-12-01' }];
  osBase.technicianId = 'tec1';
  osBase.devicePassword = '1234';
  osBase.serviceDone = 'Troca feita aqui';
  osBase.priority = 'Alta';
  osBase.discount = 10;
  osBase.paymentMethod = 'pix';
  const p = clone(pacote);
  p.clientes[0].phone = '62977776666';
  p.produtos[0].price = 180;
  p.produtos[0].stock = 99; // estoque do sistema antigo nunca entra em existente
  p.ordens[0].defeito = 'Não liga e não carrega';
  const r = shof.mergeShofSync(db, p, estado, opts);
  assert.equal(r.stats.clientesAtualizados, 1);
  assert.equal(r.stats.produtosAtualizados, 1);
  assert.equal(r.stats.osAtualizadas, 1);
  assert.equal(r.stats.conflitos, 0);
  assert.equal(r.customers.find((c) => c.legacyId === '1').phone, '62977776666');
  const prod = r.products.find((x) => x.legacyId === '10');
  assert.equal(prod.price, 180);
  assert.equal(prod.stock, 3);
  const os = r.orders.find((o) => o.legacyId === '6001');
  assert.equal(os.defect, 'Não liga e não carrega');
  assert.equal(os.photos.length, 1);
  assert.equal(os.technicianId, 'tec1');
  assert.equal(os.devicePassword, '1234');
  assert.equal(os.serviceDone, 'Troca feita aqui');
  assert.equal(os.priority, 'Alta');
  assert.equal(os.discount, 10);
  assert.equal(os.paymentMethod, 'pix');
  assert.equal(os.paid, true);
});

t('alterado nos dois lados vira conflito e o PDV é preservado', () => {
  const db = clone(base);
  db.customers.find((c) => c.legacyId === '1').name = 'Nome corrigido no PDV';
  db.products.find((x) => x.legacyId === '10').price = 999;
  db.orders.find((o) => o.legacyId === '6001').defect = 'Defeito corrigido no PDV';
  const p = clone(pacote);
  p.clientes[0].phone = '62977776666';
  p.produtos[0].price = 180;
  p.ordens[0].laudo = 'Laudo novo do sistema antigo';
  const r = shof.mergeShofSync(db, p, estado, opts);
  assert.equal(r.stats.conflitos, 3);
  assert.equal(r.stats.clientesAtualizados + r.stats.produtosAtualizados + r.stats.osAtualizadas, 0);
  assert.equal(r.customers.find((c) => c.legacyId === '1').name, 'Nome corrigido no PDV');
  assert.equal(r.customers.find((c) => c.legacyId === '1').phone, '62999998888');
  assert.equal(r.products.find((x) => x.legacyId === '10').price, 999);
  assert.equal(r.orders.find((o) => o.legacyId === '6001').defect, 'Defeito corrigido no PDV');
  // Conflito carrega os dois hashes para o programinha resolver 'pdv'.
  for (const c of r.conflitos) {
    assert.ok(c.chave && c.tipo && c.legacyId && c.rotulo && c.detalhe);
    assert.match(c.shofHash, /^[0-9a-f]+$/);
    assert.match(c.pdvHash, /^[0-9a-f]+$/);
    // Baseline do registro em conflito não é atualizado.
    assert.deepEqual(r.novoEstado[c.chave], estado[c.chave]);
  }
  // Resolução "manter o do PDV": baseline gravado com os hashes do
  // conflito aceita a divergência e o conflito some na próxima.
  const estadoResolvido = clone(r.novoEstado);
  for (const c of r.conflitos) estadoResolvido[c.chave] = { shof: c.shofHash, pdv: c.pdvHash };
  const depois = shof.mergeShofSync(r, p, estadoResolvido, opts);
  assert.equal(depois.stats.conflitos, 0);
  assert.equal(depois.customers.find((c) => c.legacyId === '1').name, 'Nome corrigido no PDV');
});

t('edição só no PDV com pacote igual é preservada, sem conflito', () => {
  const db = clone(base);
  db.customers.find((c) => c.legacyId === '1').name = 'Nome corrigido no PDV';
  db.products.find((x) => x.legacyId === '10').price = 999;
  db.orders.find((o) => o.legacyId === '6001').defect = 'Defeito corrigido no PDV';
  const r = shof.mergeShofSync(db, pacote, estado, opts);
  assert.equal(r.stats.conflitos, 0);
  assert.equal(r.stats.clientesAtualizados + r.stats.produtosAtualizados + r.stats.osAtualizadas, 0);
  assert.equal(r.customers.find((c) => c.legacyId === '1').name, 'Nome corrigido no PDV');
  assert.equal(r.products.find((x) => x.legacyId === '10').price, 999);
  assert.equal(r.orders.find((o) => o.legacyId === '6001').defect, 'Defeito corrigido no PDV');
});

t('sem baseline, divergente é conflito (primeira sincronização não sobrescreve)', () => {
  const db = clone(base);
  db.customers.find((c) => c.legacyId === '1').name = 'Nome corrigido no PDV';
  const r = shof.mergeShofSync(db, pacote, {}, opts);
  assert.equal(r.stats.conflitos, 1);
  assert.equal(r.conflitos[0].chave, 'cliente:1');
  assert.equal(r.customers.find((c) => c.legacyId === '1').name, 'Nome corrigido no PDV');
  assert.ok(!r.novoEstado['cliente:1']);
});

t('forcar (resolução "usar o do SHOficina") aplica mesmo divergente', () => {
  const db = clone(base);
  db.customers.find((c) => c.legacyId === '1').name = 'Nome corrigido no PDV';
  db.products.find((x) => x.legacyId === '10').price = 999;
  const p = clone(pacote);
  p.clientes[0].phone = '62977776666';
  p.produtos[0].price = 180;
  const r = shof.mergeShofSync(db, p, estado, {
    ...opts,
    forcar: new Set(['cliente:1', 'produto:10']),
  });
  assert.equal(r.stats.conflitos, 0);
  assert.equal(r.customers.find((c) => c.legacyId === '1').name, 'Cliente Um');
  assert.equal(r.customers.find((c) => c.legacyId === '1').phone, '62977776666');
  assert.equal(r.products.find((x) => x.legacyId === '10').price, 180);
  assert.equal(r.products.find((x) => x.legacyId === '10').stock, 3);
  // Depois de forçar, o baseline novo deixa a próxima sincronização limpa.
  const depois = shof.mergeShofSync(r, p, r.novoEstado, opts);
  assert.equal(depois.stats.conflitos, 0);
  assert.equal(depois.stats.clientesAtualizados + depois.stats.produtosAtualizados, 0);
});

t('registro que sumiu do pacote é ignorado, nunca apagado', () => {
  const p = clone(pacote);
  p.clientes = p.clientes.filter((c) => c.legacyId !== '3');
  p.ordens = p.ordens.filter((o) => o.legacyId !== '6003');
  const r = shof.mergeShofSync(base, p, estado, opts);
  assert.equal(r.customers.length, base.customers.length);
  assert.equal(r.orders.length, base.orders.length);
  assert.equal(r.stats.conflitos, 0);
  assert.ok(r.novoEstado['cliente:3'] && r.novoEstado['os:6003']);
});

t('cliente que já existia no PDV casa por telefone sem duplicar e ganha legacyId', () => {
  const db = {
    customers: [{ id: 'c1', name: 'Cliente Um', phone: '62999998888', cpf: '123.456.789-01', createdAt: '2026-01-01' }],
    products: [],
    orders: [],
  };
  const p = { ...clone(pacote), produtos: [], ordens: [] };
  p.clientes = [p.clientes[0]];
  const r = shof.mergeShofSync(db, p, {}, opts);
  assert.equal(r.customers.length, 1);
  assert.equal(r.customers[0].legacyId, '1');
  assert.equal(r.stats.conflitos, 0);
  assert.ok(r.novoEstado['cliente:1']);
});

t('OS aguardando autorização não muda de status só porque o tempo passou', () => {
  const r = shof.mergeShofSync(base, pacote, {}, { today: '2027-06-01', nowISO: '2027-06-01T12:00:00.000Z' });
  assert.equal(r.stats.conflitos, 0);
  assert.equal(r.stats.osAtualizadas, 0);
  assert.equal(r.orders.find((o) => o.legacyId === '6002').status, 'Aguard. aprovação');
});

t('OS que passa a Entregue no SHOficina vira paga; pago do PDV é preservado nos outros casos', () => {
  const p = clone(pacote);
  p.ordens[1].situacao = 'Equipamento entregue reparado';
  p.ordens[1].saida = '2026-12-30';
  const r = shof.mergeShofSync(base, p, estado, opts);
  const os = r.orders.find((o) => o.legacyId === '6002');
  assert.equal(os.status, 'Entregue');
  assert.equal(os.paid, true);
  assert.equal(os.deliveredAt, '2026-12-30T12:00:00');

  const db = clone(base);
  db.orders.find((o) => o.legacyId === '6001').paid = false;
  const p2 = clone(pacote);
  p2.ordens[0].defeito = 'Não liga e não carrega';
  const r2 = shof.mergeShofSync(db, p2, estado, opts);
  assert.equal(r2.orders.find((o) => o.legacyId === '6001').paid, false);
});

t('OS alterada acha cliente/produto mesmo se eles não vieram no pacote', () => {
  const p = clone(pacote);
  p.clientes = [];
  p.produtos = [];
  p.ordens = [p.ordens[0]];
  p.ordens[0].defeito = 'Não liga e não carrega';
  const r = shof.mergeShofSync(base, p, estado, opts);
  assert.equal(r.stats.osAtualizadas, 1);
  const os = r.orders.find((o) => o.legacyId === '6001');
  assert.equal(os.customerId, base.customers[0].id);
  assert.equal(os.parts[0].productId, base.products.find((x) => x.legacyId === '10').id);
});

console.log(`\n${n} testes da sincronização do SHOficina verdes.`);
