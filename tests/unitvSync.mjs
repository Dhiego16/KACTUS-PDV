// Testes da importação automática UniTV + confirmação de renovação
// (30/12/2026): pacote sem senha, mescla sem duplicar/apagar/misturar
// com cliente da assistência, renovação só-painel detectada sem caixa
// e confirmação de WhatsApp idempotente. Gateway é MOCK de fetch —
// nenhuma mensagem real é enviada.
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
const unitv = await bundle('src/unitvSync.ts', 'kactus-unitv-sync-test.mjs');
const subs = await bundle('src/subscriptions.ts', 'kactus-subs-unitv-test.mjs');

let n = 0;
const t = async (name, fn) => { n += 1; await fn(); console.log(`ok ${n} — ${name}`); };

const pacote = {
  formato: 'kactus-pdv-unitv-v1',
  arquivo: 'contas.xlsx',
  geradoEm: '2026-12-30T10:00:00.000Z',
  assinantes: [
    { usuario: 'Joao.Silva', nome: 'João Silva', telefone: '(62) 99999-0001', vencimento: '2027-01-28', criacao: '2026-11-28', senha: 'NAO-IMPORTAR' },
    { usuario: 'maria', nome: 'Maria Souza', telefone: '62999990002', vencimento: '28/02/2027' },
    { usuario: '', nome: 'Sem Usuário', telefone: '', vencimento: '2027-01-01' },
    { usuario: 'semdata', nome: 'Sem Data', telefone: '', vencimento: 'lixo' },
  ],
};

await t('pacote: converte, ignora senha e linha inválida, aceita data BR', () => {
  const lido = unitv.parseUnitvPacote(pacote);
  assert.ok(lido);
  assert.equal(lido.records.length, 2);
  assert.equal(lido.ignorados, 2);
  assert.equal(JSON.stringify(lido).includes('NAO-IMPORTAR'), false);
  assert.equal(lido.records[0].phone, '62999990001');
  assert.equal(lido.records[1].expiresAt, '2027-02-28');
  assert.equal(unitv.parseUnitvPacote({ formato: 'outro', assinantes: [] }), null);
  // Resposta embrulhada { hashArquivo, arquivo, pacote } também vale.
  const resp = unitv.parseUnitvPacoteResposta({ hashArquivo: 'abc', arquivo: 'contas.xlsx', pacote });
  assert.equal(resp.hashArquivo, 'abc');
  assert.equal(resp.pacote.records.length, 2);
});

let seq = 0;
const opts = { nowISO: '2026-12-30T13:00:00.000Z', uid: () => 'id' + (++seq) };

await t('mescla: novo entra mensal R$ 30, reimportar não duplica nem conta atualização', () => {
  const records = unitv.parseUnitvPacote(pacote).records;
  const primeira = subs.mergeUnitvAutoImport({ subscriptions: [] }, records, opts);
  assert.equal(primeira.novos, 2);
  assert.equal(primeira.atualizados, 0);
  assert.equal(primeira.total, 2);
  assert.equal(primeira.subscriptions[0].price, 30);
  assert.equal(primeira.subscriptions[0].plan, 'mensal');
  assert.equal(primeira.subscriptions[0].customerId, undefined);
  assert.equal('customers' in primeira, false);
  assert.equal(JSON.stringify(primeira).includes('NAO-IMPORTAR'), false);

  const segunda = subs.mergeUnitvAutoImport(primeira, records, opts);
  assert.equal(segunda.novos, 0);
  assert.equal(segunda.atualizados, 0);
  assert.equal(segunda.subscriptions.length, 2);
  assert.deepEqual(segunda.renovadosDoPainel, []);
});

await t('mescla: casa usuário normalizado, atualiza nome/telefone, preserva plano/valor e quem sumiu', () => {
  const atual = {
    subscriptions: [
      { id: 'a', name: 'João', phone: '62999990001', plan: 'trimestral', price: 90, startedAt: '2026-10-28', expiresAt: '2027-01-28', username: 'joao.silva', createdAt: '' },
      { id: 'b', name: 'Sumiu Da Exportação', phone: '62999990009', plan: 'mensal', price: 30, startedAt: '2026-12-01', expiresAt: '2027-01-01', username: 'sumiu', createdAt: '' },
    ],
  };
  const records = [{
    name: 'João Silva', phone: '62988880001', username: ' JOAO.SILVA ',
    startedAt: '2026-11-28', expiresAt: '2027-01-28',
  }];
  const r = subs.mergeUnitvAutoImport(atual, records, opts);
  assert.equal(r.novos, 0);
  assert.equal(r.atualizados, 1);
  assert.equal(r.subscriptions.length, 2);
  const joao = r.subscriptions.find((s) => s.id === 'a');
  assert.equal(joao.name, 'João Silva');
  assert.equal(joao.phone, '62988880001');
  assert.equal(joao.plan, 'trimestral');
  assert.equal(joao.price, 90);
  assert.ok(r.subscriptions.find((s) => s.id === 'b'));
  assert.deepEqual(r.renovadosDoPainel, []);
});

await t('renovação só-painel: vencimento maior marca origem painel, sem venda/caixa', () => {
  const atual = {
    subscriptions: [{
      id: 'a', name: 'João Silva', phone: '62999990001', plan: 'mensal', price: 30,
      startedAt: '2026-11-28', expiresAt: '2026-12-28', username: 'joao.silva', createdAt: '',
    }],
  };
  const records = [{
    name: 'João Silva', phone: '62999990001', username: 'joao.silva',
    startedAt: '2026-12-28', expiresAt: '2027-01-28',
  }];
  const r = subs.mergeUnitvAutoImport(atual, records, opts);
  assert.equal(r.atualizados, 1);
  assert.equal(r.renovadosDoPainel.length, 1);
  assert.equal(r.renovadosDoPainel[0].vencimentoAnterior, '2026-12-28');
  assert.equal(r.renovadosDoPainel[0].vencimento, '2027-01-28');
  const joao = r.subscriptions[0];
  assert.equal(joao.expiresAt, '2027-01-28');
  assert.equal(joao.lastRenewalSource, 'painel');
  assert.equal(joao.lastRenewedAt, opts.nowISO);
  // Nenhuma venda/caixa é produzida pela detecção.
  assert.ok(!('sales' in r) && !('cashSessions' in r));

  // Reimportar o mesmo arquivo: vencimento igual, não detecta de novo.
  const deNovo = subs.mergeUnitvAutoImport(r, records, opts);
  assert.deepEqual(deNovo.renovadosDoPainel, []);
  assert.equal(deNovo.atualizados, 0);
});

await t('vencimento menor não regride e igual não marca renovação', () => {
  const atual = {
    subscriptions: [{
      id: 'a', name: 'João Silva', phone: '62999990001', plan: 'mensal', price: 30,
      startedAt: '2026-12-28', expiresAt: '2027-01-28', username: 'joao.silva', createdAt: '',
      lastRenewalSource: 'pdv',
    }],
  };
  const menor = subs.mergeUnitvAutoImport(atual, [{
    name: 'João Silva', phone: '62999990001', username: 'joao.silva',
    startedAt: '2026-11-28', expiresAt: '2026-12-28',
  }], opts);
  assert.equal(menor.subscriptions[0].expiresAt, '2027-01-28');
  assert.equal(menor.subscriptions[0].lastRenewalSource, 'pdv');
  assert.deepEqual(menor.renovadosDoPainel, []);
  assert.equal(menor.atualizados, 0);
});

await t('status: pendente manda, hash compara, sem hash devolve null', () => {
  const base = unitv.normalizarUnitvStatus({
    ativo: true, arquivo: 'contas.xlsx', hashArquivo: 'novo', hashAplicado: 'velho',
    ultimaImportacaoEm: '2026-12-30T10:05:00.000Z',
    ultimoResumo: { novos: 1, atualizados: 2, total: 87, renovadosDoPainel: 1 },
    avisos: [{ idempotencyKey: 'k1', nome: 'João', vencimento: '2027-01-28', estado: 'enviado' }],
  });
  assert.equal(unitv.unitvPendente(base), true);
  assert.equal(base.ultimoResumo.renovadosDoPainel, 1);
  assert.equal(base.avisos[0].estado, 'enviado');
  assert.equal(unitv.unitvPendente({ ...base, pendente: false }), false);
  assert.equal(unitv.unitvPendente({ ...base, hashAplicado: 'novo' }), false);
  assert.equal(unitv.unitvPendente({ ...base, hashArquivo: null, hashAplicado: null }), null);
  assert.equal(unitv.unitvPendente({ ...base, ativo: false }), false);
});

// ── Mock do programinha ─────────────────────────────────────────────
const cfg = { ativo: true, endereco: 'http://127.0.0.1:3333', chave: 'chave-teste' };
const chamadas = [];
const chavesEnviadas = new Set();
let mensagensReais = 0;
let modoGateway = 'ok'; // ok | segurado | fechado | outro-pc
const fetchOriginal = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const rota = String(url).replace(cfg.endereco, '');
  chamadas.push({ rota, init });
  if (modoGateway === 'fechado') throw new TypeError('fetch failed');
  const json = (corpo, status = 200) => new Response(JSON.stringify(corpo), {
    status, headers: { 'Content-Type': 'application/json' },
  });
  if (rota === '/status') {
    return json({ conectado: true, pareado: true, numero: '62999990000', naFila: 0, pcId: 'pc-loja', nomePc: 'PC da loja', oficial: modoGateway !== 'outro-pc' });
  }
  if (rota === '/unitv/status') {
    return json({
      ativo: true, pasta: 'Downloads', arquivo: 'contas.xlsx', hashArquivo: 'novo',
      hashAplicado: 'velho', pendente: true,
      ultimaImportacaoEm: '2026-12-30T10:05:00.000Z',
      ultimoResumo: { novos: 0, atualizados: 1, total: 87, renovadosDoPainel: 1 },
      avisos: [...chavesEnviadas].map((k) => ({ idempotencyKey: k, estado: 'enviado' })),
    });
  }
  if (rota === '/unitv/pacote') {
    return json({ hashArquivo: 'novo', arquivo: 'contas.xlsx', pacote });
  }
  if (rota === '/unitv/ack') return json({ ok: true });
  if (rota === '/unitv/renovacao-aviso') {
    const corpo = JSON.parse(init.body);
    // Idempotência do programinha: mesma chave não manda de novo.
    if (chavesEnviadas.has(corpo.idempotencyKey)) {
      return json({ estado: 'duplicado' });
    }
    chavesEnviadas.add(corpo.idempotencyKey);
    mensagensReais += 1;
    return json({ estado: modoGateway === 'segurado' ? 'segurado' : 'enviado' });
  }
  return json({ erro: 'rota desconhecida' }, 404);
};

try {
  await t('gateway mock: status/pacote/ack com a mesma chave X-Chave', async () => {
    const status = await unitv.unitvStatus(cfg);
    assert.equal(status.pendente, true);
    const resposta = await unitv.unitvPacote(cfg);
    assert.equal(resposta.hashArquivo, 'novo');
    assert.equal(resposta.pacote.records.length, 2);
    await unitv.unitvAck(cfg, {
      hashArquivo: 'novo', arquivo: 'contas.xlsx',
      resumo: { novos: 0, atualizados: 1, total: 2, renovadosDoPainel: 1 },
    });
    const ack = chamadas.find((c) => c.rota === '/unitv/ack');
    assert.equal(ack.init.headers['X-Chave'], 'chave-teste');
    assert.deepEqual(JSON.parse(ack.init.body).resumo, {
      novos: 0, atualizados: 1, total: 2, renovadosDoPainel: 1,
    });
  });

  await t('confirmação: corpo só com chave/telefone/nome/vencimento, sem usuário/senha', async () => {
    const r = await unitv.enviarConfirmacaoRenovacao(cfg, {
      username: 'Joao.Silva', nome: 'João Silva', telefone: '(62) 99999-0001', vencimento: '2027-01-28',
    }, { oficialId: 'pc-loja' });
    assert.equal(r.estado, 'enviado');
    assert.equal(r.idempotencyKey, 'unitv-renovacao-joao.silva-2027-01-28');
    const chamada = chamadas.filter((c) => c.rota === '/unitv/renovacao-aviso').at(-1);
    const corpo = JSON.parse(chamada.init.body);
    assert.deepEqual(Object.keys(corpo).sort(), ['idempotencyKey', 'nome', 'telefone', 'vencimento']);
    assert.equal(corpo.telefone, '62999990001');
    assert.equal(corpo.vencimento, '2027-01-28');
    assert.equal(JSON.stringify(corpo).includes('joao.silva'), true); // só dentro da chave
    assert.equal('usuario' in corpo || 'senha' in corpo, false);
    assert.equal(mensagensReais, 1);
  });

  await t('sem duplicar: mesma renovação de novo usa a mesma chave e não manda outra mensagem', async () => {
    // Clique duplo / importação detectando a mesma renovação do PDV.
    const r = await unitv.enviarConfirmacaoRenovacao(cfg, {
      username: 'joao.silva', nome: 'João Silva', telefone: '62999990001', vencimento: '2027-01-28',
    }, { oficialId: 'pc-loja' });
    assert.equal(r.estado, 'enviado');
    assert.equal(r.duplicado, true);
    assert.equal(mensagensReais, 1);

    // Renovação só-painel de outro assinante: confirma uma vez.
    const confirmacoes = await unitv.confirmarRenovacoesDoPainel(cfg, [{
      subscriptionId: 'b', username: 'maria', name: 'Maria Souza',
      phone: '62999990002', vencimentoAnterior: '2026-12-28', vencimento: '2027-02-28',
    }], { oficialId: 'pc-loja' });
    assert.equal(confirmacoes[0].estado, 'enviado');
    assert.equal(mensagensReais, 2);
  });

  await t('fora do horário comercial: estado segurado volta para a tela', async () => {
    modoGateway = 'segurado';
    const r = await unitv.enviarConfirmacaoRenovacao(cfg, {
      username: 'ana', nome: 'Ana', telefone: '62999990003', vencimento: '2027-03-01',
    }, { oficialId: 'pc-loja' });
    assert.equal(r.estado, 'segurado');
    assert.match(unitv.rotuloEstadoConfirmacao(r.estado), /horário comercial/);
    modoGateway = 'ok';
  });

  await t('PC que não é o enviador oficial não chama a rota de aviso', async () => {
    const antes = chamadas.filter((c) => c.rota === '/unitv/renovacao-aviso').length;
    const r = await unitv.enviarConfirmacaoRenovacao(cfg, {
      username: 'bia', nome: 'Bia', telefone: '62999990004', vencimento: '2027-03-01',
    }, { oficialId: 'pc-outro' });
    assert.equal(r.estado, 'falha');
    assert.match(r.motivo, /enviador oficial/);
    assert.equal(chamadas.filter((c) => c.rota === '/unitv/renovacao-aviso').length, antes);
  });

  await t('programinha fechado ou sem telefone: falha visível, sem lançar', async () => {
    modoGateway = 'fechado';
    const r = await unitv.enviarConfirmacaoRenovacao(cfg, {
      username: 'caio', nome: 'Caio', telefone: '62999990005', vencimento: '2027-03-01',
    }, { oficialId: 'pc-loja' });
    assert.equal(r.estado, 'falha');
    assert.match(r.motivo, /programinha/);
    modoGateway = 'ok';

    const semTelefone = await unitv.enviarConfirmacaoRenovacao(cfg, {
      username: 'duda', nome: 'Duda', telefone: '', vencimento: '2027-03-01',
    }, { oficialId: 'pc-loja' });
    assert.equal(semTelefone.estado, 'falha');
    assert.match(semTelefone.motivo, /telefone/);

    const semConfig = await unitv.enviarConfirmacaoRenovacao(
      { ativo: false, endereco: cfg.endereco, chave: '' },
      { username: 'duda', nome: 'Duda', telefone: '62999990006', vencimento: '2027-03-01' },
    );
    assert.equal(semConfig.estado, 'falha');
  });
} finally {
  globalThis.fetch = fetchOriginal;
}

await t('telas: lembrete do painel, laço no App e painel em Dados da loja', () => {
  const subsTela = readFileSync('src/components/Subscriptions.tsx', 'utf8');
  assert.match(subsTela, /Renovar aqui só atualiza o controle\/caixa do PDV — não renova no painel UniTV\./);
  assert.match(subsTela, /enviarConfirmacaoRenovacao/);
  assert.match(subsTela, /disabled=\{renewBusy\}/);
  assert.match(subsTela, /renovado pelo painel/);
  assert.match(subsTela, /Confirmações de renovação no WhatsApp/);
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /sincronizarUnitv/);
  assert.match(app, /mergeUnitvAutoImport/);
  assert.match(app, /confirmarRenovacoesDoPainel/);
  const dados = readFileSync('src/components/Notifications.tsx', 'utf8');
  assert.match(dados, /Importação automática do UniTV/);
  assert.match(dados, /Última importação:/);
  assert.match(dados, /clientes, OS e vendas de aparelho de 01\/01\/2026 em diante/);
  assert.equal(dados.includes('OS de 2025 em diante'), false);
  assert.equal(dados.includes('produtosNovos'), false);
});

console.log(`\n${n} testes da importação automática UniTV verdes.`);
