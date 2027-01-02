import fs from 'node:fs';
import { buildSync } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const out = join(tmpdir(), 'kactus-pending-test.mjs');
buildSync({ entryPoints: ['src/pendingOrders.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const m = await import(out + '?v=' + Date.now());
let n = 0; const t = (name, fn) => { n++; fn(); console.log(`ok ${n} — ${name}`); };
const order = (over) => ({ id:'o', number:1, customerId:'c', technicianId:'', deviceBrand:'Samsung', deviceModel:'A15', imei:'', devicePassword:'', defect:'tela', diagnosis:'', serviceDone:'', priority:'Normal', status:'Recebido', expectedDate:'2026-12-30', laborCost:0, discount:0, parts:[{productId:'',name:'Tela',price:280,qty:1}], paid:false, paymentMethod:'', internalNotes:'', createdAt:'2026-12-20T15:00:00.000Z', deliveredAt:'', ...over });
const db = { customers:[{id:'c',name:'Maria Silva',phone:'(62) 99999-8888',createdAt:''}], orders:[
 order({id:'a',number:1,status:'Aguard. aprovação',statusChangedAt:'2026-12-26T15:00:00.000Z'}),
 order({id:'b',number:2,status:'Pronto',statusChangedAt:'2026-12-22T15:00:00.000Z'}),
 order({id:'c2',number:3,status:'Em reparo',expectedDate:'2026-12-28'}),
 order({id:'old',number:9000,status:'Pronto',legacyId:'9000',createdAt:'2026-01-10T15:00:00.000Z',statusChangedAt:'2026-01-12T15:00:00.000Z'}),
 order({id:'recent-legacy',number:10500,status:'Aguard. aprovação',legacyId:'10500',createdAt:'2026-12-25T15:00:00.000Z',statusChangedAt:'2026-12-25T15:00:00.000Z'}),
 order({id:'ok',number:4,status:'Pronto',statusChangedAt:'2026-12-29T15:00:00.000Z'}),
]};
const items = m.pendingOrders(db, '2026-12-30');
t('critérios e urgência, histórico antigo fora', () => {
  assert.deepEqual(items.map(x=>x.order.id), ['b','c2','recent-legacy','a']);
  assert.equal(items[0].days, 8);
  assert.match(items[0].reason, /não retirada/);
});
t('lembrete determinístico por OS+motivo+dia', () => {
  const notice = m.buildPendingReminder({settings:{shopName:"Kactu's",address:'Rua 23'}}, items[0], {id:'u',name:'Dono',role:'admin'}, '2026-12-30', '2026-12-30T15:00:00.000Z');
  assert.equal(notice.id, 'lembrete-os-b-pronta-2026-12-30');
  assert.equal(notice.reminderType, 'os-parada');
  assert.match(notice.message, /pronto aguardando retirada/);
});
t('só sai em horário comercial e se continuar parada', () => {
  const notice = m.buildPendingReminder({settings:{shopName:"Kactu's",address:'Rua 23'}}, items[0], {id:'u',name:'Dono',role:'admin'}, '2026-12-30', '2026-12-30T15:00:00.000Z');
  assert.equal(m.pendingReminderSendable(notice, db, '2026-12-30', new Date('2026-12-30T15:00:00.000Z')), true); // 12h Brasília, quarta
  assert.equal(m.pendingReminderSendable(notice, db, '2026-12-30', new Date('2026-12-30T01:00:00.000Z')), false);
  const delivered = { ...db, orders: db.orders.map(o=>o.id==='b'?{...o,status:'Entregue'}:o) };
  assert.equal(m.pendingReminderSendable(notice, delivered, '2026-12-30', new Date('2026-12-30T15:00:00.000Z')), false);
});
console.log(`${n} testes OS parada ok`);

// Botão de ocultar as OS paradas (02/01/2027): só o título fica, e a
// escolha é lembrada no aparelho.
{
  const src = fs.readFileSync('src/components/PendingOrders.tsx', 'utf8');
  assert.match(src, /kactus-os-paradas-ocultas/, 'escolha lembrada no aparelho');
  assert.match(src, /aria-expanded=\{!hidden\}/, 'botão mostra estado');
  assert.match(src, /\{hidden \? 'Mostrar' : 'Ocultar'\}/, 'tocar de novo mostra de volta');
  assert.match(src, /\{!hidden && \(<>/, 'oculto deixa só o título');
}
