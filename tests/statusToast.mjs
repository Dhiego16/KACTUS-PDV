// Testes do aviso em tempo real de mudança de status de OS (lógica pura, sem React).
// Roda com: node tests/statusToast.mjs  (ou: npm test)
import { buildSync } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const out = join(tmpdir(), 'kactus-statustoast-test.mjs');
buildSync({ entryPoints: ['src/statusToast.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const t = await import(out + '?v=' + Date.now());

const tecnico = { id: 'u-tecnico', name: 'Técnico' };
const caixa = { id: 'u-caixa', name: 'Atendente' };

function notif(id, createdBy, extra = {}) {
  return {
    id,
    orderId: 'o1',
    orderNumber: 1001,
    phone: '(62) 99999-0001',
    message: 'Olá! Seu aparelho está pronto!',
    status: 'pendente',
    createdAt: new Date().toISOString(),
    ...(createdBy ? { createdBy } : {}),
    ...extra,
  };
}

// 1. Atendente recebe aviso criado por outro usuário (técnico)
{
  const { toasts, seen } = t.pickNewToasts([], [notif('n1', tecnico)], new Set(), caixa.id, 'caixa');
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].id, 'n1');
  assert.equal(seen.has('n1'), true);
}

// 2. Dono NÃO recebe mais (02/01/2027: toast de OS só da atendente)
{
  const { toasts } = t.pickNewToasts([], [notif('n1', tecnico)], new Set(), 'u-admin', 'admin');
  assert.equal(toasts.length, 0);
}

// 3. Técnico NÃO recebe toast (o aviso é só para a atendente)
{
  const { toasts, seen } = t.pickNewToasts([], [notif('n1', tecnico)], new Set(), tecnico.id, 'tecnico');
  assert.equal(toasts.length, 0);
  assert.equal(seen.has('n1'), true); // marcado como visto mesmo assim
}

// 4. NÃO dispara no aparelho/usuário que fez a mudança
{
  const { toasts } = t.pickNewToasts([], [notif('n1', caixa)], new Set(), caixa.id, 'caixa');
  assert.equal(toasts.length, 0);
}

// 5. NÃO dispara para avisos antigos (sem createdBy)
{
  const { toasts } = t.pickNewToasts([], [notif('n1')], new Set(), caixa.id, 'caixa');
  assert.equal(toasts.length, 0);
}

// 6. NÃO mostra o mesmo aviso duas vezes (já visto ou já na tela anterior)
{
  const n = notif('n1', tecnico);
  const first = t.pickNewToasts([], [n], new Set(), caixa.id, 'caixa');
  assert.equal(first.toasts.length, 1);
  // Segunda vez com o mesmo id na lista anterior: não é novo
  const second = t.pickNewToasts([n], [n], first.seen, caixa.id, 'caixa');
  assert.equal(second.toasts.length, 0);
  // Nem mesmo sem a lista anterior, se já está nos vistos
  const third = t.pickNewToasts([], [n], first.seen, caixa.id, 'caixa');
  assert.equal(third.toasts.length, 0);
}

// 7. Vários chegando juntos: todos viram toast, em ordem
{
  const list = [notif('n1', tecnico), notif('n2', tecnico), notif('n3', tecnico)];
  const { toasts } = t.pickNewToasts([], list, new Set(), caixa.id, 'caixa');
  assert.deepEqual(toasts.map((x) => x.id), ['n1', 'n2', 'n3']);
}

// 8. markAllAsSeen: na primeira abertura, os existentes ficam vistos sem toast
{
  const seen = t.markAllAsSeen([notif('n1', tecnico), notif('n2')], new Set());
  assert.equal(seen.has('n1'), true);
  assert.equal(seen.has('n2'), true);
  const { toasts } = t.pickNewToasts([], [notif('n1', tecnico)], seen, caixa.id, 'caixa');
  assert.equal(toasts.length, 0);
}

// 9. loadSeenIds/saveSeenIds: ida e volta no armazenamento
{
  const mem = new Map();
  const fake = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v) };
  assert.equal(t.loadSeenIds(fake).size, 0);
  t.saveSeenIds(fake, new Set(['n1', 'n2']));
  assert.deepEqual([...t.loadSeenIds(fake)].sort(), ['n1', 'n2']);
  // Conteúdo inválido não quebra
  mem.set('kactus-pdv-toast-seen-v1', 'não-json');
  assert.equal(t.loadSeenIds(fake).size, 0);
}

// 10. Aviso já enviado NÃO vira toast ao entrar como atendente
// (relato 01/01/2027: enviado automaticamente e a notificação chegava)
{
  for (const extra of [
    { status: 'enviado', sentVia: 'automatico' },
    { status: 'enviado', sentVia: 'manual' },
    { status: 'enviado', sentVia: 'oficial' },
    { status: 'descartado' },
  ]) {
    const { toasts, seen } = t.pickNewToasts(
      [], [notif('n1', tecnico, extra)], new Set(), caixa.id, 'caixa');
    assert.equal(toasts.length, 0, JSON.stringify(extra));
    assert.equal(seen.has('n1'), true); // visto: não volta depois
    const admin = t.pickNewToasts(
      [], [notif('n1', tecnico, extra)], new Set(), 'u-admin', 'admin');
    assert.equal(admin.toasts.length, 0, JSON.stringify(extra));
  }
  // Pendente do mesmo lote continua avisando normalmente
  const mixed = t.pickNewToasts([], [
    notif('n1', tecnico, { status: 'enviado', sentVia: 'automatico' }),
    notif('n2', tecnico),
  ], new Set(), caixa.id, 'caixa');
  assert.deepEqual(mixed.toasts.map((x) => x.id), ['n2']);
}

// 11. pruneSentToasts: toast na tela sai quando o aviso é enviado
{
  const onScreen = [notif('n1', tecnico), notif('n2', tecnico), notif('n3', tecnico)];
  const current = [
    notif('n1', tecnico, { status: 'enviado', sentVia: 'automatico' }),
    notif('n2', tecnico), // continua pendente: fica
    // n3 sumiu da lista: mantém (não é prova de envio)
  ];
  assert.deepEqual(t.pruneSentToasts(onScreen, current).map((x) => x.id), ['n2', 'n3']);
  assert.deepEqual(
    t.pruneSentToasts(onScreen, [notif('n2', tecnico, { status: 'descartado' })])
      .map((x) => x.id),
    ['n1', 'n3']);
}

console.log('statusToast: 11 grupos OK');
