import { useDeferredValue, useMemo, useState } from 'react';
import type { DB } from '../types';
import { brl, fmtDate, formatCpfCnpj, isValidCpfCnpj, orderTotal, uid, whatsappLink } from '../store';
import { dormantCustomers, dormantMessage, type DormantCustomer } from '../dormant';
import { filterCustomers } from '../customerSearch';
import { applyCustomerEdit, validateCustomerEdit, type CustomerEditInput } from '../customerEdit';
import { nextShown, pageOf } from '../pagination';

export default function Customers({
  db,
  update,
  onNewOrder,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  /** Abre o formulário de nova OS já com este cliente selecionado. */
  onNewOrder?: (customerId: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [cpf, setCpf] = useState('');
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<CustomerEditInput | null>(null);
  const [editError, setEditError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [calling, setCalling] = useState<DormantCustomer | null>(null);
  const [callMessage, setCallMessage] = useState('');
  // Só recalcula quando clientes/OS/vendas mudam — não a cada
  // sincronização de outra coleção com a aba aberta.
  const dormant = useMemo(
    () => dormantCustomers(db),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db.customers, db.orders, db.sales],
  );
  // Base grande (6.814 clientes do SHOficina): a busca varre a base
  // local inteira, mas a tela desenha em levas — desenhar tudo de uma
  // vez travava o PC ("parou nos 5 mil clientes", 29/12/2026).
  // Levas menores que as outras listas: nesta aba são DUAS tabelas na
  // tela (clientes + sumidos); 100+50 linhas em cartão no celular
  // pesavam na abertura. Busca continua na base inteira.
  const PAGE = 50;
  const [shown, setShown] = useState(PAGE);
  const [dormantShown, setDormantShown] = useState(20);
  // Digitar não espera a lista: o campo responde na hora e o filtro
  // acompanha (useDeferredValue), sem travar tecla a tecla.
  const deferredSearch = useDeferredValue(search);
  const filtered = useMemo(
    () => filterCustomers(db.customers, deferredSearch),
    [db.customers, deferredSearch],
  );
  const visible = pageOf(filtered, shown);
  const dormantVisible = pageOf(dormant, dormantShown);
  // Contagem de OS por cliente num mapa só: antes cada linha varria
  // as 4.374 OS (6.814 x 4.374 por desenho).
  const orderCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of db.orders) map.set(o.customerId, (map.get(o.customerId) || 0) + 1);
    return map;
  }, [db.orders]);

  const customerById = useMemo(
    () => new Map(db.customers.map((c) => [c.id, c])),
    [db.customers],
  );
  const selected = customerById.get(selectedId);
  const history = useMemo(
    () => (selectedId
      ? db.orders.filter((o) => o.customerId === selectedId).sort((a, b) => b.number - a.number)
      : []),
    [db.orders, selectedId],
  );

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !phone.trim()) return;
    if (!isValidCpfCnpj(cpf)) { setError('CPF/CNPJ inválido. Confira os números ou deixe em branco.'); return; }
    update((d) => { d.customers.push({ id: uid(), name: name.trim(), phone: phone.trim(), cpf: formatCpfCnpj(cpf), address: address.trim(), createdAt: new Date().toISOString() }); });
    setShowForm(false); setName(''); setPhone(''); setCpf(''); setAddress(''); setError('');
  }

  function openEdit() {
    if (!selected) return;
    setEditError('');
    setEditing({
      name: selected.name,
      phone: selected.phone,
      cpf: selected.cpf || '',
      address: selected.address || '',
    });
  }

  function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !editing) return;
    const problem = validateCustomerEdit(editing, selected);
    if (problem) { setEditError(problem); return; }
    const input = editing;
    const id = selected.id;
    update((d) => { applyCustomerEdit(d, id, input); });
    setEditing(null); setEditError('');
  }

  return (
    <div>
      <h1>Clientes</h1>
      <p className="subtitle">Cadastro com histórico de ordens de serviço e WhatsApp.</p>
      <div className="toolbar">
        <input type="search" placeholder="Buscar por nome, telefone ou CPF…" value={search} onChange={(e) => { setSearch(e.target.value); setShown(PAGE); }} />
        <span className="spacer" />
        <button className="btn" onClick={() => setShowForm(true)}>+ Novo cliente</button>
      </div>
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="panel" style={{ padding: 0 }}>
          <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Nome</th><th>Telefone</th><th>OS</th><th></th></tr></thead>
            <tbody>
              {visible.map((c) => (
                <tr key={c.id} className="clickable" onClick={() => setSelectedId(c.id)}>
                  <td data-label="Nome"><strong>{c.name}</strong></td>
                  <td data-label="Telefone">{c.phone}</td>
                  <td data-label="OS">{orderCount.get(c.id) || 0}</td>
                  <td><a href={whatsappLink(c.phone, '')} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>WhatsApp</a></td>
                </tr>
              ))}
              {filtered.length === 0 && <tr><td colSpan={4}><div className="empty">Nenhum cliente. Cadastre o primeiro.</div></td></tr>}
            </tbody>
          </table>
          </div>
          <div style={{ padding: '12px 16px', display: 'flex', gap: 12, alignItems: 'center' }}>
            <span className="muted small">Mostrando {visible.length.toLocaleString('pt-BR')} de {filtered.length.toLocaleString('pt-BR')} cliente(s){search ? ' na busca' : ''}.</span>
            {visible.length < filtered.length && (
              <button className="btn secondary" onClick={() => setShown((v) => nextShown(v, filtered.length, PAGE))}>Mostrar mais</button>
            )}
          </div>
        </div>
        <div className="panel">
          {selected ? (
            <>
              <h2>{selected.name}</h2>
              <p className="muted">{selected.phone}{selected.cpf ? ` • CPF/CNPJ ${selected.cpf}` : ''} • Cliente desde {fmtDate(selected.createdAt)}</p>
              {selected.address && <p className="muted">{selected.address}</p>}
              <div className="toolbar" style={{ marginBottom: 12 }}>
                <button className="btn" onClick={() => onNewOrder?.(selected.id)}>+ Nova OS para este cliente</button>
                <button className="btn secondary" onClick={openEdit}>Editar dados</button>
                <a className="btn secondary" href={whatsappLink(selected.phone, `Olá ${selected.name}! Aqui é da ${db.settings.shopName}.`)} target="_blank" rel="noreferrer">WhatsApp</a>
              </div>
              <h3>Histórico de OS</h3>
              {history.length === 0 && <p className="muted">Sem ordens de serviço ainda.</p>}
              <table className="data">
                <thead><tr><th>OS</th><th>Aparelho</th><th>Status</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {history.map((o) => (
                    <tr key={o.id}><td data-label="OS">#{o.number}</td><td data-label="Aparelho">{o.deviceBrand} {o.deviceModel}</td><td data-label="Status">{o.status}</td><td data-label="Total" className="num">{brl(orderTotal(o))}</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <p className="muted">Clique num cliente para ver o histórico de OS.</p>
          )}
        </div>
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <div style={{ padding: '20px 22px 0' }}>
          <h2 style={{ margin: 0 }}>Cliente que sumiu</h2>
          <p className="muted small">Sem serviço há mais de 6 meses e sem aparelho na loja, quem sumiu há mais tempo primeiro. Chamar nunca envia sozinho: a mensagem abre editável e quem envia é você.</p>
        </div>
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Cliente</th><th>Telefone</th><th>Último serviço/compra</th><th>Sumiu há</th><th></th></tr></thead>
            <tbody>
              {dormantVisible.map((x) => (
                <tr key={x.customer.id}>
                  <td data-label="Cliente"><strong>{x.customer.name}</strong></td>
                  <td data-label="Telefone">{x.customer.phone}</td>
                  <td data-label="Último serviço">{x.lastLabel} • {fmtDate(x.lastAt)}</td>
                  <td data-label="Sumiu há">{x.monthsAway} meses</td>
                  <td>
                    <button className="btn secondary" onClick={() => { setCalling(x); setCallMessage(dormantMessage(x.customer.name, db.settings.shopName)); }}>Chamar no WhatsApp</button>{' '}
                    <button className="link-btn" onClick={() => update((d) => { const c = d.customers.find((y) => y.id === x.customer.id); if (c) c.lastContactedAt = new Date().toISOString(); })}>Já chamei</button>
                  </td>
                </tr>
              ))}
              {dormant.length === 0 && <tr><td colSpan={5}><div className="empty">Nenhum cliente sumido há mais de 6 meses.</div></td></tr>}
            </tbody>
          </table>
        </div>
        {dormant.length > 0 && (
          <div style={{ padding: '12px 16px', display: 'flex', gap: 12, alignItems: 'center' }}>
            <span className="muted small">Mostrando {dormantVisible.length.toLocaleString('pt-BR')} de {dormant.length.toLocaleString('pt-BR')} cliente(s) sumido(s).</span>
            {dormantVisible.length < dormant.length && (
              <button className="btn secondary" onClick={() => setDormantShown((v) => nextShown(v, dormant.length, 20))}>Mostrar mais</button>
            )}
          </div>
        )}
      </div>
      {calling && (
        <div className="modal-backdrop" onClick={() => setCalling(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Chamar {calling.customer.name}</h2>
            <p className="muted small">Confira e edite a mensagem. O WhatsApp abre com ela pronta; o envio é seu.</p>
            <div className="field"><label>Mensagem</label><textarea rows={5} value={callMessage} onChange={(e) => setCallMessage(e.target.value)} /></div>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => setCalling(null)}>Cancelar</button>
              <a
                className="btn"
                href={whatsappLink(calling.customer.phone, callMessage)}
                target="_blank"
                rel="noreferrer"
                onClick={() => setCalling(null)}
              >Abrir WhatsApp</a>
            </div>
          </div>
        </div>
      )}
      {showForm && (
        <div className="modal-backdrop" onClick={() => setShowForm(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Novo cliente</h2>
            <form onSubmit={submit}>
              <div className="field"><label>Nome</label><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></div>
              <div className="field"><label>Telefone / WhatsApp</label><input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(62) 99999-9999" /></div>
              <div className="field"><label>CPF/CNPJ (opcional)</label><input value={cpf} onChange={(e) => setCpf(e.target.value)} placeholder="Sai impresso na OS em folha A4" inputMode="numeric" /></div>
              <div className="field"><label>Endereço (opcional)</label><input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Rua, número, bairro" /></div>
              {error && <p className="error">{error}</p>}
              <div className="actions">
                <button type="button" className="btn ghost" onClick={() => setShowForm(false)}>Cancelar</button>
                <button type="submit" className="btn">Salvar cliente</button>
              </div>
            </form>
          </div>
        </div>
      )}
      {editing && selected && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Editar dados do cliente</h2>
            <p className="muted small">Vale para as OS, vendas, contas a receber e etiqueta deste cliente. Não apaga nem junta com outro cadastro.</p>
            <form onSubmit={submitEdit}>
              <div className="field"><label>Nome</label><input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} autoFocus /></div>
              <div className="field"><label>Telefone / WhatsApp</label><input value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} placeholder="(62) 99999-9999" inputMode="tel" /></div>
              <div className="field"><label>CPF/CNPJ (opcional)</label><input value={editing.cpf} onChange={(e) => setEditing({ ...editing, cpf: e.target.value })} placeholder="Sai impresso na OS em folha A4" inputMode="numeric" /></div>
              <div className="field"><label>Endereço (opcional)</label><input value={editing.address} onChange={(e) => setEditing({ ...editing, address: e.target.value })} placeholder="Rua, número, bairro" /></div>
              {editError && <p className="error">{editError}</p>}
              <div className="actions">
                <button type="button" className="btn ghost" onClick={() => setEditing(null)}>Cancelar</button>
                <button type="submit" className="btn">Salvar alterações</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
