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
  assert.match(aviso.message, /vence em 01\/01\/2027/);
  assert.match(aviso.message, /R\$\s?30/);
  assert.doesNotMatch(aviso.message, /usuario\.teste/);
});

t('redação no tempo certo: vence em / vence hoje / venceu em', () => {
  // Caso do Carlos (02/01/2027): vencido em 01/01 dizia "tem
  // vencimento em 01/01/2027" — o certo é "venceu em".
  const [futuro] = plan(db([sub('a', '2027-01-01')]), '2026-12-29');
  assert.match(futuro.message, /vence em 01\/01\/2027/);
  const [hoje] = plan(db([sub('a', '2027-01-01')]), '2027-01-01');
  assert.match(hoje.message, /vence hoje\./);
  const [passado] = plan(db([sub('a', '2027-01-01')]), '2027-01-02');
  assert.equal(passado.unitvStage, 'vencido');
  assert.match(passado.message, /venceu ontem\./);
  assert.doesNotMatch(passado.message, /tem vencimento/);
  // Sem parênteses, só o valor em negrito (02/01/2027).
  assert.doesNotMatch(futuro.message, /[()]/);
  assert.doesNotMatch(passado.message, /[()]/);
  assert.match(passado.message, /plano mensal de \*R\$\s?30,00\*/);
  assert.equal(un.unitvVencimentoPhrase('2027-01-01', '2026-12-29'), 'vence em 01/01/2027');
  assert.equal(un.unitvVencimentoPhrase('2027-01-01', '2027-01-01'), 'vence hoje');
  assert.equal(un.unitvVencimentoPhrase('2027-01-02', '2027-01-01'), 'vence amanhã');
  assert.equal(un.unitvVencimentoPhrase('2027-01-01', '2027-01-02'), 'venceu ontem');
  assert.equal(un.unitvVencimentoPhrase('2027-01-01', '2027-01-03'), 'venceu em 01/01/2027');
});

t('pendente segurado atravessa o vencimento: texto reescrito', () => {
  const d = db([sub('a', '2027-01-01')]);
  const [aviso] = plan(d, '2027-01-01'); // nasce "vence hoje"
  const comPendente = db(d.subscriptions, [aviso]);
  // No mesmo dia, nada muda.
  assert.deepEqual(un.refreshUnitvNoticeMessages(comPendente, '2027-01-01'), []);
  // No dia seguinte, vira "venceu em", preservando o resto.
  const [fix] = un.refreshUnitvNoticeMessages(comPendente, '2027-01-02');
  assert.equal(fix.id, aviso.id);
  assert.match(fix.message, /venceu ontem/);
  assert.doesNotMatch(fix.message, /vence hoje/);
  // Texto antigo "tem vencimento em" também é corrigido.
  const antigo = { ...aviso, message: aviso.message.replace(/vence hoje/, 'tem vencimento em 01/01/2027') };
  const [fix2] = un.refreshUnitvNoticeMessages(db(d.subscriptions, [antigo]), '2027-01-02');
  assert.match(fix2.message, /venceu ontem/);
  // Enviado/descartado não se reescreve.
  assert.deepEqual(un.refreshUnitvNoticeMessages(db(d.subscriptions, [{ ...aviso, status: 'enviado' }]), '2027-01-02'), []);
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
  // Pendente já nascido fica segurado ao virar o dia (feriado/PC
  // desligado), até o teto de retenção de 4 dias.
  const d = db([sub('a', '2027-01-01')]);
  const [pendente] = plan(d);
  assert.deepEqual(un.staleUnitvNoticeIds(db(d.subscriptions, [pendente]), '2026-12-30'), []);
  assert.deepEqual(un.staleUnitvNoticeIds(db(d.subscriptions, [pendente]), '2027-01-02'), []); // idade 4
  assert.deepEqual(un.staleUnitvNoticeIds(db(d.subscriptions, [pendente]), '2027-01-03'), [pendente.id]); // idade 5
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

t('fechamento da loja: segura 31/12 17h até sábado 02/01 8h, sem perder', () => {
  // 31/12/2026 16h59 Brasília ainda aberto; 17h fechou.
  assert.equal(un.isStoreClosed(new Date('2026-12-31T19:59:00Z')), false);
  assert.equal(un.isStoreClosed(new Date('2026-12-31T20:00:00Z')), true);
  assert.equal(un.isUnitvSendTime(new Date('2026-12-31T20:30:00Z')), false); // 17h30, seria comercial
  // 01/01/2027 feriado (sexta) 10h: segurado.
  assert.equal(un.isStoreClosed(new Date('2027-01-01T13:00:00Z')), true);
  assert.equal(un.isUnitvSendTime(new Date('2027-01-01T13:00:00Z')), false);
  // Sábado 02/01 7h59 ainda segurado; 8h reabre e sai.
  assert.equal(un.isStoreClosed(new Date('2027-01-02T10:59:00Z')), true);
  assert.equal(un.isStoreClosed(new Date('2027-01-02T11:00:00Z')), false);
  assert.equal(un.isUnitvSendTime(new Date('2027-01-02T11:00:00Z')), true);
});

t('fechamento: produção segura todos; teste só libera aviso de OS', () => {
  const feriado = new Date('2027-01-01T19:00:00Z'); // 01/01 16h Brasília
  const os = { id: 'abc123', kind: 'os' };
  // Aviso de OS real nasce SEM kind (ausente = OS) e a leitura da
  // nuvem também não preenche — era o furo de 01/01/2027 16h16.
  const osSemKind = { id: 'def456' };
  const unitv = { id: 'unitv-x-2027-01-01-hoje', kind: 'unitv' };
  const shof = { id: 'shof-os-10501-pronto' };
  const lembrete = { id: 'ghi789', kind: 'os', reminderType: 'os-parada' };
  assert.equal(un.closureHoldsAutoNotice(os, false, feriado), true);
  assert.equal(un.closureHoldsAutoNotice(osSemKind, false, feriado), true);
  assert.equal(un.closureHoldsAutoNotice(unitv, false, feriado), true);
  assert.equal(un.closureHoldsAutoNotice(os, true, feriado), false);
  assert.equal(un.closureHoldsAutoNotice(osSemKind, true, feriado), false);
  // No teste, UniTV/SHOficina/lembrete seguem segurados: nada para
  // cliente real pelo WhatsApp pessoal.
  assert.equal(un.closureHoldsAutoNotice(unitv, true, feriado), true);
  assert.equal(un.closureHoldsAutoNotice(shof, true, feriado), true);
  assert.equal(un.closureHoldsAutoNotice(lembrete, true, feriado), true);
  const aberto = new Date('2027-01-02T15:00:00Z'); // sábado 12h
  assert.equal(un.closureHoldsAutoNotice(osSemKind, false, aberto), false);
  assert.equal(un.closureHoldsAutoNotice(unitv, false, aberto), false);
});

t('feriado: aviso segurado sai na volta do PC, dentro da retenção', () => {
  // Nasce 31/12 (vence hoje), loja fechada 31/12 e 01/01, PC volta
  // sábado 02/01 de manhã: sai segurado, uma vez só.
  const d = db([sub('a', '2026-12-31')]);
  const [aviso] = plan(d, '2026-12-31');
  assert.equal(aviso.unitvStage, 'hoje');
  const comPendente = db(d.subscriptions, [aviso]);
  assert.deepEqual(un.staleUnitvNoticeIds(comPendente, '2027-01-01'), []);
  assert.equal(un.unitvNoticeSendable(aviso, comPendente, '2027-01-02', new Date('2027-01-02T13:00:00Z')), true);
  // Fora de horário comercial continua segurado, sem descartar.
  assert.equal(un.unitvNoticeSendable(aviso, comPendente, '2027-01-02', new Date('2027-01-02T23:30:00Z')), false);
  assert.deepEqual(un.staleUnitvNoticeIds(comPendente, '2027-01-02'), []);
  // Teto: 05/01 (idade 5) não sai mais e é descartado.
  assert.equal(un.unitvNoticeSendable(aviso, comPendente, '2027-01-05', new Date('2027-01-05T13:00:00Z')), false);
  assert.deepEqual(un.staleUnitvNoticeIds(comPendente, '2027-01-05'), [aviso.id]);
  // Nasce "vence hoje"; segurado até 02/01, o texto é reescrito
  // para "venceu em" antes de sair (02/01/2027).
  assert.match(aviso.message, /vence hoje\./);
  const [fix] = un.refreshUnitvNoticeMessages(comPendente, '2027-01-02');
  assert.match(fix.message, /venceu em 31\/12\/2026/);
  // Renovou enquanto segurado: descarta, não cobra ciclo morto.
  const renovado = db([sub('a', '2027-01-31')], [aviso]);
  assert.deepEqual(un.staleUnitvNoticeIds(renovado, '2027-01-02'), [aviso.id]);
  assert.equal(un.unitvNoticeSendable(aviso, renovado, '2027-01-02', new Date('2027-01-02T13:00:00Z')), false);
  // Nascimento continua exato: abrir só na volta não cria retroativo.
  assert.equal(plan(db([sub('b', '2026-12-31')]), '2027-01-02').length, 0);
});

t('etapa posterior assume e segura a anterior retida', () => {
  const d = db([sub('a', '2027-01-01')]);
  const [vencendo] = plan(d); // nasce 29/12
  const [hoje] = plan(db(d.subscriptions, [vencendo]), '2027-01-01');
  const ambos = db(d.subscriptions, [vencendo, hoje]);
  assert.deepEqual(un.staleUnitvNoticeIds(ambos, '2027-01-01'), [vencendo.id]);
  assert.equal(un.unitvNoticeSendable(vencendo, ambos, '2027-01-01', new Date('2027-01-01T13:00:00Z')), false);
  // 01/01 feriado, loja fechada: segura; sábado 02/01 10h sai.
  assert.equal(un.unitvNoticeSendable(hoje, ambos, '2027-01-01', new Date('2027-01-01T13:00:00Z')), false);
  assert.equal(un.unitvNoticeSendable(hoje, ambos, '2027-01-02', new Date('2027-01-02T13:00:00Z')), true);
});

t('envio exige ciclo atual e retenção; aviso velho demais não sai', () => {
  const d = db([sub('a', '2026-12-29')]);
  const [aviso] = plan(d);
  const manha = new Date('2026-12-29T13:00:00Z');
  assert.equal(un.unitvNoticeSendable(aviso, d, TODAY, manha), true);
  assert.equal(un.unitvNoticeSendable(aviso, d, TODAY, new Date('2026-12-29T23:30:00Z')), false);
  const renovado = db([sub('a', '2027-01-29')], [aviso]);
  assert.equal(un.unitvNoticeSendable(aviso, renovado, TODAY, manha), false);
  assert.equal(un.unitvNoticeSendable(aviso, d, '2027-01-10', manha), false);
  // Dia seguinte o aviso "hoje" segurado ainda sai (retenção);
  // passado o teto de 4 dias, não sai mais.
  assert.equal(un.unitvNoticeSendable(aviso, d, '2026-12-30', manha), true);
  assert.equal(un.unitvNoticeSendable(aviso, d, '2027-01-02', new Date('2027-01-02T13:00:00Z')), true);
  assert.equal(un.unitvNoticeSendable(aviso, d, '2027-01-03', new Date('2027-01-03T13:00:00Z')), false);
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
  // Sem lista de avisos do Dono (02/01/2027): fica o sinal da fila e
  // a aba Mensagens UniTV.
  const notices = readFileSync('src/components/Notifications.tsx', 'utf8');
  assert.doesNotMatch(notices, /avisos aguardando envio/);
  assert.match(notices, /Mensagens UniTV/);
});

t('modelos editáveis: padrão reproduz o texto atual e salvo vale no aviso novo', () => {
  const [padrao] = plan(db([sub('a', '2027-01-01')]));
  assert.match(padrao.message, /plano mensal de \*R\$\s?30,00\*, vence em 01\/01\/2027/);
  const d = db([sub('a', '2027-01-01')], [], {
    templates: { 'unitv:vencendo': 'Oi {nome}, seu UniTV {plano} de *{valor}* {vencimento} ({data}). {loja}' },
  });
  const [editado] = plan(d);
  assert.match(editado.message, /^Oi Cliente, seu UniTV mensal de \*R\$\s?30,00\* vence em 01\/01\/2027 \(01\/01\/2027\)\./);
});

t('modelo inválido não quebra: variável errada/usuário/senha volta ao padrão', () => {
  assert.match(un.unitvTemplateError('Oi {senha}'), /nunca/);
  assert.match(un.unitvTemplateError('Oi {usuario}'), /nunca/);
  assert.match(un.unitvTemplateError('Oi {xyz}'), /desconhecida/);
  assert.match(un.unitvTemplateError('   '), /vazia/);
  assert.equal(un.unitvTemplateError(un.DEFAULT_UNITV_TEMPLATES.hoje), null);
  const d = db([sub('a', '2026-12-29')], [], {
    templates: { 'unitv:hoje': 'login {usuario} senha {senha}' },
  });
  const [aviso] = plan(d);
  assert.doesNotMatch(aviso.message, /usuario\.teste|\{senha\}/);
  assert.match(aviso.message, /vence hoje/);
});

t('prévia da aba usa tempo certo por etapa', () => {
  const loja = "Kactu's Assistência Técnica";
  assert.match(un.unitvTemplatePreview(un.DEFAULT_UNITV_TEMPLATES.vencendo, 'vencendo', loja, undefined, TODAY), /vence em 01\/01\/2027/);
  assert.match(un.unitvTemplatePreview(un.DEFAULT_UNITV_TEMPLATES.hoje, 'hoje', loja, undefined, TODAY), /vence hoje/);
  assert.match(un.unitvTemplatePreview(un.DEFAULT_UNITV_TEMPLATES.vencido, 'vencido', loja, undefined, TODAY), /venceu ontem/);
  const notices = readFileSync('src/components/Notifications.tsx', 'utf8');
  assert.match(notices, /Mensagens UniTV/);
  assert.match(notices, /Voltar ao padrão/);
  assert.match(notices, /saveUnitvTemplates/);
});

console.log(`\n${n} testes de avisos UniTV passaram.`);
