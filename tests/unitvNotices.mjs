// Testes dos avisos automáticos do UniTV (29/12/2026): etapas,
// dedupe por ciclo, telefone válido, horário comercial e ciclo velho.
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const bundle = (entry, name) => {
  const out = join(tmpdir(), name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return import(out + '?v=' + Date.now());
};
const un = await bundle('src/unitvNotices.ts', 'kactus-unitv-notices-test.mjs');
const store = await bundle('src/store.ts', 'kactus-store-unitv-test.mjs');

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const TODAY = '2026-12-29'; // terça-feira
const sub = (id, expiresAt, extra = {}) => ({
  id, name: 'Cliente Teste', phone: '62999990000', plan: 'mensal', price: 30,
  startedAt: '2026-11-29', expiresAt, username: 'usuario.teste',
  createdAt: '2026-11-29T12:00:00.000Z', ...extra,
});
const db = (subscriptions, notifications = [], settings = {}) => ({
  subscriptions, notifications, customers: [],
  settings: { ...store.defaultSettings(), ...settings },
});
const plan = (d, today = TODAY) => un.planUnitvNotices(d, today, '2026-12-29T12:00:00.000Z');

t('etapas exatas: +3, hoje e -1 geram; +2, +4, -2 e -3 não geram', () => {
  const d = db([
    sub('a', '2027-01-01'), // vence em exatamente 3 dias
    sub('b', '2026-12-29'), // vence hoje
    sub('c', '2026-12-28'), // vencido há exatamente 1 dia
    sub('d', '2026-12-31'), // +2: janela ainda não chegou
    sub('e', '2027-01-02'), // +4: janela ainda não chegou
    sub('f', '2026-12-27'), // -2: janela já passou, sem atraso
    sub('g', '2026-12-26'), // -3: caso relatado em 29/12, não gera
    sub('h', '2026-12-10'), // vencido há muito: sem enxurrada na estreia
  ]);
  const out = plan(d);
  assert.deepEqual(out.map((x) => x.unitvStage).sort(), ['hoje', 'vencendo', 'vencido']);
  assert.ok(out.every((x) => x.kind === 'unitv' && x.status === 'pendente'));
  assert.equal(un.unitvStageForDays(3), 'vencendo');
  assert.equal(un.unitvStageForDays(0), 'hoje');
  assert.equal(un.unitvStageForDays(-1), 'vencido');
  for (const dias of [4, 2, 1, -2, -3]) assert.equal(un.unitvStageForDays(dias), null);
});

t('mensagem tem nome, vencimento e R$ 30, nunca usuário/senha', () => {
  const [aviso] = plan(db([sub('a', '2027-01-01')]));
  assert.match(aviso.message, /Cliente/);
  assert.match(aviso.message, /01\/01\/2027/);
  assert.match(aviso.message, /R\$\s?30/);
  assert.doesNotMatch(aviso.message, /usuario\.teste/);
});

t('dedupe: mesmo ciclo não recria, nem enviado nem descartado', () => {
  const d = db([sub('a', '2027-01-01')]);
  const [aviso] = plan(d);
  assert.equal(plan(db(d.subscriptions, [aviso])).length, 0);
  assert.equal(plan(db(d.subscriptions, [{ ...aviso, status: 'enviado' }])).length, 0);
  assert.equal(plan(db(d.subscriptions, [{ ...aviso, status: 'descartado' }])).length, 0);
  // Id determinístico: outro aparelho gera o mesmo id.
  assert.equal(plan(db([sub('a', '2027-01-01')]))[0].id, aviso.id);
});

t('janela perdida não nasce atrasada, nem com PC desligado por dias', () => {
  // Vencia em 3 dias no sábado; PDV só abre 2 dias depois: nada nasce.
  assert.equal(plan(db([sub('a', '2027-01-01')]), '2026-12-31').length, 0);
  // Vencido há 3 dias ao reabrir: nada nasce (relato de 29/12/2026).
  assert.equal(plan(db([sub('a', '2026-12-26')])).length, 0);
  // Pendente cujo dia exato passou é descartado, não sai atrasado.
  const d = db([sub('a', '2027-01-01')]);
  const [pendente] = plan(d);
  assert.deepEqual(un.staleUnitvNoticeIds(db(d.subscriptions, [pendente]), '2026-12-30'), [pendente.id]);
  assert.deepEqual(un.staleUnitvNoticeIds(db(d.subscriptions, [pendente]), TODAY), []);
});

t('ciclo novo após renovar gera aviso novo; pendente velho é descartado', () => {
  const antes = db([sub('a', '2026-12-29')]);
  const [velho] = plan(antes);
  const renovado = db([sub('a', '2027-01-29')], [velho]);
  assert.deepEqual(un.staleUnitvNoticeIds(renovado), [velho.id]);
  assert.equal(plan(renovado, '2027-01-26').length, 1);
});

t('sem telefone válido não nasce aviso', () => {
  assert.equal(plan(db([sub('a', '2026-12-29', { phone: '' })])).length, 0);
  assert.equal(plan(db([sub('a', '2026-12-29', { phone: '123' })])).length, 0);
  assert.equal(plan(db([sub('a', '2026-12-29', { phone: '62888880000' })])).length, 0);
  assert.equal(plan(db([sub('a', '2026-12-29', { phone: '(62) 94444-0000' })])).length, 1);
  assert.equal(plan(db([sub('a', '2026-12-29', { phone: '+55 62 99999-0000' })])).length, 1);
});

t('desligado pelo Dono não gera nem envia; padrão é ligado', () => {
  assert.equal(un.unitvNoticesEnabled(store.defaultSettings()), true);
  const off = db([sub('a', '2026-12-29')], [], { unitvWhatsappAuto: false });
  assert.equal(plan(off).length, 0);
});

t('horário comercial seg–sáb 8h–19h em Brasília', () => {
  // 2026-12-29 é terça; Brasília = UTC-3.
  assert.equal(un.isUnitvSendTime(new Date('2026-12-29T13:00:00Z')), true); // 10h
  assert.equal(un.isUnitvSendTime(new Date('2026-12-29T09:00:00Z')), false); // 6h
  assert.equal(un.isUnitvSendTime(new Date('2026-12-29T23:30:00Z')), false); // 20h30
  assert.equal(un.isUnitvSendTime(new Date('2027-01-03T15:00:00Z')), false); // domingo 12h
  assert.equal(un.isUnitvSendTime(new Date('2027-01-02T15:00:00Z')), true); // sábado 12h
});

t('envio exige ciclo atual e janela; aviso velho não sai atrasado', () => {
  const d = db([sub('a', '2026-12-29')]);
  const [aviso] = plan(d);
  const manha = new Date('2026-12-29T13:00:00Z');
  assert.equal(un.unitvNoticeSendable(aviso, d, TODAY, manha), true);
  assert.equal(un.unitvNoticeSendable(aviso, d, TODAY, new Date('2026-12-29T23:30:00Z')), false);
  const renovado = db([sub('a', '2027-01-29')], [aviso]);
  assert.equal(un.unitvNoticeSendable(aviso, renovado, TODAY, manha), false);
  assert.equal(un.unitvNoticeSendable(aviso, d, '2027-01-10', manha), false);
  // Dia seguinte ao vencimento o aviso "hoje" não sai atrasado.
  assert.equal(un.unitvNoticeSendable(aviso, d, '2026-12-30', manha), false);
});

t('contagens do controle do Dono só contam UniTV', () => {
  const counts = un.unitvNoticeCounts([
    { kind: 'unitv', status: 'pendente' },
    { kind: 'unitv', status: 'enviado' },
    { kind: 'unitv', status: 'descartado' },
    { status: 'pendente' },
  ]);
  assert.deepEqual(counts, { pendentes: 1, enviados: 1 });
});

t('fiação: App gera e trava horário; Assinaturas tem o controle do Dono', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /planUnitvNotices/);
  assert.match(app, /unitvNoticeSendable/);
  const subs = readFileSync('src/components/Subscriptions.tsx', 'utf8');
  assert.match(subs, /Avisos automáticos do UniTV no WhatsApp/);
  assert.match(subs, /unitvWhatsappAuto/);
  const notices = readFileSync('src/components/Notifications.tsx', 'utf8');
  assert.match(notices, /n\.kind === 'unitv'/);
});

console.log(`\n${n} testes de avisos UniTV passaram.`);
