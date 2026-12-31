// Edição de dados do cliente (31/12/2026): nome/telefone/CPF/
// endereço editáveis com validação, reflexo nos retratos de contas
// a receber e venda de aparelho, sem duplicar nem apagar ninguém.
// Puro/mockado — nenhuma rede, nenhum dado real.
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

function bundle(entry, name) {
  const out = join(tmpdir(), name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return import(out + '?v=' + Date.now());
}
const edit = await bundle('src/customerEdit.ts', 'kactus-customer-edit-test.mjs');
const sb = await bundle('src/cloudSupabase.ts', 'kactus-customer-edit-sb-test.mjs');
const store = await bundle('src/store.ts', 'kactus-customer-edit-store-test.mjs');

let n = 0;
const t = (name, fn) => { fn(); n += 1; console.log(`ok ${n} — ${name}`); };

const current = { phone: '(62) 98888-7777' };
const ok = { name: 'Maria Silva', phone: '(62) 99999-8888', cpf: '', address: 'Rua 1, Centro' };

t('edição válida passa; nome/telefone em branco barra', () => {
  assert.equal(edit.validateCustomerEdit(ok, current), null);
  assert.match(edit.validateCustomerEdit({ ...ok, name: '  ' }, current), /nome/);
  assert.match(edit.validateCustomerEdit({ ...ok, phone: '' }, current), /telefone/);
});

t('telefone novo inválido barra; telefone antigo estranho sem mudar não trava', () => {
  assert.match(edit.validateCustomerEdit({ ...ok, phone: '123' }, current), /Telefone inválido/);
  assert.match(edit.validateCustomerEdit({ ...ok, phone: '(62) 89999-8888' }, current), /Telefone inválido/);
  // Cadastro do SHOficina com telefone estranho: editar só o nome passa.
  assert.equal(
    edit.validateCustomerEdit({ ...ok, phone: '62 3333' }, { phone: '62 3333' }),
    null,
  );
});

t('CPF preenchido é conferido; vazio é válido; endereço longo barra', () => {
  assert.match(edit.validateCustomerEdit({ ...ok, cpf: '111.111.111-11' }, current), /CPF\/CNPJ inválido/);
  assert.equal(edit.validateCustomerEdit({ ...ok, cpf: '529.982.247-25' }, current), null);
  assert.match(edit.validateCustomerEdit({ ...ok, address: 'x'.repeat(201) }, current), /Endereço muito longo/);
});

t('aplicar atualiza cliente e retratos, sem duplicar nem mexer em outro', () => {
  const db = {
    customers: [
      { id: 'c1', name: 'Maria', phone: '(62) 98888-7777', cpf: '', createdAt: '2026-01-01T00:00:00Z' },
      { id: 'c2', name: 'João', phone: '(62) 97777-6666', cpf: '', createdAt: '2026-01-01T00:00:00Z' },
    ],
    receivables: [
      { id: 'r1', customerId: 'c1', customerName: 'Maria', customerPhone: '(62) 98888-7777' },
      { id: 'r2', customerId: 'c2', customerName: 'João', customerPhone: '(62) 97777-6666' },
    ],
    deviceSales: [
      { id: 'd1', customerId: 'c1', customerName: 'Maria', customerPhone: '(62) 98888-7777' },
    ],
  };
  assert.equal(edit.applyCustomerEdit(db, 'c1', { ...ok, cpf: '52998224725' }), true);
  assert.equal(db.customers.length, 2);
  assert.deepEqual(
    (({ name, phone, cpf, address }) => ({ name, phone, cpf, address }))(db.customers[0]),
    { name: 'Maria Silva', phone: '(62) 99999-8888', cpf: '529.982.247-25', address: 'Rua 1, Centro' },
  );
  assert.equal(db.customers[1].name, 'João');
  assert.equal(db.receivables[0].customerName, 'Maria Silva');
  assert.equal(db.receivables[0].customerPhone, '(62) 99999-8888');
  assert.equal(db.receivables[1].customerName, 'João');
  assert.equal(db.deviceSales[0].customerName, 'Maria Silva');
  assert.equal(db.deviceSales[0].customerCpf, '529.982.247-25');
  assert.equal(edit.applyCustomerEdit(db, 'sumiu', ok), false);
  assert.equal(db.customers.length, 2);
});

t('endereço sobe e volta na sincronização; cliente antigo sem endereço carrega', () => {
  const row = sb.docToRow('customers', 'c1', {
    id: 'c1', name: 'Maria', phone: '62999998888', cpf: '', address: 'Rua 1, Centro',
    createdAt: '2026-01-01T00:00:00Z',
  }, 0);
  assert.equal(row.address, 'Rua 1, Centro');
  const doc = sb.rowToDoc('customers', {
    id: 'c1', name: 'Maria', phone: '62999998888', cpf: null, address: 'Rua 1, Centro',
    created_at: '2026-01-01T00:00:00Z',
  });
  assert.equal(doc.address, 'Rua 1, Centro');
  const old = sb.rowToDoc('customers', {
    id: 'c2', name: 'João', phone: '', cpf: null, address: null,
    created_at: '2026-01-01T00:00:00Z',
  });
  assert.equal(old.address, '');
  const db = store.normalizeDB({ customers: [{ id: 'c3', name: 'Ana', phone: '' }] });
  assert.equal(db.customers[0].address, '');
});

t('tela tem botão Editar dados e migração do endereço existe', () => {
  const ui = readFileSync('src/components/Customers.tsx', 'utf8');
  assert.match(ui, /Editar dados/);
  assert.match(ui, /Salvar alterações/);
  assert.doesNotMatch(ui, /Salvar CPF/);
  const mig = readFileSync('supabase/migrations/20261231000011_cliente_endereco.sql', 'utf8');
  assert.match(mig, /add column if not exists address text/);
});

console.log(`customerEdit: ${n} testes ok`);
