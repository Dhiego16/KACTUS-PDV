import { useEffect, useMemo, useRef, useState } from 'react';
import type { DB, Sale, Subscription, SubscriptionPlan, User } from '../types';
import { brl, fmtDate, todayISO, uid, whatsappLink } from '../store';
import {
  addPlanMonths,
  LOW_CREDITS_THRESHOLD,
  panelCreditsAfterRenewal,
  PLAN_LABELS,
  renewalCreditsCost,
  renewalExpiresAt,
  renewalItemName,
  sortSubscriptions,
  subscriptionStatus,
  subscriptionSummary,
  subscriptionWhatsappMessage,
  mergeSubscriptionImport,
  planPrice,
  parseSubscriptionImportRows,
  validateSubscriptionForm,
} from '../subscriptions';
import { unitvNoticeCounts, unitvNoticesEnabled } from '../unitvNotices';
import { readSpreadsheetRows } from '../xlsxRows';
import { applyImportedUnitvCleanup, planImportedUnitvCleanup } from '../customerSearch';
import { reserveSaleNumber, DataEpochChangedError } from '../cloud';
import { alertPopup, confirmPopup } from '../popupQueue';
import { loadWhatsappConfig } from '../whatsappLocal';
import {
  enviarConfirmacaoRenovacao, loadRegistrosAvisoRenovacao, registrarAvisoRenovacao,
  rotuloEstadoConfirmacao, unitvStatus,
  type RegistroAvisoRenovacao, type UnitvAvisoRenovacao,
} from '../unitvSync';

type Filter = 'todos' | 'vencendo' | 'vencidos';

const PILL: Record<string, string> = { ativo: 'green', vencendo: 'amber', vencido: 'red' };

export default function Subscriptions({
  db,
  update,
  user,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
}) {
  const today = todayISO();
  const [filter, setFilter] = useState<Filter>('todos');
  const [search, setSearch] = useState('');
  const [creditsInput, setCreditsInput] = useState<string | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);

  // Formulário de cadastro/edição (editing = null é cadastro novo).
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Subscription | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [plan, setPlan] = useState<SubscriptionPlan>('mensal');
  const [startedAt, setStartedAt] = useState(today);
  const [expiresAt, setExpiresAt] = useState(() => addPlanMonths(today, 'mensal'));
  const [username, setUsername] = useState('');
  const [formError, setFormError] = useState('');

  // Renovação: modal próprio com forma de pagamento; cancelar não
  // gera venda nem mexe no vencimento.
  const [renewing, setRenewing] = useState<Subscription | null>(null);
  const [payment, setPayment] = useState('Pix');
  const [received, setReceived] = useState(0);
  const [renewBusy, setRenewBusy] = useState(false);

  // WhatsApp: mensagem editável, abertura manual (nunca envio automático).
  const [calling, setCalling] = useState<Subscription | null>(null);
  const [callMessage, setCallMessage] = useState('');

  // Confirmações de renovação no WhatsApp (30/12/2026): registro deste
  // aparelho (vale mesmo com programinha fechado) + últimos avisos do
  // programinha, quando ele responde neste PC.
  const [avisosLocais, setAvisosLocais] = useState<RegistroAvisoRenovacao[]>(
    () => loadRegistrosAvisoRenovacao(),
  );
  const [avisosGateway, setAvisosGateway] = useState<UnitvAvisoRenovacao[]>([]);
  const [reenviando, setReenviando] = useState('');

  useEffect(() => {
    let vivo = true;
    async function carregarAvisos() {
      const cfg = loadWhatsappConfig();
      if (!cfg.ativo || !cfg.chave) return;
      try {
        const status = await unitvStatus(cfg);
        if (vivo) setAvisosGateway(status.avisos);
      } catch { /* programinha fechado/antigo: fica o registro local */ }
    }
    void carregarAvisos();
    const timer = setInterval(() => void carregarAvisos(), 60000);
    return () => { vivo = false; clearInterval(timer); };
  }, []);

  // Lista única para a tela: o programinha manda no estado quando ele
  // conhece o aviso; o registro local cobre a falha sem programinha.
  const avisosRenovacao = useMemo(() => {
    const porChave = new Map<string, {
      idempotencyKey: string; nome: string; vencimento: string;
      estado: string; motivo?: string; origem?: 'pdv' | 'painel';
      quando?: string; local?: RegistroAvisoRenovacao;
    }>();
    for (const r of avisosLocais) {
      porChave.set(r.idempotencyKey, { ...r, local: r });
    }
    for (const a of avisosGateway) {
      const atual = porChave.get(a.idempotencyKey);
      porChave.set(a.idempotencyKey, {
        idempotencyKey: a.idempotencyKey,
        nome: a.nome || atual?.nome || '',
        vencimento: a.vencimento || atual?.vencimento || '',
        estado: a.estado,
        motivo: a.motivo || atual?.motivo,
        origem: atual?.origem,
        quando: a.quando || atual?.quando,
        local: atual?.local,
      });
    }
    return [...porChave.values()]
      .sort((a, b) => (b.quando || '').localeCompare(a.quando || ''))
      .slice(0, 8);
  }, [avisosLocais, avisosGateway]);

  async function reenviarConfirmacao(registro: RegistroAvisoRenovacao) {
    if (reenviando) return;
    setReenviando(registro.idempotencyKey);
    try {
      // Mesma chave de sempre: se a confirmação já tiver ido, o
      // programinha reconhece e não manda de novo.
      const resultado = await enviarConfirmacaoRenovacao(
        loadWhatsappConfig(),
        {
          username: registro.username,
          nome: registro.nome,
          telefone: registro.telefone,
          vencimento: registro.vencimento,
        },
        { oficialId: db.settings.whatsappEnviadorId },
      );
      setAvisosLocais(registrarAvisoRenovacao({
        ...registro,
        estado: resultado.estado,
        motivo: resultado.motivo,
        quando: new Date().toISOString(),
      }));
    } finally {
      setReenviando('');
    }
  }

  const summary = subscriptionSummary(db.subscriptions, today);
  const legacyCustomerOf = (s: Subscription) =>
    s.customerId ? db.customers.find((c) => c.id === s.customerId) : undefined;
  const nameOf = (s: Subscription) => s.name || legacyCustomerOf(s)?.name || s.username;
  const phoneOf = (s: Subscription) => s.phone || legacyCustomerOf(s)?.phone || '';

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortSubscriptions(db.subscriptions).filter((s) => {
      const st = subscriptionStatus(s, today).state;
      if (filter === 'vencendo' && st !== 'vencendo') return false;
      if (filter === 'vencidos' && st !== 'vencido') return false;
      if (!q) return true;
      return (
        s.username.toLowerCase().includes(q) ||
        nameOf(s).toLowerCase().includes(q) ||
        phoneOf(s).includes(q)
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db.subscriptions, db.customers, filter, search, today]);

  function openNew() {
    setEditing(null);
    setName('');
    setPhone('');
    setPlan('mensal');
    setStartedAt(today);
    setExpiresAt(addPlanMonths(today, 'mensal'));
    setUsername('');
    setFormError('');
    setShowForm(true);
  }

  function openEdit(s: Subscription) {
    setEditing(s);
    setName(nameOf(s));
    setPhone(phoneOf(s));
    setPlan(s.plan);
    setStartedAt(s.startedAt);
    setExpiresAt(s.expiresAt);
    setUsername(s.username);
    setFormError('');
    setShowForm(true);
  }

  // Trocar plano/início recalcula o vencimento sugerido; o campo
  // continua editável à mão depois.
  function changePlan(p: SubscriptionPlan) {
    setPlan(p);
    setExpiresAt(addPlanMonths(startedAt || today, p));
  }
  function changeStart(v: string) {
    setStartedAt(v);
    if (v) setExpiresAt(addPlanMonths(v, plan));
  }

  function submitForm(e: React.FormEvent) {
    e.preventDefault();
    const err = validateSubscriptionForm({ name, phone, startedAt, expiresAt, username });
    if (err) { setFormError(err); return; }
    // Assinante UniTV não entra no cadastro de clientes da assistência:
    // nome/telefone vivem na própria assinatura, valor é o padrão.
    update((d) => {
      if (editing) {
        const s = d.subscriptions.find((x) => x.id === editing.id);
        if (s) {
          s.name = name.trim();
          s.phone = phone.trim();
          s.plan = plan;
          s.price = planPrice(plan);
          s.startedAt = startedAt;
          s.expiresAt = expiresAt;
          s.username = username.trim();
        }
      } else {
        d.subscriptions.push({
          id: uid(),
          name: name.trim(),
          phone: phone.trim(),
          plan,
          price: planPrice(plan),
          startedAt,
          expiresAt,
          username: username.trim(),
          createdAt: new Date().toISOString(),
        });
      }
    });
    setShowForm(false);
  }

  async function deleteSubscription(s: Subscription) {
    if (user.role !== 'admin') {
      await alertPopup('Somente o dono pode excluir uma assinatura.');
      return;
    }
    if (!(await confirmPopup(
      `Excluir a assinatura de ${nameOf(s)} (usuário ${s.username})? O cadastro sai do PDV; a conta no painel não é mexida.`,
      'Excluir assinatura',
    ))) return;
    update((d) => { d.subscriptions = d.subscriptions.filter((x) => x.id !== s.id); });
    setShowForm(false);
  }

  function openRenew(s: Subscription) {
    setRenewing(s);
    setPayment('Pix');
    setReceived(0);
  }

  async function confirmRenew() {
    if (!renewing || renewBusy) return;
    if (payment === 'Dinheiro' && received < renewing.price) {
      await alertPopup('Valor recebido menor que o valor do plano.');
      return;
    }
    setRenewBusy(true);
    let reserved: number | null;
    try {
      reserved = await reserveSaleNumber(db.nextSaleNumber, db.dataEpoch ?? 0);
    } catch (e) {
      setRenewBusy(false);
      await alertPopup(e instanceof DataEpochChangedError ? e.message : 'Não foi possível reservar o número da venda. Tente de novo.');
      return;
    }
    const number = reserved ?? db.nextSaleNumber;
    const newExpiry = renewalExpiresAt(renewing, today);
    const sale: Sale = {
      id: uid(),
      number,
      items: [{
        productId: null,
        name: renewalItemName(renewing),
        price: renewing.price,
        qty: 1,
        subscriptionId: renewing.id,
      }],
      subtotal: renewing.price,
      discount: 0,
      total: renewing.price,
      paymentMethod: payment,
      change: payment === 'Dinheiro' ? Math.max(0, received - renewing.price) : 0,
      orderId: null,
      orderIds: [],
      customerId: null,
      cashier: user.name,
      createdAt: new Date().toISOString(),
    };
    // Crédito do painel baixa sozinho na mesma gravação da venda e do
    // vencimento (01/01/2027): mensal 1, trimestral 3, anual 12 — sem
    // precisar digitar o novo saldo depois. Saldo menor que o consumo
    // zera e o aviso final manda conferir/recarregar o painel.
    const creditsCost = renewalCreditsCost(renewing.plan);
    const creditsBefore = Math.max(0, Math.floor(db.panelCredits || 0));
    const creditsAfter = panelCreditsAfterRenewal(creditsBefore, renewing.plan);
    update((d) => {
      d.sales.push(sale);
      d.nextSaleNumber = Math.max(d.nextSaleNumber + 1, number + 1);
      d.panelCredits = panelCreditsAfterRenewal(d.panelCredits, renewing.plan);
      const s = d.subscriptions.find((x) => x.id === renewing.id);
      if (s) {
        s.expiresAt = newExpiry;
        s.lastRenewedAt = new Date().toISOString();
        s.lastRenewalSource = 'pdv';
      }
    });
    // Confirmação automática no WhatsApp da loja (sem usuário/senha,
    // pelo enviador oficial, segurada fora de seg–sáb 8h–19h). A chave
    // assinante+vencimento é estável: clique duplo ou a importação
    // detectando a mesma renovação não duplicam a mensagem. O botão
    // fica travado até a resposta; falha não desfaz a renovação.
    const confirmacao = await enviarConfirmacaoRenovacao(
      loadWhatsappConfig(),
      {
        username: renewing.username,
        nome: nameOf(renewing),
        telefone: phoneOf(renewing),
        vencimento: newExpiry,
      },
      { oficialId: db.settings.whatsappEnviadorId },
    );
    setAvisosLocais(registrarAvisoRenovacao({
      idempotencyKey: confirmacao.idempotencyKey,
      username: renewing.username,
      nome: nameOf(renewing),
      telefone: phoneOf(renewing),
      vencimento: newExpiry,
      estado: confirmacao.estado,
      motivo: confirmacao.motivo,
      origem: 'pdv',
      quando: new Date().toISOString(),
    }));
    setRenewBusy(false);
    setRenewing(null);
    await alertPopup(
      `Renovado! Venda #${number} de ${brl(sale.total)} (${payment}) e novo vencimento em ${fmtDate(newExpiry)}. ` +
      `Créditos no painel: ${creditsBefore} → ${creditsAfter} (baixou ${creditsCost} sozinho). ` +
      (creditsBefore < creditsCost
        ? 'O saldo lançado era menor que o consumo — confira e recarregue o painel, e lance o saldo certo na faixa de créditos. '
        : '') +
      `WhatsApp: ${rotuloEstadoConfirmacao(confirmacao.estado)}${confirmacao.motivo ? ` — ${confirmacao.motivo}` : ''} ` +
      'Lembrete: renovar aqui só atualiza o controle/caixa do PDV — não renova no painel UniTV. Ative lá também.',
    );
  }

  function openWhatsapp(s: Subscription) {
    if (!phoneOf(s)) {
      void alertPopup('Este assinante não tem telefone cadastrado. Edite a assinatura para avisar no WhatsApp.');
      return;
    }
    setCalling(s);
    setCallMessage(subscriptionWhatsappMessage(s, nameOf(s), db.settings.shopName, today));
  }

  function saveCredits() {
    const v = Math.max(0, Math.floor(Number(creditsInput) || 0));
    update((d) => { d.panelCredits = v; });
    setCreditsInput(null);
  }

  // Importação da planilha exportada do painel (só Dono). A coluna de
  // senha da planilha é ignorada sempre; nada é apagado e usuário que já
  // existe é atualizado, não duplicado.
  async function importSpreadsheet(file: File) {
    try {
      const rows = await readSpreadsheetRows(file);
      const records = parseSubscriptionImportRows(rows);
      if (!records.length) {
        await alertPopup('Não achei contas nessa planilha. Confira se é a exportação da lista de contas do painel.');
        return;
      }
      const existing = new Set(db.subscriptions.map((x) => x.username.trim().toLowerCase()));
      const novos = records.filter((r) => !existing.has(r.username.toLowerCase())).length;
      const ok = await confirmPopup(
        `Importar ${records.length} conta(s) da planilha como plano mensal de ${brl(planPrice('mensal'))}? ${novos} nova(s) e ${records.length - novos} já existente(s) serão atualizada(s). A senha da planilha não é importada e nada é apagado.`,
        'Importar planilha',
      );
      if (!ok) return;
      const result = mergeSubscriptionImport(db, records, {
        nowISO: new Date().toISOString(),
        uid,
      });
      update((d) => { d.subscriptions = result.subscriptions; });
      await alertPopup(
        `Importação pronta: ${result.imported} assinatura(s) nova(s), ${result.updated} atualizada(s). Confira o selo de sincronização no topo.`,
      );
    } catch {
      await alertPopup('Não consegui ler essa planilha. Tente exportar de novo do painel em .xlsx.');
    }
  }

  // Limpeza da primeira importação (28/12/2026): ela criou cliente da
  // assistência para cada conta. Só o Dono limpa, só os seguros (mesmo
  // instante da assinatura, sem OS/venda); dúvida fica. Assinatura
  // nunca é apagada.
  const cleanupPlan = useMemo(() => planImportedUnitvCleanup(db), [db]);
  async function cleanupImportedCustomers() {
    const plan = planImportedUnitvCleanup(db);
    if (!plan.safeIds.length) return;
    const ok = await confirmPopup(
      `Remover ${plan.safeIds.length} cliente(s) que a importação do UniTV criou na base da assistência? Cliente antigo da loja não sai, assinatura não é apagada${plan.uncertainIds.length ? ` e ${plan.uncertainIds.length} sem certeza ficam` : ''}.`,
      'Limpar clientes do UniTV',
    );
    if (!ok) return;
    const result = applyImportedUnitvCleanup(db);
    update((d) => {
      d.customers = result.customers;
      d.subscriptions = result.subscriptions;
    });
    await alertPopup(
      `Limpeza pronta: clientes da assistência de ${result.customersBefore} para ${result.customersAfter} (${result.removed} removido(s)${result.uncertain ? `, ${result.uncertain} sem certeza mantido(s)` : ''}). Confira o selo de sincronização no topo.`,
    );
  }

  const lowCredits = db.panelCredits < LOW_CREDITS_THRESHOLD;

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 4 }}>
        <div>
          <h1 style={{ margin: 0 }}>Assinaturas</h1>
          <p className="subtitle" style={{ margin: '2px 0 0' }}>UniTV · controle da loja</p>
        </div>
        <span className="spacer" />
        {user.role === 'admin' && (
          <>
            {cleanupPlan.safeIds.length > 0 && (
              <button className="btn secondary" onClick={() => void cleanupImportedCustomers()}>
                Limpar clientes do UniTV ({cleanupPlan.safeIds.length})
              </button>
            )}
            <button className="btn secondary" onClick={() => importFileRef.current?.click()}>
              Importar planilha
            </button>
            <input
              ref={importFileRef} type="file" accept=".xlsx,.csv" hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void importSpreadsheet(f);
              }}
            />
          </>
        )}
        <button className="btn" onClick={openNew}>+ Nova</button>
      </div>

      <div className="notice" style={{ marginBottom: 12 }}>
        <strong>Renovar aqui só atualiza o controle/caixa do PDV — não renova no painel UniTV.</strong>{' '}
        Depois de renovar aqui, ative também no painel. A confirmação de WhatsApp para o
        assinante (novo vencimento, sem usuário/senha) sai sozinha pelo programinha do PC
        da loja, seg–sáb das 8h às 19h; fora disso fica segurada.
      </div>

      <div className="cards subs-cards">
        <div className="card">
          <div className="label">Ativos</div>
          <div className="value">{summary.ativos}</div>
        </div>
        <div className="card">
          <div className="label">Vencendo</div>
          <div className="value" style={{ color: 'var(--amber)' }}>{summary.vencendo}</div>
          <div className="detail">hoje ou em até 3 dias</div>
        </div>
        <div className="card">
          <div className="label">Vencidos</div>
          <div className="value" style={{ color: 'var(--red)' }}>{summary.vencidos}</div>
        </div>
      </div>

      {user.role === 'admin' && (
        <div className="panel subs-credits">
          <span>
            <strong>Avisos automáticos do UniTV no WhatsApp:</strong>{' '}
            {unitvNoticesEnabled(db.settings) ? 'ligados' : 'desligados'}
            {' · '}{unitvNoticeCounts(db.notifications).pendentes} pendente(s)
            {' · '}{unitvNoticeCounts(db.notifications).enviados} enviado(s)
            <br />
            <span className="muted small">
              Vencendo em 3 dias, vencendo hoje e vencido há 1 dia, uma vez por ciclo,
              seg–sáb das 8h às 19h pelo WhatsApp da loja (programa no PC). PC desligado
              deixa pendente por até 4 dias e sai quando ele voltar, sem duplicar. O botão WhatsApp de cada assinante continua manual.
            </span>
          </span>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              type="checkbox"
              checked={unitvNoticesEnabled(db.settings)}
              onChange={(e) => update((d) => { d.settings.unitvWhatsappAuto = e.target.checked; })}
            />
            Enviar avisos do UniTV automaticamente
          </label>
        </div>
      )}

      <div className={lowCredits ? 'notice subs-credits low' : 'panel subs-credits'}>
        <span>
          Créditos no painel: <strong>{db.panelCredits}</strong>
          {lowCredits
            ? ' · créditos baixos, hora de recarregar o painel'
            : ` · avisa quando baixar de ${LOW_CREDITS_THRESHOLD}`}
          <br />
          <span className="muted small">
            Renovar baixa o crédito sozinho (mensal 1, trimestral 3, anual 12);
            digitar aqui só quando recarregar o painel ou corrigir o saldo.
          </span>
        </span>
        <span className="subs-credits-edit">
          <input
            type="number"
            min={0}
            step={1}
            inputMode="numeric"
            aria-label="Créditos no painel"
            placeholder="Novo saldo"
            value={creditsInput ?? ''}
            onChange={(e) => setCreditsInput(e.target.value)}
          />
          <button className="btn secondary" onClick={saveCredits} disabled={creditsInput === null || creditsInput === ''}>
            Salvar créditos
          </button>
        </span>
      </div>

      {avisosRenovacao.length > 0 && (
        <div className="panel">
          <strong>Confirmações de renovação no WhatsApp</strong>
          <p className="muted small" style={{ margin: '6px 0 10px' }}>
            Uma por renovação (assinante + novo vencimento), sem usuário/senha. Falha fica
            registrada aqui e dá para tentar de novo sem duplicar a mensagem.
          </p>
          {avisosRenovacao.map((a) => (
            <div
              key={a.idempotencyKey}
              style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', padding: '8px 0', borderTop: '1px solid var(--line)' }}
            >
              <span>
                <strong>{a.nome || 'Assinante'}</strong>
                {a.vencimento ? ` · vencimento ${fmtDate(a.vencimento)}` : ''}
                {a.origem === 'painel' ? ' · renovação veio do painel' : a.origem === 'pdv' ? ' · renovada no PDV' : ''}
                <br />
                <span className="muted small">
                  {rotuloEstadoConfirmacao(a.estado)}
                  {a.motivo ? ` — ${a.motivo}` : ''}
                </span>
              </span>
              {a.estado === 'falha' && a.local && (
                <button
                  className="btn secondary"
                  disabled={reenviando !== ''}
                  onClick={() => void reenviarConfirmacao(a.local as RegistroAvisoRenovacao)}
                >
                  {reenviando === a.idempotencyKey ? 'Tentando…' : 'Tentar de novo'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="toolbar">
        {([
          ['todos', 'Todos'],
          ['vencendo', 'Vencendo'],
          ['vencidos', 'Vencidos'],
        ] as [Filter, string][]).map(([id, label]) => (
          <button
            key={id}
            className={filter === id ? 'btn' : 'btn secondary'}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
        <input
          type="search"
          placeholder="Buscar por cliente, telefone ou usuário…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="panel" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table className="data subs-table">
            <thead>
              <tr>
                <th>Cliente</th><th>Plano</th><th className="num">Valor</th>
                <th>Vencimento</th><th>Usuário</th><th>Status</th><th></th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => {
                const st = subscriptionStatus(s, today);
                return (
                  <tr key={s.id}>
                    <td data-label="Cliente">
                      <strong>{nameOf(s)}</strong>
                      {phoneOf(s) && <><br /><span className="muted small">{phoneOf(s)}</span></>}
                    </td>
                    <td data-label="Plano">{PLAN_LABELS[s.plan]}</td>
                    <td data-label="Valor" className="num">{brl(s.price)}</td>
                    <td data-label="Vencimento">
                      {fmtDate(s.expiresAt)}
                      {s.lastRenewalSource === 'painel' && (
                        <><br /><span className="muted small">renovado pelo painel{s.lastRenewedAt ? ` · detectado em ${fmtDate(s.lastRenewedAt.slice(0, 10))}` : ''}</span></>
                      )}
                    </td>
                    <td data-label="Usuário">{s.username}</td>
                    <td data-label="Status"><span className={`pill ${PILL[st.state]}`}>{st.label}</span></td>
                    <td data-label="">
                      <div className="subs-actions">
                        <button className="btn" onClick={() => openRenew(s)}>Renovar</button>
                        <button className="btn secondary" onClick={() => openWhatsapp(s)}>WhatsApp</button>
                        <button className="btn ghost" onClick={() => openEdit(s)}>Editar</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {visible.length === 0 && (
                <tr><td colSpan={7}><div className="empty">
                  {db.subscriptions.length === 0
                    ? 'Nenhuma assinatura ainda. Toque em + Nova para cadastrar a primeira.'
                    : 'Nenhuma assinatura neste filtro.'}
                </div></td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {showForm && (
        <div className="modal-backdrop" onClick={() => setShowForm(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{editing ? 'Editar assinatura' : 'Nova assinatura'}</h2>
            <form onSubmit={submitForm}>
              <div className="grid-2">
                <div className="field"><label>Nome do assinante</label><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></div>
                <div className="field"><label>Telefone / WhatsApp</label><input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(62) 99999-9999" /></div>
              </div>
              <div className="grid-2">
                <div className="field">
                  <label>Plano</label>
                  <select value={plan} onChange={(e) => changePlan(e.target.value as SubscriptionPlan)}>
                    <option value="mensal">Mensal</option>
                    <option value="trimestral">Trimestral</option>
                    <option value="anual">Anual</option>
                  </select>
                </div>
                <div className="field">
                  <label>Valor padrão</label>
                  <p style={{ margin: '8px 0 0' }}><strong>{brl(planPrice(plan))}</strong></p>
                </div>
              </div>
              <div className="grid-2">
                <div className="field"><label>Início</label><input type="date" value={startedAt} onChange={(e) => changeStart(e.target.value)} /></div>
                <div className="field"><label>Vencimento</label><input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} /></div>
              </div>
              <div className="field">
                <label>Usuário da conta no painel</label>
                <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Ex.: joao.silva" autoComplete="off" />
                <p className="muted small" style={{ margin: '4px 0 0' }}>Só o usuário. A senha do cliente não fica guardada no PDV.</p>
              </div>
              {formError && <p className="error">{formError}</p>}
              <div className="actions">
                {editing && user.role === 'admin' && (
                  <button type="button" className="btn danger" onClick={() => void deleteSubscription(editing)}>
                    Excluir assinatura
                  </button>
                )}
                <button type="button" className="btn ghost" onClick={() => setShowForm(false)}>Cancelar</button>
                <button type="submit" className="btn">{editing ? 'Salvar assinatura' : 'Cadastrar assinatura'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {renewing && (
        <div className="modal-backdrop" onClick={() => !renewBusy && setRenewing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Renovar assinatura</h2>
            <p>
              <strong>{nameOf(renewing)}</strong> · Plano {PLAN_LABELS[renewing.plan]} · {brl(renewing.price)}
              <br />
              <span className="muted">
                Vencimento atual {fmtDate(renewing.expiresAt)} → novo vencimento{' '}
                <strong>{fmtDate(renewalExpiresAt(renewing, today))}</strong>
              </span>
            </p>
            <div className="field">
              <label>Pagamento</label>
              <select value={payment} onChange={(e) => setPayment(e.target.value)}>
                <option>Pix</option><option>Dinheiro</option><option>Cartão de crédito</option><option>Cartão de débito</option>
              </select>
            </div>
            {payment === 'Dinheiro' && (
              <div className="field">
                <label>Valor recebido (R$)</label>
                <input type="number" min={0} step="0.01" value={received || ''} onChange={(e) => setReceived(Number(e.target.value))} />
                {received > 0 && <p className="small">Troco: <strong>{brl(Math.max(0, received - renewing.price))}</strong></p>}
              </div>
            )}
            <p className="muted small">
              Confirmar gera a venda no caixa, empurra o vencimento, baixa{' '}
              <strong>{renewalCreditsCost(renewing.plan)} crédito(s) do painel sozinho</strong>{' '}
              ({Math.max(0, Math.floor(db.panelCredits || 0))} →{' '}
              {panelCreditsAfterRenewal(db.panelCredits, renewing.plan)}) e manda a confirmação
              no WhatsApp do assinante (sem usuário/senha).{' '}
              <strong>Renovar aqui só atualiza o controle/caixa do PDV — não renova no painel UniTV.</strong>
            </p>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setRenewing(null)} disabled={renewBusy}>Cancelar</button>
              <button type="button" className="btn success" onClick={() => void confirmRenew()} disabled={renewBusy}>
                {renewBusy ? 'Renovando e avisando…' : 'Renovar e gerar venda'}
              </button>
            </div>
          </div>
        </div>
      )}

      {calling && (
        <div className="modal-backdrop" onClick={() => setCalling(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Avisar {nameOf(calling)}</h2>
            <p className="muted small">Confira e edite a mensagem. O WhatsApp abre com ela pronta; o envio é seu.</p>
            <div className="field"><label>Mensagem</label><textarea rows={5} value={callMessage} onChange={(e) => setCallMessage(e.target.value)} /></div>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setCalling(null)}>Cancelar</button>
              <a
                className="btn"
                href={whatsappLink(phoneOf(calling), callMessage)}
                target="_blank"
                rel="noreferrer"
                onClick={() => setCalling(null)}
              >Abrir WhatsApp</a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
