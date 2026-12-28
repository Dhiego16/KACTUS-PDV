import { useMemo, useRef, useState } from 'react';
import type { DB, Sale, Subscription, SubscriptionPlan, User } from '../types';
import { brl, fmtDate, todayISO, uid, whatsappLink } from '../store';
import {
  addPlanMonths,
  LOW_CREDITS_THRESHOLD,
  PLAN_LABELS,
  renewalExpiresAt,
  renewalItemName,
  sortSubscriptions,
  subscriptionStatus,
  subscriptionSummary,
  subscriptionWhatsappMessage,
  mergeSubscriptionImport,
  parseSubscriptionImportRows,
  validateSubscriptionForm,
} from '../subscriptions';
import { readSpreadsheetRows } from '../xlsxRows';
import { reserveSaleNumber, DataEpochChangedError } from '../cloud';
import { alertPopup, confirmPopup } from '../popupQueue';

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
  const [importPrice, setImportPrice] = useState(30);

  // Formulário de cadastro/edição (editing = null é cadastro novo).
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Subscription | null>(null);
  const [customerId, setCustomerId] = useState('');
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [plan, setPlan] = useState<SubscriptionPlan>('mensal');
  const [price, setPrice] = useState(0);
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

  const summary = subscriptionSummary(db.subscriptions, today);
  const customerOf = (s: Subscription) => db.customers.find((c) => c.id === s.customerId);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortSubscriptions(db.subscriptions).filter((s) => {
      const st = subscriptionStatus(s, today).state;
      if (filter === 'vencendo' && st !== 'vencendo') return false;
      if (filter === 'vencidos' && st !== 'vencido') return false;
      if (!q) return true;
      const c = customerOf(s);
      return (
        s.username.toLowerCase().includes(q) ||
        (c?.name || '').toLowerCase().includes(q) ||
        (c?.phone || '').includes(q)
      );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db.subscriptions, db.customers, filter, search, today]);

  function openNew() {
    setEditing(null);
    setCustomerId('');
    setNewName('');
    setNewPhone('');
    setPlan('mensal');
    setPrice(0);
    setStartedAt(today);
    setExpiresAt(addPlanMonths(today, 'mensal'));
    setUsername('');
    setFormError('');
    setShowForm(true);
  }

  function openEdit(s: Subscription) {
    setEditing(s);
    setCustomerId(s.customerId);
    setNewName('');
    setNewPhone('');
    setPlan(s.plan);
    setPrice(s.price);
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
    const err = validateSubscriptionForm({
      customerId, newName, newPhone, price, startedAt, expiresAt, username,
    });
    if (err) { setFormError(err); return; }
    update((d) => {
      let cid = customerId;
      if (cid === '__new__') {
        cid = uid();
        d.customers.push({
          id: cid, name: newName.trim(), phone: newPhone.trim(), cpf: '',
          createdAt: new Date().toISOString(),
        });
      }
      if (editing) {
        const s = d.subscriptions.find((x) => x.id === editing.id);
        if (s) {
          s.customerId = cid;
          s.plan = plan;
          s.price = price;
          s.startedAt = startedAt;
          s.expiresAt = expiresAt;
          s.username = username.trim();
        }
      } else {
        d.subscriptions.push({
          id: uid(),
          customerId: cid,
          plan,
          price,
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
    const c = customerOf(s);
    if (!(await confirmPopup(
      `Excluir a assinatura de ${c?.name || s.username} (usuário ${s.username})? O cadastro sai do PDV; a conta no painel não é mexida.`,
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
      customerId: renewing.customerId,
      cashier: user.name,
      createdAt: new Date().toISOString(),
    };
    update((d) => {
      d.sales.push(sale);
      d.nextSaleNumber = Math.max(d.nextSaleNumber + 1, number + 1);
      const s = d.subscriptions.find((x) => x.id === renewing.id);
      if (s) {
        s.expiresAt = newExpiry;
        s.lastRenewedAt = new Date().toISOString();
      }
    });
    setRenewBusy(false);
    setRenewing(null);
    await alertPopup(`Renovado! Venda #${number} de ${brl(sale.total)} (${payment}) e novo vencimento em ${fmtDate(newExpiry)}. Não esqueça de ativar no painel.`);
  }

  function openWhatsapp(s: Subscription) {
    const c = customerOf(s);
    if (!c?.phone) {
      void alertPopup('Este cliente não tem telefone cadastrado. Edite o cliente para avisar no WhatsApp.');
      return;
    }
    setCalling(s);
    setCallMessage(subscriptionWhatsappMessage(s, c.name, db.settings.shopName, today));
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
        `Importar ${records.length} conta(s) da planilha como plano mensal de ${brl(importPrice)}? ${novos} nova(s) e ${records.length - novos} já existente(s) serão atualizada(s). A senha da planilha não é importada e nada é apagado.`,
        'Importar planilha',
      );
      if (!ok) return;
      const result = mergeSubscriptionImport(db, records, {
        plan: 'mensal',
        price: importPrice,
        nowISO: new Date().toISOString(),
        uid,
      });
      update((d) => {
        d.customers = result.customers;
        d.subscriptions = result.subscriptions;
      });
      await alertPopup(
        `Importação pronta: ${result.imported} assinatura(s) nova(s), ${result.updated} atualizada(s), ${result.customersCreated} cliente(s) criado(s). Confira o selo de sincronização no topo.`,
      );
    } catch {
      await alertPopup('Não consegui ler essa planilha. Tente exportar de novo do painel em .xlsx.');
    }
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
            <label className="muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              Valor mensal R$
              <input
                type="number" min={0} step="0.01" inputMode="decimal" aria-label="Valor mensal da importação"
                value={importPrice || ''} onChange={(e) => setImportPrice(Number(e.target.value))}
                style={{ width: 80 }}
              />
            </label>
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

      <div className={lowCredits ? 'notice subs-credits low' : 'panel subs-credits'}>
        <span>
          Créditos no painel: <strong>{db.panelCredits}</strong>
          {lowCredits
            ? ' · créditos baixos, hora de recarregar o painel'
            : ` · avisa quando baixar de ${LOW_CREDITS_THRESHOLD}`}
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
                const c = customerOf(s);
                const st = subscriptionStatus(s, today);
                return (
                  <tr key={s.id}>
                    <td data-label="Cliente">
                      <strong>{c?.name || 'Cliente removido'}</strong>
                      {c?.phone && <><br /><span className="muted small">{c.phone}</span></>}
                    </td>
                    <td data-label="Plano">{PLAN_LABELS[s.plan]}</td>
                    <td data-label="Valor" className="num">{brl(s.price)}</td>
                    <td data-label="Vencimento">{fmtDate(s.expiresAt)}</td>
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
              <div className="field">
                <label>Cliente</label>
                <select value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  <option value="">Selecione…</option>
                  {db.customers.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} — {c.phone}</option>
                  ))}
                  <option value="__new__">+ Cadastrar cliente novo</option>
                </select>
              </div>
              {customerId === '__new__' && (
                <div className="grid-2">
                  <div className="field"><label>Nome do cliente</label><input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus /></div>
                  <div className="field"><label>Telefone / WhatsApp</label><input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="(62) 99999-9999" /></div>
                </div>
              )}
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
                  <label>Valor (R$)</label>
                  <input type="number" min={0} step="0.01" value={price || ''} onChange={(e) => setPrice(Number(e.target.value))} placeholder="35,00" />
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
              <strong>{customerOf(renewing)?.name || renewing.username}</strong> · Plano {PLAN_LABELS[renewing.plan]} · {brl(renewing.price)}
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
            <p className="muted small">Confirmar gera a venda no caixa e empurra o vencimento. A ativação no painel continua manual.</p>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setRenewing(null)} disabled={renewBusy}>Cancelar</button>
              <button type="button" className="btn success" onClick={() => void confirmRenew()} disabled={renewBusy}>
                {renewBusy ? 'Renovando…' : 'Renovar e gerar venda'}
              </button>
            </div>
          </div>
        </div>
      )}

      {calling && (
        <div className="modal-backdrop" onClick={() => setCalling(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Avisar {customerOf(calling)?.name}</h2>
            <p className="muted small">Confira e edite a mensagem. O WhatsApp abre com ela pronta; o envio é seu.</p>
            <div className="field"><label>Mensagem</label><textarea rows={5} value={callMessage} onChange={(e) => setCallMessage(e.target.value)} /></div>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setCalling(null)}>Cancelar</button>
              <a
                className="btn"
                href={whatsappLink(customerOf(calling)?.phone || '', callMessage)}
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
