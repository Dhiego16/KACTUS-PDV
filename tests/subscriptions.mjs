// Testes da aba Assinaturas UniTV (28/12/2026): status por vencimento,
// renovação, resumo, WhatsApp, sincronização da coleção nova e dos
// créditos, backup/normalização e regras do Firestore.
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const bundle = (entry, name) => {
  const out = join(tmpdir(), name);
  buildSync({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out });
  return import(out + '?v=' + Date.now());
};
const subs = await bundle('src/subscriptions.ts', 'kactus-subs-test.mjs');
const store = await bundle('src/store.ts', 'kactus-store-subs-test.mjs');
const cloud = await bundle('src/cloudSync.ts', 'kactus-cloud-subs-test.mjs');

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

const TODAY = '2026-12-28';
const mk = (expiresAt, plan = 'mensal') => ({
  id: 's-' + expiresAt + plan, customerId: 'c1', plan, price: 35,
  startedAt: '2026-11-28', expiresAt, username: 'joao.silva',
  createdAt: '2026-11-28T12:00:00.000Z',
});

t('status: ativo fora da janela, vencendo em 3 dias/hoje, vencido', () => {
  assert.deepEqual(
    [subs.subscriptionStatus(mk('2027-02-15'), TODAY).state,
     subs.subscriptionStatus(mk('2026-12-31'), TODAY).label,
     subs.subscriptionStatus(mk('2026-12-29'), TODAY).label,
     subs.subscriptionStatus(mk('2026-12-28'), TODAY).label,
     subs.subscriptionStatus(mk('2026-12-24'), TODAY).label],
    ['ativo', 'Vence em 3 dias', 'Vence amanhã', 'Vence hoje', 'Vencido há 4 dias'],
  );
});

t('resumo conta categorias exclusivas dos cartões', () => {
  const list = [mk('2027-02-15'), mk('2027-01-20'), mk('2026-12-30'), mk('2026-12-24'), mk('2026-12-20')];
  assert.deepEqual(subs.subscriptionSummary(list, TODAY), { ativos: 2, vencendo: 1, vencidos: 2 });
});

t('renovar ativo empurra do vencimento atual, sem perder dia pago', () => {
  assert.equal(subs.renewalExpiresAt(mk('2026-12-30'), TODAY), '2027-01-30');
  assert.equal(subs.renewalExpiresAt(mk('2026-12-28'), TODAY), '2027-01-28');
});

t('renovar vencido recomeça de hoje; trimestral/anual somam o período', () => {
  assert.equal(subs.renewalExpiresAt(mk('2026-12-24'), TODAY), '2027-01-28');
  assert.equal(subs.renewalExpiresAt(mk('2026-12-24', 'trimestral'), TODAY), '2027-03-28');
  assert.equal(subs.renewalExpiresAt(mk('2027-02-15', 'anual'), TODAY), '2028-02-15');
});

t('renovar baixa crédito do painel sozinho: 1 por mês do plano, sem negativo', () => {
  assert.equal(subs.renewalCreditsCost('mensal'), 1);
  assert.equal(subs.renewalCreditsCost('trimestral'), 3);
  assert.equal(subs.renewalCreditsCost('anual'), 12);
  assert.equal(subs.panelCreditsAfterRenewal(18, 'mensal'), 17);
  assert.equal(subs.panelCreditsAfterRenewal(18, 'trimestral'), 15);
  assert.equal(subs.panelCreditsAfterRenewal(18, 'anual'), 6);
  // Saldo lançado menor que o consumo (ou zerado/nunca lançado): zera,
  // nunca fica negativo.
  assert.equal(subs.panelCreditsAfterRenewal(2, 'trimestral'), 0);
  assert.equal(subs.panelCreditsAfterRenewal(0, 'mensal'), 0);
  assert.equal(subs.panelCreditsAfterRenewal(-5, 'mensal'), 0);
  assert.equal(subs.panelCreditsAfterRenewal(Number.NaN, 'mensal'), 0);
  // A baixa entra no mesmo diff da renovação (venda + vencimento +
  // créditos sobem juntos, sem esperar digitar o novo saldo).
  const db = store.seedDB();
  db.subscriptions.push(mk('2026-12-30'));
  db.panelCredits = 18;
  const next = structuredClone(db);
  next.subscriptions[0].expiresAt = subs.renewalExpiresAt(next.subscriptions[0], TODAY);
  next.panelCredits = subs.panelCreditsAfterRenewal(next.panelCredits, next.subscriptions[0].plan);
  const diff = cloud.diffDB(db, next);
  assert.equal(diff.panelCredits, 17);
  assert.ok(cloud.diffTouchedKeys(diff).includes('meta/panelCredits'));
});

t('fim de mês não estoura: 31/01 + mensal vence 28/02', () => {
  assert.equal(subs.addPlanMonths('2027-01-31', 'mensal'), '2027-02-28');
});

t('validação do cadastro', () => {
  const base = { name: 'João', phone: '62999990000', startedAt: TODAY, expiresAt: '2027-01-28', username: 'joao' };
  assert.equal(subs.validateSubscriptionForm(base), null);
  assert.match(subs.validateSubscriptionForm({ ...base, username: ' ' }), /usuário/);
  assert.match(subs.validateSubscriptionForm({ ...base, name: ' ' }), /nome do assinante/);
  assert.match(subs.validateSubscriptionForm({ ...base, expiresAt: '2026-12-01' }), /antes do início/);
  // Valor padrão fixo: R$ 30 mensal, derivados sem caixa de valor.
  assert.equal(subs.DEFAULT_MONTHLY_PRICE, 30);
  assert.equal(subs.planPrice('mensal'), 30);
  assert.equal(subs.planPrice('trimestral'), 90);
  assert.equal(subs.planPrice('anual'), 360);
});

t('WhatsApp muda com o status e nunca leva senha', () => {
  const vencendo = subs.subscriptionWhatsappMessage(mk('2026-12-30'), 'João Silva', "Kactu's", TODAY);
  assert.match(vencendo, /vence em 2 dias, 30\/12\/2026/);
  const vencido = subs.subscriptionWhatsappMessage(mk('2026-12-24'), 'João Silva', "Kactu's", TODAY);
  assert.match(vencido, /venceu em 24\/12\/2026/);
  const ativo = subs.subscriptionWhatsappMessage(mk('2027-02-15'), 'João Silva', "Kactu's", TODAY);
  // Sem parênteses, só o valor em negrito (02/01/2027).
  for (const m of [vencendo, vencido, ativo]) {
    assert.doesNotMatch(m, /[()]/);
    assert.match(m, /\*R\$\s[\d.,]+\*/);
  }
  assert.match(ativo, /ativa até 15\/02\/2027/);
  assert.equal(subs.renewalItemName(mk('2027-01-28')), 'Assinatura UniTV — Plano Mensal (joao.silva)');
});

t('normalizeDB: backup antigo ganha campos; registro quebrado e senha caem', () => {
  const old = store.normalizeDB({ users: [{ id: 'u', name: 'Dono', role: 'admin' }], settings: {} });
  assert.deepEqual(old.subscriptions, []);
  assert.equal(old.panelCredits, 0);
  const withSubs = store.normalizeDB({
    users: [{ id: 'u', name: 'Dono', role: 'admin' }], settings: {},
    panelCredits: 7.9,
    subscriptions: [
      { ...mk('2027-01-28'), password: 'segredo' },
      // Assinante sem vínculo com a assistência: nome/telefone próprios.
      { id: 'z', name: 'Assinante Um', phone: '62999990001', plan: 'mensal', price: 30, startedAt: TODAY, expiresAt: '2027-01-28', username: 'assinante1', createdAt: '' },
      { id: 'x', customerId: 'c1', username: '', expiresAt: '2027-01-28' },
      { id: 'y', customerId: 'c1', username: 'ana', expiresAt: 'sem-data' },
    ],
  });
  assert.equal(withSubs.subscriptions.length, 2);
  assert.equal('password' in withSubs.subscriptions[0], false);
  assert.equal(withSubs.subscriptions[1].name, 'Assinante Um');
  assert.equal(withSubs.subscriptions[1].phone, '62999990001');
  assert.equal(withSubs.subscriptions[1].customerId, undefined);
  assert.equal(withSubs.panelCredits, 7);
});

t('sincronização: coleção e créditos vão e voltam; diff só do que mudou', () => {
  assert.ok(cloud.COLLECTIONS.includes('subscriptions'));
  const db = store.seedDB();
  db.subscriptions.push(mk('2027-01-28'));
  db.panelCredits = 18;
  const docs = cloud.dbToDocs(db);
  assert.equal(docs.collections.subscriptions['s-2027-01-28mensal'].username, 'joao.silva');
  assert.equal(docs.collections.subscriptions['s-2027-01-28mensal'].dataEpoch, 0);
  assert.deepEqual(docs.panelCredits, { credits: 18, dataEpoch: 0 });
  const back = cloud.docsToDb(docs);
  assert.equal(back.subscriptions.length, 1);
  assert.equal(back.panelCredits, 18);

  const next = structuredClone(db);
  next.panelCredits = 4;
  const diff = cloud.diffDB(db, next);
  assert.equal(diff.panelCredits, 4);
  assert.equal(diff.upserts.length + diff.patches.length + diff.deletes.length, 0);
  assert.equal(cloud.diffIsEmpty(diff), false);
  assert.ok(cloud.diffTouchedKeys(diff).includes('meta/panelCredits'));
  // Diff pendente de créditos entra por cima do snapshot remoto.
  const applied = cloud.applyPendingDiffs(cloud.emptyCloudDocs(), [diff], 0);
  assert.deepEqual(applied.panelCredits, { credits: 4, dataEpoch: 0 });
  // Fila persistida antiga (sem panelCredits) continua legível.
  const parsed = cloud.parseOutbox(JSON.stringify({ v: 1, diffs: [{ dataEpoch: 0, upserts: [], deletes: [], settings: null }] }));
  assert.equal(parsed[0].panelCredits, null);
});

t('limpeza total apaga assinaturas e zera créditos, preservando equipe', () => {
  const db = store.seedDB();
  db.subscriptions.push(mk('2027-01-28'));
  db.panelCredits = 18;
  const cleared = cloud.clearedDB(db, 3);
  assert.deepEqual(cleared.subscriptions, []);
  assert.equal(cleared.panelCredits, 0);
  assert.equal(cleared.users.length, db.users.length);
  assert.equal(cleared.dataEpoch, 3);
});

t('schema Supabase cobre subscriptions e panel_credits com RLS', () => {
  const mig = readFileSync('supabase/migrations/20261230000001_schema_completo.sql', 'utf8');
  assert.match(mig, /create table if not exists public\.subscriptions/);
  assert.match(mig, /create table if not exists public\.panel_credits/);
  assert.match(mig, /execute format\('alter table public\.%I enable row level security'/);
});

t('tela: aba para admin/caixa, excluir só dono, modal e popup intactos', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(readFileSync('src/menuNav.ts', 'utf8'), /id: 'subscriptions', label: 'Assinaturas', short: 'Assin\.', roles: \['admin', 'caixa'\]/);
  assert.match(readFileSync('src/menuNav.ts', 'utf8'), /short: 'Assin\.'/);
  const comp = readFileSync('src/components/Subscriptions.tsx', 'utf8');
  assert.match(comp, /UniTV · controle da loja/);
  assert.match(comp, /Renovar e gerar venda/);
  assert.match(comp, /editing && user\.role === 'admin'/);
  assert.match(comp, /className="modal-backdrop"/);
  const css = readFileSync('src/index.css', 'utf8');
  assert.match(css, /\.modal-backdrop\.popup-backdrop \{ z-index: 90; \}/);
  assert.match(css, /body:has\(\.modal-backdrop\) \.bottom-nav/);
});


t('importação: sem senha, sem juntar com cliente da assistência, valor padrão', () => {
  const rows = [
    ['Revendedor', 'Conta', 'Senha inicial', 'Data de validade da conta', 'Nome do comprador', 'Telefone do comprador', 'Data de criação', 'Nome do pacote'],
    ['loja@', 'user1', 'NAO-IMPORTAR', '2027-01-28 10:00:00', 'Cliente Um', '62 99999-0001', '2026-12-28 10:00:00', 'Plano Basico'],
    ['loja@', 'user2', 'NAO-IMPORTAR', '2026-12-01 10:00:00', '', '', '2026-11-01 10:00:00', 'Plano Basico'],
  ];
  const records = subs.parseSubscriptionImportRows(rows);
  assert.equal(records.length, 2);
  assert.equal(JSON.stringify(records).includes('NAO-IMPORTAR'), false);
  assert.equal(records[1].name, 'user2');
  let seq = 0;
  const opts = { nowISO: '2026-12-28T23:00:00.000Z', uid: () => 'id' + (++seq) };
  const first = subs.mergeSubscriptionImport({ subscriptions: [] }, records, opts);
  assert.equal(first.imported, 2);
  assert.equal(first.subscriptions[0].price, 30);
  // Nome/telefone próprios na assinatura, nenhum vínculo com a assistência.
  assert.equal(first.subscriptions[0].name, 'Cliente Um');
  assert.equal(first.subscriptions[0].phone, '62999990001');
  assert.equal(first.subscriptions[0].customerId, undefined);
  assert.equal('customers' in first, false);
  // Reimportar a mesma planilha atualiza, não duplica.
  const again = subs.mergeSubscriptionImport(first, records, opts);
  assert.equal(again.imported, 0);
  assert.equal(again.updated, 2);
  assert.equal(again.subscriptions.length, 2);
});

t('importação: botão só do dono na aba', () => {
  const comp = readFileSync('src/components/Subscriptions.tsx', 'utf8');
  assert.match(comp, /user\.role === 'admin' && \([\s\S]*?Importar planilha/);
  assert.match(comp, /A senha da planilha não é importada/);
  // Sem caixa de valor e sem juntar assinante com cliente da assistência.
  assert.equal(comp.includes('Valor mensal'), false);
  assert.equal(comp.includes('d.customers.push'), false);
  // result.customers só existe na limpeza dos importados (28/12/2026
  // à noite), nunca na importação.
  assert.ok(comp.includes('applyImportedUnitvCleanup'));
  assert.ok(comp.includes('d.subscriptions = result.subscriptions'));
});

console.log(`\n${n} testes de assinaturas OK`);
