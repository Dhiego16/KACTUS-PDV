// Testes do aviso de WhatsApp ao cliente quando a OS cai pela
// sincronização do SHOficina já com status (30/12/2026): só OS nova
// recente ou mudança de status recente, um aviso por OS+status,
// histórico/carga em massa não disparam, sem telefone ou sem valor
// o aviso nasce segurado e visível, fora do horário comercial não
// sai, e PC não oficial não envia. Tudo com mock — nenhuma
// mensagem real é enviada aqui.
import { buildSync } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const dir = join(tmpdir(), 'kactus-shof-notices-test');
mkdirSync(dir, { recursive: true });
buildSync({
  entryPoints: ['src/shoficina.ts', 'src/shofNotices.ts', 'src/whatsappSender.ts', 'src/store.ts'],
  bundle: true, format: 'esm', platform: 'node', outdir: dir,
});
const shof = await import(join(dir, 'shoficina.js') + '?v=' + Date.now());
const notices = await import(join(dir, 'shofNotices.js') + '?v=' + Date.now());
const sender = await import(join(dir, 'whatsappSender.js') + '?v=' + Date.now());
const store = await import(join(dir, 'store.js') + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const TODAY = '2026-12-30';
const NOW = '2026-12-30T15:00:00.000Z'; // 12h em Brasília, quarta
const opts = { today: TODAY, nowISO: NOW };

function pacoteCom(ordens, clientes) {
  return {
    formato: 'kactus-pdv-shoficina-v1', geradoEm: TODAY, origem: 'teste',
    clientes: clientes || [
      { legacyId: '1', name: 'Cliente Um', phone: '62999998888', cpf: '', createdAt: '2026-12-01' },
      { legacyId: '2', name: 'Sem Telefone', phone: '123', cpf: '', createdAt: '2026-12-01' },
    ],
    produtos: [], ordens, aparelhos: [],
  };
}
function ordem(legacyId, legacyCustomerId, entrada, situacao, extra = {}) {
  return {
    legacyId, legacyCustomerId, entrada, saida: '', pronto: '', previsto: '',
    situacao, aparelho: 'Celular', marca: 'Samsung', modelo: 'A15', serie: '',
    defeito: 'Tela quebrada', laudo: '', obsServico: '',
    parts: [{ legacyProductId: '', name: 'Tela', price: 280, qty: 1 }],
    totalPecas: 280, totalMao: 0, totalOutros: 0, somaParts: 280, ...extra,
  };
}
const baseVazia = () => ({
  customers: [], products: [], orders: [], deviceSales: [],
  nextDeviceSaleNumber: 1, notifications: [], settings: store.defaultSettings(),
});
function dbDoResultado(resultado, notifications = []) {
  return {
    customers: resultado.customers, orders: resultado.orders,
    notifications, settings: store.defaultSettings(),
  };
}

t('OS nova recente aguardando aprovação: 1 aviso pendente com telefone e valor', () => {
  const pacote = pacoteCom([ordem('10540', '1', '2026-12-30', 'Aguardando autorização do orçamento')]);
  const r = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  assert.equal(r.osEventos.length, 1);
  assert.equal(r.osEventos[0].tipo, 'nova');
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 1);
  const aviso = plano.avisos[0];
  assert.equal(aviso.id, 'shof-os-10540-aguard-aprovacao');
  assert.equal(aviso.phone, '62999998888');
  assert.equal(aviso.status, 'pendente');
  assert.ok(aviso.message.includes('orçamento'));
  assert.ok(aviso.message.includes('280'));
  assert.ok(aviso.message.includes('OS #10540'));
  // Em horário comercial e status valendo: pode sair pela fila.
  assert.equal(notices.shofNoticeSendable(aviso, dbDoResultado(r, [aviso]), new Date(NOW)), true);
});

t('re-sincronizar o mesmo pacote: nenhum evento, nenhum aviso novo', () => {
  const pacote = pacoteCom([ordem('10540', '1', '2026-12-30', 'Aguardando autorização do orçamento')]);
  const r1 = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  const plano1 = notices.planShofNotices(dbDoResultado(r1), r1.osEventos, TODAY, NOW);
  const r2 = shof.mergeShofSync(r1, pacote, r1.novoEstado, opts);
  assert.deepEqual(r2.osEventos, []);
  const plano2 = notices.planShofNotices(
    dbDoResultado(r2, plano1.avisos), r2.osEventos, TODAY, NOW,
  );
  assert.equal(plano2.avisos.length, 0);
  // Mesmo se o evento reaparecesse, o id determinístico barra.
  const plano3 = notices.planShofNotices(
    dbDoResultado(r2, plano1.avisos), r1.osEventos, TODAY, NOW,
  );
  assert.equal(plano3.avisos.length, 0);
});

t('OS histórica aguardando (entrada antiga): entra arquivada, sem aviso', () => {
  const pacote = pacoteCom([ordem('9000', '1', '2026-03-01', 'Aguardando autorização do orçamento')]);
  const r = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 0);
});

t('OS nova recente já entregue: sem aviso (cliente já retirou)', () => {
  const pacote = pacoteCom([ordem('10541', '1', '2026-12-30', 'Equipamento entregue reparado', { saida: '2026-12-30' })]);
  const r = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 0);
});

t('mudança de status no sync (aguardando -> pronto): aviso novo do status novo', () => {
  const p1 = pacoteCom([ordem('10542', '1', '2026-12-20', 'Aguardando autorização do orçamento')]);
  const r1 = shof.mergeShofSync(baseVazia(), p1, {}, opts);
  const p2 = pacoteCom([ordem('10542', '1', '2026-12-20', 'Equipamento pronto para retirada', { pronto: '2026-12-30' })]);
  const r2 = shof.mergeShofSync(r1, p2, r1.novoEstado, opts);
  assert.equal(r2.orders[0].status, 'Pronto');
  assert.equal(r2.osEventos.length, 1);
  assert.equal(r2.osEventos[0].tipo, 'status');
  const plano = notices.planShofNotices(dbDoResultado(r2), r2.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 1);
  assert.equal(plano.avisos[0].id, 'shof-os-10542-pronto');
  assert.ok(plano.avisos[0].message.includes('pronto'));
});

t('situação "em reparo" mapeia para Em reparo e avisa', () => {
  const pacote = pacoteCom([ordem('10543', '1', '2026-12-29', 'Em reparo')]);
  const r = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  assert.equal(r.orders[0].status, 'Em reparo');
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 1);
  assert.ok(plano.avisos[0].message.includes('em reparo'));
});

t('sem telefone válido: aviso nasce segurado e visível, não sai', () => {
  const pacote = pacoteCom([ordem('10544', '2', '2026-12-30', 'Aguardando autorização do orçamento')]);
  const r = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 1);
  const aviso = plano.avisos[0];
  assert.equal(aviso.phone, '');
  assert.ok(aviso.autoError.startsWith('Segurado:'));
  assert.equal(notices.shofNoticeSendable(aviso, dbDoResultado(r, [aviso]), new Date(NOW)), false);
  // Cadastro corrigido: o reparo libera com o telefone novo.
  const db2 = dbDoResultado(r, [aviso]);
  db2.customers = db2.customers.map((c) => ({ ...c, phone: '62988887777' }));
  const reparos = notices.repararAvisosShof(db2);
  assert.equal(reparos.length, 1);
  assert.equal(reparos[0].phone, '62988887777');
});

t('orçamento sem valor: segurado (nada de R$ 0,00), libera quando o valor aparece', () => {
  const semValor = ordem('10545', '1', '2026-12-30', 'Aguardando autorização do orçamento', {
    parts: [], totalPecas: 0, somaParts: 0,
  });
  const r1 = shof.mergeShofSync(baseVazia(), pacoteCom([semValor]), {}, opts);
  const plano = notices.planShofNotices(dbDoResultado(r1), r1.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 1);
  assert.equal(plano.avisos[0].phone, '');
  assert.ok(plano.avisos[0].autoError.includes('sem valor'));
  // Valor lançado no SHOficina: sync aplica e o reparo libera o aviso.
  const comValor = ordem('10545', '1', '2026-12-30', 'Aguardando autorização do orçamento');
  const r2 = shof.mergeShofSync(r1, pacoteCom([comValor]), r1.novoEstado, opts);
  const reparos = notices.repararAvisosShof(dbDoResultado(r2, plano.avisos));
  assert.equal(reparos.length, 1);
  assert.equal(reparos[0].phone, '62999998888');
  assert.ok(reparos[0].message.includes('280'));
});

t('fora do horário comercial (domingo / noite): segurado na fila', () => {
  const pacote = pacoteCom([ordem('10546', '1', '2026-12-30', 'Aguardando autorização do orçamento')]);
  const r = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  const aviso = plano.avisos[0];
  const db = dbDoResultado(r, [aviso]);
  // Quarta 23h de Brasília = quinta 02h UTC.
  assert.equal(notices.shofNoticeSendable(aviso, db, new Date('2026-12-31T02:00:00.000Z')), false);
  // Domingo 10h de Brasília = 13h UTC (03/01/2027 é domingo).
  assert.equal(notices.shofNoticeSendable(aviso, db, new Date('2027-01-03T13:00:00.000Z')), false);
  // Sábado 10h de Brasília sai.
  assert.equal(notices.shofNoticeSendable(aviso, db, new Date('2027-01-02T13:00:00.000Z')), true);
});

t('PC não oficial não envia (trava do enviador único)', () => {
  assert.equal(sender.senderGate('pc-oficial', 'pc-outro').pode, false);
  assert.equal(sender.senderGate('pc-oficial', 'pc-oficial').pode, true);
});

t('carga em massa: mais de 20 OS recentes de uma vez, nenhum aviso', () => {
  const ordens = Array.from({ length: 25 }, (_, i) =>
    ordem(String(10600 + i), '1', '2026-12-30', 'Aguardando autorização do orçamento'));
  const r = shof.mergeShofSync(baseVazia(), pacoteCom(ordens), {}, opts);
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  assert.equal(plano.avisos.length, 0);
  assert.equal(plano.ignorados.length, 25);
});

t('conflito (mudou dos dois lados): PDV ganha e nenhum aviso nasce', () => {
  const p1 = pacoteCom([ordem('10547', '1', '2026-12-20', 'Aguardando autorização do orçamento')]);
  const r1 = shof.mergeShofSync(baseVazia(), p1, {}, opts);
  // PDV mexeu no status; SHOficina também mudou a situação.
  const base = structuredClone(r1);
  base.orders[0].status = 'Em reparo';
  const p2 = pacoteCom([ordem('10547', '1', '2026-12-20', 'Equipamento pronto para retirada', { pronto: '2026-12-30' })]);
  const r2 = shof.mergeShofSync(base, p2, r1.novoEstado, opts);
  assert.equal(r2.conflitos.length, 1);
  assert.equal(r2.orders[0].status, 'Em reparo');
  assert.deepEqual(r2.osEventos, []);
});

t('aviso pendente cujo status não vale mais é descartado', () => {
  const pacote = pacoteCom([ordem('10548', '1', '2026-12-30', 'Aguardando autorização do orçamento')]);
  const r = shof.mergeShofSync(baseVazia(), pacote, {}, opts);
  const plano = notices.planShofNotices(dbDoResultado(r), r.osEventos, TODAY, NOW);
  const db = dbDoResultado(r, plano.avisos);
  db.orders = db.orders.map((o) => ({ ...o, status: 'Em reparo' }));
  assert.deepEqual(notices.staleShofNoticeIds(db), ['shof-os-10548-aguard-aprovacao']);
  assert.equal(notices.shofNoticeSendable(plano.avisos[0], db, new Date(NOW)), false);
});

console.log(`\n${n} testes do aviso SHOficina passaram.`);
