// Chip na OS (31/12/2026): obrigatório na criação manual nova,
// "Não informado" em OS antiga/SHOficina, impressão A4/etiqueta.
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
const store = await bundle('src/store.ts', 'kactus-chip-store-test.mjs');
const sb = await bundle('src/cloudSupabase.ts', 'kactus-chip-sb-test.mjs');

let n = 0;
const t = (name, fn) => { fn(); n += 1; console.log(`ok ${n} — ${name}`); };
const base = { brand: 'Samsung', model: 'A14', defect: 'Tela', customerId: 'c1', newName: '', newPhone: '' };

t('OS nova sem marcar chip não salva; com/sem chip salva', () => {
  assert.equal(store.validateOrderForm({ ...base, hasChip: null }),
    'Marque se o celular foi deixado com chip ou sem chip.');
  assert.equal(store.validateOrderForm({ ...base }), // ausente também barra
    'Marque se o celular foi deixado com chip ou sem chip.');
  assert.equal(store.validateOrderForm({ ...base, hasChip: true }), null);
  assert.equal(store.validateOrderForm({ ...base, hasChip: false }), null);
});

t('rótulo: com/sem/não informado', () => {
  assert.equal(store.chipLabel(true), 'Com chip');
  assert.equal(store.chipLabel(false), 'Sem chip');
  assert.equal(store.chipLabel(null), 'Não informado');
  assert.equal(store.chipLabel(undefined), 'Não informado');
});

t('OS antiga sem o campo carrega como não informado, sem travar', () => {
  const db = store.normalizeDB({
    orders: [
      { id: 'old', number: 1, customerId: 'c1', parts: [], createdAt: '2026-01-01' },
      { id: 'com', number: 2, customerId: 'c1', parts: [], hasChip: true, createdAt: '2026-12-31' },
      { id: 'sem', number: 3, customerId: 'c1', parts: [], hasChip: false, createdAt: '2026-12-31' },
      { id: 'lixo', number: 4, customerId: 'c1', parts: [], hasChip: 'sim', createdAt: '2026-12-31' },
    ],
  });
  assert.equal(db.orders[0].hasChip, null);
  assert.equal(db.orders[1].hasChip, true);
  assert.equal(db.orders[2].hasChip, false);
  assert.equal(db.orders[3].hasChip, null);
});

t('mapeamento Supabase ida/volta preserva true/false/null', () => {
  for (const v of [true, false, null]) {
    const row = sb.docToRow('orders', 'o1', { id: 'o1', number: 1, hasChip: v }, 0);
    assert.equal(row.has_chip, v);
    assert.equal(sb.rowToDoc('orders', { id: 'o1', number: 1, has_chip: v }).hasChip, v);
  }
  // Linha antiga sem a coluna na resposta: não informado, sem quebrar.
  assert.equal(sb.rowToDoc('orders', { id: 'o1', number: 1 }).hasChip, null);
});

t('formulário sem pré-marcar, aviso no campo; detalhe permite corrigir', () => {
  const orders = readFileSync('src/components/Orders.tsx', 'utf8');
  assert.match(orders, /useState<boolean \| null>\(null\)/);
  assert.match(orders, /O celular foi deixado com chip\?/);
  assert.match(orders, /Com chip/);
  assert.match(orders, /Sem chip/);
  assert.match(orders, /chip-field-error/);
  assert.match(orders, /Não informado/); // opção no detalhe (histórica)
  assert.match(orders, /o\.hasChip = hasChip/); // salvar correção
});

t('SHOficina nasce não informado e sync preserva o que a loja marcou', () => {
  const shof = readFileSync('src/shoficina.ts', 'utf8');
  assert.match(shof, /hasChip: null,/);
  assert.match(shof, /hasChip: existing\.hasChip \?\? null,/);
});

t('imprime na A4 (duas vias usam o mesmo OsA4) e na etiqueta QR', () => {
  const doc = readFileSync('src/components/PrintDoc.tsx', 'utf8');
  assert.match(doc, /os-label">Chip</);
  const label = doc.slice(doc.indexOf('qrLabel && order'), doc.indexOf("format === 'a4' && deviceSale"));
  assert.match(label, /Chip: \{chipLabel\(order\.hasChip\)\}/);
  // Defeito e telefone entraram na etiqueta a pedido do Dhiego em
  // 31/12/2026; CPF/IMEI/senha continuam fora.
  assert.doesNotMatch(label, /cpf|imei|devicePassword/i);
});

t('migração anulável, sem travar histórica', () => {
  const sql = readFileSync('supabase/migrations/20261231000010_chip_os.sql', 'utf8');
  assert.match(sql, /add column if not exists has_chip boolean;/);
  assert.doesNotMatch(sql, /not null/i);
});

console.log(`\nchipOs: ${n} testes ok`);
