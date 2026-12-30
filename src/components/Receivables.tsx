import { useMemo, useState } from 'react';
import type { DB, Receivable, ReceivableSource, User } from '../types';
import { fmtDate, brl as money, orderTotal, uid } from '../store';
import {
  applyReceivablePayment, buildReceivableReminder, hasOpenReceivableFor,
  installmentOpen, receivableOpen, receivablePaid, receivableSummary,
  splitInstallments,
} from '../receivables';
import { reserveSaleNumber, DataEpochChangedError } from '../cloud';
import { confirmPopup } from '../popupQueue';

const METHODS = ['Pix', 'Dinheiro', 'Cartão de crédito', 'Cartão de débito'];
const today = () => new Date().toISOString().slice(0, 10);

export default function Receivables({ db, update, user }: {
  db: DB; update: (fn: (d: DB) => void) => void; user: User;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('abertas');
  const [showForm, setShowForm] = useState(false);
  const [sourceType, setSourceType] = useState<ReceivableSource>('os');
  const [sourceId, setSourceId] = useState('');
  const [sourceSearch, setSourceSearch] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [manualCustomerId, setManualCustomerId] = useState('');
  const [amount, setAmount] = useState('');
  const [count, setCount] = useState('1');
  const [firstDue, setFirstDue] = useState(today());
  const [interval, setIntervalDays] = useState('0');
  const [description, setDescription] = useState('');
  const [payAmounts, setPayAmounts] = useState<Record<string, string>>({});
  const [payMethods, setPayMethods] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const summary = useMemo(() => receivableSummary(db), [db]);
  const customerName = (id: string) => db.customers.find((c) => c.id === id)?.name || '';

  const sourceOptions = useMemo(() => {
    const q = sourceSearch.trim().toLowerCase();
    let rows: { id: string; label: string; total: number }[] = [];
    if (sourceType === 'os') {
      rows = db.orders.filter((o) => !o.paid && orderTotal(o) > 0)
        .sort((a, b) => b.number - a.number).slice(0, 300)
        .map((o) => ({ id: o.id, label: `OS #${o.number} — ${customerName(o.customerId)} — ${money(orderTotal(o))}`, total: orderTotal(o) }));
    } else if (sourceType === 'venda') {
      rows = [...db.sales].filter((s) => s.total > 0 && s.paymentMethod !== 'A receber')
        .sort((a, b) => b.number - a.number).slice(0, 300)
        .map((s) => ({ id: s.id, label: `Venda #${s.number} — ${s.customerId ? customerName(s.customerId) : 'balcão'} — ${money(s.total)}`, total: s.total }));
    } else if (sourceType === 'aparelho') {
      rows = [...db.deviceSales].sort((a, b) => b.number - a.number).slice(0, 300)
        .map((s) => ({ id: s.id, label: `Aparelho #${s.number} — ${s.customerName} — ${s.deviceBrand} ${s.deviceModel} — ${money(s.price)}`, total: s.price }));
    }
    return rows.filter((r) => !q || r.label.toLowerCase().includes(q)).slice(0, 50);
  }, [db, sourceType, sourceSearch]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...db.receivables]
      .filter((r) => filter === 'todas' ? true : filter === 'atrasadas'
        ? r.installments.some((i) => installmentOpen(i) > 0 && i.dueDate < today())
        : receivableOpen(r) > 0)
      .filter((r) => !q || `${r.customerName} ${r.sourceLabel} ${r.description}`.toLowerCase().includes(q))
      .sort((a, b) => {
        const da = a.installments.find((i) => installmentOpen(i) > 0)?.dueDate || '9999';
        const dbb = b.installments.find((i) => installmentOpen(i) > 0)?.dueDate || '9999';
        return da.localeCompare(dbb);
      }).slice(0, 100);
  }, [db, query, filter]);

  function pickSource(id: string) {
    setSourceId(id);
    const opt = sourceOptions.find((o) => o.id === id);
    if (opt) setAmount(String(opt.total).replace('.', ','));
  }

  function create() {
    const value = Number(amount.replace(/\./g, '').replace(',', '.'));
    if (!(value > 0)) { window.alert('Informe um valor maior que zero.'); return; }
    if (!firstDue) { window.alert('Informe o vencimento da primeira parcela.'); return; }
    let customerId = ''; let name = manualName.trim(); let phone = manualPhone.trim();
    let label = 'Conta manual';
    if (sourceType === 'manual') {
      if (manualCustomerId) {
        const c = db.customers.find((x) => x.id === manualCustomerId);
        customerId = c?.id || ''; name = c?.name || name; phone = c?.phone || phone;
      }
      if (!name) { window.alert('Informe o cliente.'); return; }
      label = description.trim() || 'Conta manual';
    } else {
      if (!sourceId) { window.alert('Selecione a origem.'); return; }
      if (hasOpenReceivableFor(db, sourceType, sourceId)) {
        window.alert('Já existe conta em aberto para esta origem. Baixe ou cancele a atual antes de criar outra.');
        return;
      }
      if (sourceType === 'os') {
        const o = db.orders.find((x) => x.id === sourceId)!;
        if (value > orderTotal(o) + 0.004) { window.alert('Valor maior que o total da OS.'); return; }
        customerId = o.customerId; name = customerName(o.customerId);
        phone = db.customers.find((c) => c.id === o.customerId)?.phone || '';
        label = `OS #${o.number}`;
      } else if (sourceType === 'venda') {
        const s = db.sales.find((x) => x.id === sourceId)!;
        if (value > s.total + 0.004) { window.alert('Valor maior que o total da venda.'); return; }
        customerId = s.customerId || ''; name = customerName(customerId);
        phone = db.customers.find((c) => c.id === customerId)?.phone || '';
        label = `Venda #${s.number}`;
      } else {
        const s = db.deviceSales.find((x) => x.id === sourceId)!;
        if (value > s.price + 0.004) { window.alert('Valor maior que o preço do aparelho.'); return; }
        customerId = s.customerId || ''; name = s.customerName; phone = s.customerPhone;
        label = `Aparelho #${s.number} (${s.deviceBrand} ${s.deviceModel})`;
      }
    }
    const id = `rec-${uid()}`;
    const receivable: Receivable = {
      id, customerId, customerName: name, customerPhone: phone,
      sourceType, sourceId: sourceType === 'manual' ? '' : sourceId, sourceLabel: label,
      description: description.trim(), totalAmount: value,
      installments: splitInstallments(value, Number(count) || 1, firstDue, Number(interval), id),
      status: 'aberta', createdAt: new Date().toISOString(), createdBy: user.name,
    };
    update((d) => {
      d.receivables.unshift(receivable);
      // Origem que já tinha venda no caixa: abate o total dela para o
      // caixa só contar quando a parcela for baixada (sem duplicar).
      if (sourceType === 'venda') {
        const s = d.sales.find((x) => x.id === sourceId);
        if (s) { s.discount = Math.round((s.discount + value) * 100) / 100; s.total = Math.max(0, Math.round((s.total - value) * 100) / 100); if (s.total <= 0) s.paymentMethod = 'A receber'; }
      }
      if (sourceType === 'aparelho') {
        const ds = d.deviceSales.find((x) => x.id === sourceId);
        if (ds) ds.paymentMethod = value >= ds.price - 0.004 ? 'A receber' : 'Parcial + a receber';
        const s = ds?.saleId ? d.sales.find((x) => x.id === ds.saleId) : undefined;
        if (s) { s.discount = Math.round((s.discount + value) * 100) / 100; s.total = Math.max(0, Math.round((s.total - value) * 100) / 100); if (s.total <= 0) s.paymentMethod = 'A receber'; }
      }
    });
    setShowForm(false); setSourceId(''); setAmount(''); setDescription('');
  }

  async function pay(r: Receivable, installmentId: string, open: number) {
    const raw = payAmounts[installmentId];
    const value = raw ? Number(raw.replace(/\./g, '').replace(',', '.')) : open;
    const method = payMethods[installmentId] || 'Pix';
    if (!(value > 0) || value > open + 0.004) { window.alert(`Valor deve ser entre R$ 0,01 e ${money(open)}.`); return; }
    setBusy(installmentId);
    try {
      let number = db.nextSaleNumber;
      try {
        const reserved = await reserveSaleNumber(db.nextSaleNumber, db.dataEpoch ?? 0);
        if (reserved) number = reserved;
      } catch (e) { if (e instanceof DataEpochChangedError) throw e; }
      const { receivable, sale } = applyReceivablePayment(r, installmentId, value, method, user.name, number);
      update((d) => {
        const idx = d.receivables.findIndex((x) => x.id === r.id);
        if (idx >= 0) d.receivables[idx] = receivable;
        d.sales.unshift(sale);
        if (number >= d.nextSaleNumber) d.nextSaleNumber = number + 1;
        if (receivable.sourceType === 'os' && receivable.status === 'paga') {
          const o = d.orders.find((x) => x.id === receivable.sourceId);
          if (o && receivable.totalAmount >= orderTotal(o) - 0.004) { o.paid = true; o.paymentMethod = method; }
        }
      });
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'Não foi possível baixar a parcela.');
    } finally { setBusy(''); }
  }

  function remind(r: Receivable, installmentId: string) {
    const inst = r.installments.find((i) => i.id === installmentId)!;
    const notice = buildReceivableReminder(r, inst);
    if (!notice) { window.alert('Cliente sem telefone válido para WhatsApp ou parcela já baixada.'); return; }
    if (db.notifications.some((n) => n.id === notice.id && n.status !== 'descartado')) {
      window.alert('Já existe lembrete desta parcela hoje — sem spam.'); return;
    }
    update((d) => { if (!d.notifications.some((n) => n.id === notice.id)) d.notifications.unshift(notice); });
    window.alert('Lembrete na fila. Sai pelo WhatsApp da loja em horário comercial (seg–sáb, 8h–19h).');
  }

  async function cancel(r: Receivable) {
    if (receivablePaid(r) > 0) { window.alert('Conta com baixa não pode ser cancelada.'); return; }
    const ok = await confirmPopup(`Cancelar a conta ${r.sourceLabel} de ${r.customerName} (${money(r.totalAmount)})? Ela sai das contas em aberto.`, 'Cancelar conta');
    if (!ok) return;
    update((d) => {
      const x = d.receivables.find((y) => y.id === r.id);
      if (x) x.status = 'cancelada';
      // Devolve o total abatido da venda original.
      const restore = (saleId?: string) => {
        const s = saleId ? d.sales.find((y) => y.id === saleId) : undefined;
        if (s) { s.discount = Math.max(0, Math.round((s.discount - r.totalAmount) * 100) / 100); s.total = Math.round((s.total + r.totalAmount) * 100) / 100; if (s.paymentMethod === 'A receber') s.paymentMethod = 'Pix'; }
      };
      if (r.sourceType === 'venda') restore(r.sourceId);
      if (r.sourceType === 'aparelho') {
        const ds = d.deviceSales.find((y) => y.id === r.sourceId);
        if (ds) { ds.paymentMethod = 'Pix'; restore(ds.saleId || undefined); }
      }
    });
  }

  return (
    <div>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <h2>Contas a receber</h2>
          <button className="btn" onClick={() => setShowForm((v) => !v)}>{showForm ? 'Fechar' : 'Nova conta / fiado'}</button>
        </div>
        <p className="muted">Fiado e parcelas de OS, venda comum e aparelho. O caixa só conta quando a parcela é baixada — a venda original é abatida para não duplicar.</p>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 10 }}>
          <div><strong>{money(summary.open)}</strong><br /><span className="muted">em aberto ({summary.openCount} contas)</span></div>
          <div><strong>{money(summary.overdue)}</strong><br /><span className="muted">atrasado</span></div>
          <div><strong>{money(summary.dueNext7)}</strong><br /><span className="muted">vence em 7 dias</span></div>
          <div><strong>{money(summary.receivedMonth)}</strong><br /><span className="muted">recebido no mês</span></div>
        </div>
        {showForm && (
          <div style={{ marginTop: 14 }}>
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <select value={sourceType} onChange={(e) => { setSourceType(e.target.value as ReceivableSource); setSourceId(''); }}>
                <option value="os">OS não paga</option>
                <option value="venda">Venda comum</option>
                <option value="aparelho">Venda de aparelho</option>
                <option value="manual">Manual</option>
              </select>
              {sourceType !== 'manual' && (
                <>
                  <input placeholder="Buscar origem…" value={sourceSearch} onChange={(e) => setSourceSearch(e.target.value)} />
                  <select value={sourceId} onChange={(e) => pickSource(e.target.value)} style={{ minWidth: 280 }}>
                    <option value="">Selecione…</option>
                    {sourceOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                  </select>
                </>
              )}
              {sourceType === 'manual' && (
                <>
                  <select value={manualCustomerId} onChange={(e) => setManualCustomerId(e.target.value)}>
                    <option value="">Cliente avulso…</option>
                    {db.customers.slice(0, 200).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  {!manualCustomerId && <>
                    <input placeholder="Nome do cliente" value={manualName} onChange={(e) => setManualName(e.target.value)} />
                    <input placeholder="Telefone/WhatsApp" value={manualPhone} onChange={(e) => setManualPhone(e.target.value)} />
                  </>}
                </>
              )}
            </div>
            <div className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
              <label>Valor <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ width: 110 }} /></label>
              <label>Parcelas <input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} style={{ width: 60 }} /></label>
              <label>1º vencimento <input type="date" value={firstDue} onChange={(e) => setFirstDue(e.target.value)} /></label>
              <select value={interval} onChange={(e) => setIntervalDays(e.target.value)}>
                <option value="0">Mensal</option><option value="15">A cada 15 dias</option>
                <option value="30">A cada 30 dias</option><option value="7">Semanal</option>
              </select>
              <input placeholder="Descrição (opcional)" value={description} onChange={(e) => setDescription(e.target.value)} />
              <button className="btn" onClick={create}>Criar conta</button>
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
          <input placeholder="Buscar cliente, OS, venda…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="abertas">Em aberto</option><option value="atrasadas">Atrasadas</option><option value="todas">Todas</option>
          </select>
        </div>
        {list.length === 0 && <p className="muted">Nenhuma conta neste filtro.</p>}
        {list.map((r) => (
          <div key={r.id} style={{ borderTop: '1px solid var(--border)', padding: '10px 0' }}>
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <strong>{r.customerName || 'Sem cliente'} — {r.sourceLabel}</strong>
              <span>{money(receivableOpen(r))} em aberto de {money(r.totalAmount)} · {r.status}</span>
            </div>
            {r.description && <div className="muted">{r.description}</div>}
            {r.installments.map((i) => {
              const open = installmentOpen(i);
              const late = open > 0 && i.dueDate < today();
              return (
                <div key={i.id} className="row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                  <span>Parcela {i.number}/{r.installments.length}: {money(i.amount)} · vence {fmtDate(i.dueDate)}
                    {open <= 0 ? ' · paga' : ` · faltam ${money(open)}${late ? ' · ATRASADA' : ''}`}</span>
                  {open > 0 && r.status !== 'cancelada' && <>
                    <input inputMode="decimal" placeholder={money(open)} style={{ width: 100 }}
                      value={payAmounts[i.id] || ''} onChange={(e) => setPayAmounts((s) => ({ ...s, [i.id]: e.target.value }))} />
                    <select value={payMethods[i.id] || 'Pix'} onChange={(e) => setPayMethods((s) => ({ ...s, [i.id]: e.target.value }))}>
                      {METHODS.map((m) => <option key={m}>{m}</option>)}
                    </select>
                    <button className="btn btn-sm" disabled={busy === i.id} onClick={() => pay(r, i.id, open)}>Baixar</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => remind(r, i.id)}>Lembrar no WhatsApp</button>
                  </>}
                </div>
              );
            })}
            {r.status !== 'cancelada' && receivablePaid(r) === 0 && (
              <button className="btn btn-sm btn-ghost" style={{ marginTop: 6 }} onClick={() => cancel(r)}>Cancelar conta</button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
