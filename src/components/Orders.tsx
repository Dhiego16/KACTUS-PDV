import { useEffect, useMemo, useRef, useState } from 'react';
import type { DB, OrderPhoto, OrderStatus, ServiceOrder, User } from '../types';
import { ORDER_STATUSES } from '../types';
import { brl, buildNotificationMessage, canEditDiagnosis, chipLabel, canSeeDevicePassword, deliveredUnpaidWarning, fmtDate, fmtDateTime, fmtExpectedDate, formatCpfCnpj, isDeliveredUnpaid, normalizeExpectedDate, orderTotal, quickExpectedDate, searchWarranty, toDatetimeLocalValue, todayISO, uid, validateOrderForm, warrantyText, whatsappLink } from '../store';
import { reserveOrderNumber, DataEpochChangedError, fetchOrderPhotos } from '../cloud';
import { nextOrderNumberAfter } from '../cloudSync';
import { alertPopup, confirmPopup } from '../popupQueue';
import { PrintDoc, PrintPreview } from './PrintDoc';
import { OS_PRINT_FORMAT } from '../printFormat';
import OrderPhotos from './OrderPhotos';
import { assistanceCustomers, hasExactCustomer, searchCustomers } from '../customerSearch';
import { LIST_PAGE_SIZE, nextShown, pageOf } from '../pagination';
import PendingOrders from './PendingOrders';
import NfsePanel from './NfsePanel';
import { BrandInput } from './BrandInput';
import { canDeleteOrderRole, deleteOrderFromDb, orderDeleteBlocker, orderDeleteConfirmText } from '../orderDelete';
import { nfseOrderState } from '../nfse';

function statusPill(s: OrderStatus): string {
  if (s === 'Pronto') return 'pill green';
  if (s === 'Entregue') return 'pill gray';
  if (s === 'Aguard. aprovação') return 'pill amber';
  if (s === 'Em reparo') return 'pill blue';
  return 'pill gray';
}

export default function Orders({
  db,
  update,
  user,
  prefillCustomerId,
  onPrefillConsumed,
  initialOrderId,
  onInitialOrderConsumed,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
  /** Cliente pré-selecionado (ex.: "Nova OS" a partir da tela de Clientes). */
  prefillCustomerId?: string | null;
  onPrefillConsumed?: () => void;
  initialOrderId?: string | null;
  onInitialOrderConsumed?: () => void;
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('todos');
  const [techFilter, setTechFilter] = useState<string>('todos');
  const [showForm, setShowForm] = useState(false);
  const [selected, setSelected] = useState<ServiceOrder | null>(null);
  const [printOrder, setPrintOrder] = useState<ServiceOrder | null>(null);
  const [labelOrder, setLabelOrder] = useState<ServiceOrder | null>(null);
  // Busca de garantia do balcão: o texto digitado e a consulta já feita
  // (null = ainda não buscou; os resultados acompanham o banco ao vivo).
  const [warrantyQuery, setWarrantyQuery] = useState('');
  const [warrantySearch, setWarrantySearch] = useState<string | null>(null);
  const warrantyResults = useMemo(
    () => (warrantySearch === null ? [] : searchWarranty(db.orders, db.customers, warrantySearch, db.settings.warrantyMonths)),
    [db.orders, db.customers, db.settings.warrantyMonths, warrantySearch],
  );

  // Atalho: N abre nova OS (fora de campos de texto)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.key.toLowerCase() === 'n' && !showForm && !selected) setShowForm(true);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [showForm, selected]);

  // Mapa id→cliente: com 6.814 clientes e 4.374 OS, procurar na lista
  // a cada linha/filtro era dezenas de milhões de comparações.
  const customerById = useMemo(() => new Map(db.customers.map((c) => [c.id, c])), [db.customers]);
  const customerName = (id: string) => customerById.get(id)?.name || '—';
  const customerPhone = (id: string) => customerById.get(id)?.phone || '';

  const technicians = db.users.filter((u) => u.role === 'tecnico' || u.role === 'admin');
  const techName = (id: string) => db.users.find((u) => u.id === id)?.name || '—';

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return db.orders
      .filter((o) => (statusFilter === 'todos' ? true : o.status === statusFilter))
      .filter((o) => (techFilter === 'todos' ? true : o.technicianId === techFilter))
      .filter((o) => {
        if (!q) return true;
        return (
          String(o.number).includes(q) ||
          customerName(o.customerId).toLowerCase().includes(q) ||
          `${o.deviceBrand} ${o.deviceModel}`.toLowerCase().includes(q) ||
          o.defect.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.number - a.number);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db.orders, db.customers, search, statusFilter, techFilter]);

  // Desenho em levas (base do SHOficina: 4.374 OS): filtro/busca na
  // base inteira, tela mostra 100 por vez com a contagem total.
  const [shown, setShown] = useState(LIST_PAGE_SIZE);
  useEffect(() => { setShown(LIST_PAGE_SIZE); }, [search, statusFilter, techFilter]);
  const visible = pageOf(filtered, shown);

  function buildNotice(order: ServiceOrder, status: OrderStatus) {
    const name = customerName(order.customerId);
    const phone = customerPhone(order.customerId);
    // O aviso interno nasce SEMPRE, mesmo sem telefone do cliente: é ele
    // que sincroniza e dispara o toast no aparelho do atendente/dono.
    // Sem telefone, só não há WhatsApp para enviar (a aba Avisos mostra
    // "sem telefone" e esconde o botão de envio).
    const message = buildNotificationMessage(db.settings, order, name, status);
    return {
      id: uid(),
      kind: 'os' as const,
      orderId: order.id,
      orderNumber: order.number,
      phone,
      message,
      status: 'pendente' as const,
      createdAt: new Date().toISOString(),
      createdBy: { id: user.id, name: user.name },
    };
  }

  function notify(order: ServiceOrder, status: OrderStatus) {
    const notice = buildNotice(order, status);
    update((d) => {
      d.notifications.unshift(notice);
    });
  }

  // Abrir o formulário de nova OS já com o cliente pré-selecionado (vindo de Clientes)
  useEffect(() => {
    if (prefillCustomerId) {
      setShowForm(true);
      onPrefillConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillCustomerId]);

  useEffect(() => {
    if (!initialOrderId) return;
    const found = db.orders.find((o) => o.id === initialOrderId);
    if (found) { setSelected(found); onInitialOrderConsumed?.(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialOrderId, db.orders]);

  // Detalhe e impressão sempre a partir da OS atual do banco (que recebe
  // as mudanças dos outros aparelhos em tempo real), nunca da foto tirada
  // ao clicar na lista. Se a OS sumiu (excluída em outro aparelho), cai
  // para a última cópia conhecida.
  const selectedLive = selected ? db.orders.find((o) => o.id === selected.id) || selected : null;
  const printLive = printOrder ? db.orders.find((o) => o.id === printOrder.id) || printOrder : null;

  function saveOrderStatus(order: ServiceOrder, status: OrderStatus) {
    const deliveredAt = status === 'Entregue' ? todayISO() : order.deliveredAt || '';
    const statusChangedAt = new Date().toISOString();
    const updated = { ...order, status, deliveredAt, statusChangedAt };
    const notice = buildNotice(updated, status);
    // Status e aviso na MESMA gravação: sobem num diff só e chegam
    // juntos no outro aparelho. Em duas gravações, a OS mudava na
    // hora no PC e o toast só aparecia ~10s depois (relato 01/01/2027).
    update((d) => {
      const o = d.orders.find((x) => x.id === order.id);
      if (o) {
        o.status = status;
        o.statusChangedAt = statusChangedAt;
        if (status === 'Entregue' && !o.deliveredAt) o.deliveredAt = todayISO();
      }
      d.notifications.unshift(notice);
    });
    setSelected(updated);
  }

  return (
    <div>
      <h1>Ordens de Serviço</h1>
      <p className="subtitle">Fila de consertos da loja. Clique numa OS para abrir os detalhes. Atalho: <kbd>N</kbd> nova OS.</p>
      {user.role !== 'tecnico' && <PendingOrders db={db} update={update} user={user} onOpen={setSelected} />}

      <div className="panel warranty-panel">
        <h2>Buscar garantia</h2>
        <p className="muted small">Digite o telefone do cliente (com ou sem DDD) ou o número da OS. A garantia é de {warrantyText(db.settings.warrantyMonths)} a partir da data de entrega.</p>
        <form
          className="toolbar"
          style={{ marginBottom: 0 }}
          onSubmit={(e) => { e.preventDefault(); setWarrantySearch(warrantyQuery.trim()); }}
        >
          <input
            type="search"
            inputMode="tel"
            placeholder="Telefone do cliente ou nº da OS…"
            value={warrantyQuery}
            onChange={(e) => setWarrantyQuery(e.target.value)}
            aria-label="Buscar garantia por telefone ou número da OS"
          />
          <button type="submit" className="btn">Buscar garantia</button>
          {warrantySearch !== null && (
            <button type="button" className="btn ghost" onClick={() => { setWarrantyQuery(''); setWarrantySearch(null); }}>Limpar</button>
          )}
        </form>
        {warrantySearch !== null && warrantyResults.length === 0 && (
          <div className="empty">Nenhuma OS encontrada para “{warrantySearch}”. Confira o telefone ou o número da OS e tente de novo.</div>
        )}
        {warrantyResults.length > 0 && (
          <div className="warranty-results">
            {warrantyResults.map(({ order: o, customerName: name, customerPhone: phone, status }) => (
              <button key={o.id} type="button" className="warranty-card" onClick={() => setSelected(o)}>
                <span className="warranty-card-head">
                  <strong>OS #{o.number} — {name}</strong>
                  {status.state === 'valida' && <span className="pill green">Garantia válida</span>}
                  {status.state === 'vencida' && <span className="pill red">Garantia vencida</span>}
                  {status.state === 'sem-data' && <span className="pill gray">Sem data de entrega</span>}
                </span>
                <span className="muted small">{o.deviceBrand} {o.deviceModel}{phone ? ` • ${phone}` : ''} • Status: {o.status}</span>
                <span><strong>Serviço feito:</strong> {o.serviceDone || '—'}{!o.serviceDone && o.defect ? ` (defeito relatado: ${o.defect})` : ''}</span>
                {status.state === 'sem-data' ? (
                  <span>Entrega não registrada nesta OS — não dá para calcular o prazo da garantia.</span>
                ) : (
                  <span>
                    Entregue em <strong>{fmtDate(o.deliveredAt)}</strong> • Garantia até <strong>{fmtDate(status.endDate)}</strong>
                    {status.state === 'valida'
                      ? status.daysRemaining === 0
                        ? ' — vence hoje.'
                        : ` — ainda vale, faltam ${status.daysRemaining} ${status.daysRemaining === 1 ? 'dia' : 'dias'}.`
                      : ` — venceu há ${Math.abs(status.daysRemaining || 0)} ${Math.abs(status.daysRemaining || 0) === 1 ? 'dia' : 'dias'}.`}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="toolbar">
        <input type="search" placeholder="Buscar por nº, cliente, aparelho ou defeito…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="todos">Todos os status</option>
          {ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={techFilter} onChange={(e) => setTechFilter(e.target.value)} title="Filtrar por técnico">
          <option value="todos">Todos os técnicos</option>
          {technicians.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <span className="spacer" />
        <button className="btn" onClick={() => setShowForm(true)}>+ Nova OS <kbd>N</kbd></button>
      </div>

      <div className="panel" style={{ padding: 0 }}>
        <div className="table-wrap">
        <table className="data">
          <thead>
            <tr><th>OS</th><th>Cliente</th><th>Aparelho</th><th>Defeito</th><th>Técnico</th><th>Status</th><th>Previsão</th><th className="num">Total</th><th>Pago</th><th>Aberta</th></tr>
          </thead>
          <tbody>
            {visible.map((o) => (
              <tr key={o.id} className="clickable" onClick={() => setSelected(o)}>
                <td data-label="OS"><strong>#{o.number}</strong></td>
                <td data-label="Cliente">{customerName(o.customerId)}</td>
                <td data-label="Aparelho">{o.deviceBrand} {o.deviceModel}<div className="muted small">Chip: {chipLabel(o.hasChip)}</div></td>
                <td data-label="Defeito">{o.defect}</td>
                <td data-label="Técnico">{techName(o.technicianId)}</td>
                <td data-label="Status"><span className={statusPill(o.status)}>{o.status}</span>{isDeliveredUnpaid(o) && <span className="pill red" style={{ marginLeft: 6 }}>Não paga</span>}</td>
                <td data-label="Previsão">{fmtExpectedDate(o.expectedDate)}</td>
                <td data-label="Total" className="num">{brl(orderTotal(o))}</td>
                <td data-label="Pago">{o.paid ? 'Sim' : 'Não'}</td>
                <td data-label="Aberta">{fmtDateTime(o.createdAt)}</td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={10}><div className="empty">Nenhuma OS encontrada. Cadastre clientes e produtos e abra a primeira OS.</div></td></tr>
            )}
          </tbody>
        </table>
        </div>
        <div style={{ padding: '12px 16px', display: 'flex', gap: 12, alignItems: 'center' }}>
          <span className="muted small">Mostrando {visible.length.toLocaleString('pt-BR')} de {filtered.length.toLocaleString('pt-BR')} OS.</span>
          {visible.length < filtered.length && (
            <button className="btn secondary" onClick={() => setShown((v) => nextShown(v, filtered.length))}>Mostrar mais</button>
          )}
        </div>
      </div>

      {showForm && <OrderForm db={db} update={update} user={user} initialCustomerId={prefillCustomerId || undefined} onClose={() => setShowForm(false)} onCreated={(o) => { setShowForm(false); notify(o, 'Recebido'); setSelected(o); }} />}
      {selectedLive && (
        <OrderDetail
          key={selectedLive.id}
          db={db}
          update={update}
          order={selectedLive}
          user={user}
          onClose={() => setSelected(null)}
          onStatusChange={(o, s) => saveOrderStatus(o, s)}
          onPrint={() => setPrintOrder(selectedLive)}
          onPrintLabel={() => setLabelOrder(selectedLive)}
          onChanged={(o) => setSelected(o)}
          onDeleted={() => setSelected(null)}
        />
      )}
      {labelOrder && (
        <>
          <PrintDoc format="thermal-80" settings={db.settings} order={db.orders.find((o) => o.id === labelOrder.id) || labelOrder} customer={db.customers.find((c) => c.id === labelOrder.customerId)} qrLabel />
          <PrintPreview title={`Etiqueta QR da OS #${labelOrder.number}`} format="thermal-80" onFormat={() => {}} allowedFormats={['thermal-80']} hint="Etiqueta para colar no aparelho: sai na térmica designada. O QR abre a OS pedindo login." settings={db.settings} kind="cupom" onClose={() => setLabelOrder(null)}>
            <p><strong>OS #{labelOrder.number}</strong> — {customerName(labelOrder.customerId)}</p>
            <p className="muted small">Número grande, QR, cliente, aparelho, data e status. Sem telefone, CPF, IMEI ou senha. Reimprimir é só abrir de novo.</p>
          </PrintPreview>
        </>
      )}
      {printLive && (
        <>
          <PrintDoc format={OS_PRINT_FORMAT} settings={db.settings} order={printLive} customer={db.customers.find((c) => c.id === printLive.customerId)} technicianName={techName(printLive.technicianId)} printedBy={user.name} />
          <PrintPreview title={`Imprimir OS #${printLive.number}`} format={OS_PRINT_FORMAT} onFormat={() => {}} allowedFormats={[OS_PRINT_FORMAT]} hint="A OS sai em folha A4 em 2 vias (cliente e loja), com as assinaturas, na impressora designada pelo dono." settings={db.settings} kind="os" onClose={() => setPrintOrder(null)}>
            <PrintDocPreview order={printLive} customerName={customerName(printLive.customerId)} />
          </PrintPreview>
        </>
      )}
    </div>
  );
}

function PrintDocPreview({ order, customerName }: { order: ServiceOrder; customerName: string }) {
  return (
    <div style={{ fontSize: 14 }}>
      <p><strong>OS #{order.number}</strong> — {customerName}</p>
      <p>{order.deviceBrand} {order.deviceModel} — {order.defect}</p>
      <p>Status: {order.status} • Previsão: {fmtExpectedDate(order.expectedDate)}</p>
      <p>Peças/serviços: {order.parts.map((p) => `${p.qty}x ${p.name}`).join(', ') || '—'}{order.laborCost > 0 ? ` • Serviço já incluído: ${brl(order.laborCost)}` : ''}</p>
      <p><strong>Total: {brl(orderTotal(order))}</strong></p>
      <p className="muted small">A prévia acima é um resumo. O documento impresso sai em folha A4, com logo, endereço, WhatsApp, garantia e assinaturas.</p>
    </div>
  );
}

function OrderForm({
  db,
  update,
  user,
  initialCustomerId,
  onClose,
  onCreated,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
  initialCustomerId?: string;
  onClose: () => void;
  onCreated: (o: ServiceOrder) => void;
}) {
  // Cliente por busca digitando (28/12/2026): nada de lista gigante nem
  // assinante UniTV misturado — só cliente da assistência com nome
  // parecido aparece; sem nome igual, botão de adicionar novo cliente.
  const assistance = useMemo(() => assistanceCustomers(db), [db]);
  // Marcas já usadas (OS + vendas de aparelho) para as sugestões.
  const usedBrands = useMemo(
    () => [...db.orders, ...(db.deviceSales ?? [])].map((x) => x.deviceBrand),
    [db],
  );
  const initialCustomer = initialCustomerId
    ? assistance.find((c) => c.id === initialCustomerId)
    : undefined;
  const [customerId, setCustomerId] = useState(initialCustomer?.id || '');
  const [customerQuery, setCustomerQuery] = useState(initialCustomer?.name || '');
  const selectedCustomer = assistance.find((c) => c.id === customerId);
  const customerOptions =
    customerId && customerId !== '__new__'
      ? []
      : searchCustomers(assistance, customerQuery);
  const showAddCustomer =
    customerId !== '__new__' &&
    customerQuery.trim().length >= 2 &&
    !hasExactCustomer(assistance, customerQuery);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newCpf, setNewCpf] = useState('');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [imei, setImei] = useState('');
  const [devicePassword, setDevicePassword] = useState('');
  const [defect, setDefect] = useState('');
  // Chip: obrigatório na OS nova, sem pré-marcar (31/12/2026).
  const [hasChip, setHasChip] = useState<boolean | null>(null);
  const [chipError, setChipError] = useState(false);
  const [priority, setPriority] = useState<'Baixa' | 'Normal' | 'Alta' | 'Urgente'>('Normal');
  const [expected, setExpected] = useState(todayISO());
  const [serviceName, setServiceName] = useState('');
  const [servicePrice, setServicePrice] = useState(0);
  const [serviceCost, setServiceCost] = useState(0);
  const [error, setError] = useState('');
  const [photos, setPhotos] = useState<OrderPhoto[]>([]);
  // Trava contra duplo envio enquanto o número da OS é reservado na nuvem.
  const [saving, setSaving] = useState(false);

  // Esc fecha o modal
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    // Validação ANTES de criar o cliente novo (Fase 2, item 2c): antes o
    // cliente era criado primeiro e ficava órfão quando marca, modelo ou
    // defeito falhavam na validação. A ordem das checagens está em
    // validateOrderForm (store.ts).
    const err = validateOrderForm({
      brand, model, defect,
      customerId, newName, newPhone, newCpf, hasChip,
    });
    if (err) { setError(err); setChipError(typeof hasChip !== 'boolean'); return; }
    let cid = customerId;
    if (customerId === '__new__') {
      cid = uid();
      update((d) => { d.customers.push({ id: cid, name: newName.trim(), phone: newPhone.trim(), cpf: formatCpfCnpj(newCpf), createdAt: new Date().toISOString() }); });
    }
    setSaving(true);
    // Reserva o número na nuvem (transação atômica) para dois computadores
    // nunca criarem duas OS com o mesmo número. Sem nuvem (offline), usa
    // o contador local como antes. Se a loja foi limpa em outro aparelho
    // (geração nova), aborta: criar com o contador antigo ressuscitaria
    // dado apagado e reusaria número.
    let reserved: number | null;
    try {
      // Sequência única com o SHOficina: o piso é o maior número
      // existente + 1, nunca só o contador (que pode estar atrás).
      reserved = await reserveOrderNumber(nextOrderNumberAfter(db.orders, db.nextOrderNumber), db.dataEpoch ?? 0);
    } catch (e) {
      setSaving(false);
      setError(e instanceof DataEpochChangedError ? e.message : 'Não foi possível reservar o número da OS. Tente de novo.');
      return;
    }
    const number = reserved ?? nextOrderNumberAfter(db.orders, db.nextOrderNumber);
    const order: ServiceOrder = {
      id: uid(),
      number,
      customerId: cid,
      technicianId: user.role === 'tecnico' ? user.id : '',
      deviceBrand: brand.trim(),
      deviceModel: model.trim(),
      imei: imei.trim(),
      devicePassword,
      hasChip,
      defect: defect.trim(),
      diagnosis: '',
      serviceDone: '',
      priority,
      status: 'Recebido',
      expectedDate: expected,
      // Sem mão de obra separada: o preço da peça/serviço já inclui.
      laborCost: 0,
      discount: 0,
      parts: serviceName.trim() && servicePrice > 0
        ? [{ productId: `avulso-${uid()}`, name: serviceName.trim(), price: servicePrice, qty: 1, cost: user.role === 'admin' && serviceCost > 0 ? serviceCost : null }]
        : [],
      paid: false,
      paymentMethod: '',
      internalNotes: '',
      createdAt: new Date().toISOString(),
      statusChangedAt: new Date().toISOString(),
      deliveredAt: '',
      photos,
    };
    // Número reaproveitado (excluído antes) é menor que o contador:
    // o contador local não anda, senão a próxima manual pula número.
    update((d) => { d.orders.push(order); d.nextOrderNumber = Math.max(d.nextOrderNumber, number + 1); });
    setSaving(false);
    onCreated(order);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>Nova ordem de serviço</h2>
        <form onSubmit={submit}>
          <div className="grid-2">
            <div className="field">
              <label>Cliente</label>
              {selectedCustomer ? (
                <div className="customer-selected">
                  <span><strong>{selectedCustomer.name}</strong>{selectedCustomer.phone ? ` — ${selectedCustomer.phone}` : ''}</span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => { setCustomerId(''); setCustomerQuery(''); }}
                  >Trocar</button>
                </div>
              ) : customerId === '__new__' ? (
                <div className="customer-selected">
                  <span>Novo cliente: <strong>{newName || customerQuery}</strong></span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => { setCustomerId(''); setCustomerQuery(''); setNewName(''); }}
                  >Trocar</button>
                </div>
              ) : (
                <>
                  <input
                    value={customerQuery}
                    onChange={(e) => { setCustomerQuery(e.target.value); setCustomerId(''); }}
                    placeholder="Digite o nome do cliente…"
                    autoComplete="off"
                  />
                  {customerOptions.length > 0 && (
                    <div className="customer-options">
                      {customerOptions.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="customer-option"
                          onClick={() => { setCustomerId(c.id); setCustomerQuery(c.name); }}
                        >
                          <strong>{c.name}</strong>
                          {c.phone && <span className="muted"> — {c.phone}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                  {showAddCustomer && (
                    <button
                      type="button"
                      className="btn secondary block customer-add"
                      onClick={() => { setCustomerId('__new__'); setNewName(customerQuery.trim()); }}
                    >+ Adicionar novo cliente</button>
                  )}
                </>
              )}
            </div>
            <div className="field">
              <label>Prioridade</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
                <option>Baixa</option><option>Normal</option><option>Alta</option><option>Urgente</option>
              </select>
            </div>
          </div>
          {customerId === '__new__' && (
            <div className="grid-2">
              <div className="field"><label>Nome do cliente</label><input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus /></div>
              <div className="field"><label>Telefone / WhatsApp</label><input value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="(62) 99999-9999" /></div>
              <div className="field"><label>CPF/CNPJ (opcional)</label><input value={newCpf} onChange={(e) => setNewCpf(e.target.value)} placeholder="Sai impresso na OS em folha A4" inputMode="numeric" /></div>
            </div>
          )}
          <div className="grid-4">
            <div className="field"><label>Marca</label><BrandInput value={brand} onChange={setBrand} usedBrands={usedBrands} /></div>
            <div className="field"><label>Modelo</label><input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Galaxy A14, iPhone 11…" /></div>
            <div className="field"><label>IMEI (opcional)</label><input value={imei} onChange={(e) => setImei(e.target.value)} /></div>
            {canSeeDevicePassword(user.role) && (
              <div className="field"><label>Senha do aparelho</label><input value={devicePassword} onChange={(e) => setDevicePassword(e.target.value)} /></div>
            )}
          </div>
          <div className="field"><label>Defeito relatado</label><textarea rows={2} value={defect} onChange={(e) => setDefect(e.target.value)} placeholder="Ex.: tela trincada, não liga, bateria viciada…" /></div>
          <div className={`field chip-field${chipError ? ' chip-field-error' : ''}`} role="radiogroup" aria-label="Celular deixado com chip ou sem chip (obrigatório)">
            <label>O celular foi deixado com chip? <span className="chip-required">(obrigatório)</span></label>
            <div className="chip-choices">
              <label className={`chip-choice${hasChip === true ? ' selected' : ''}`}>
                <input type="radio" name="has-chip" checked={hasChip === true} onChange={() => { setHasChip(true); setChipError(false); }} />
                Com chip
              </label>
              <label className={`chip-choice${hasChip === false ? ' selected' : ''}`}>
                <input type="radio" name="has-chip" checked={hasChip === false} onChange={() => { setHasChip(false); setChipError(false); }} />
                Sem chip
              </label>
            </div>
            {chipError && <p className="error" style={{ margin: '6px 0 0' }}>Marque se o celular foi deixado com chip ou sem chip para abrir a OS.</p>}
          </div>
          <div className="grid-2">
            <div className="field">
              <label>Previsão de entrega</label>
              <input type="datetime-local" value={toDatetimeLocalValue(expected)} onChange={(e) => setExpected(normalizeExpectedDate(e.target.value))} />
              <div className="small" style={{ marginTop: 4 }}>
                <button type="button" className="link-btn" onClick={() => setExpected(quickExpectedDate(40))}>+40 min</button>{' '}
                <button type="button" className="link-btn" onClick={() => setExpected(quickExpectedDate(60))}>+1h</button>{' '}
                <button type="button" className="link-btn" onClick={() => setExpected(quickExpectedDate(120))}>+2h</button>
                <span className="muted"> · hora 00:00 = o dia inteiro</span>
              </div>
            </div>
          </div>
          <div className="grid-2">
            <div className="field"><label>Serviço/peça e valor fechado (opcional)</label><input value={serviceName} onChange={(e) => setServiceName(e.target.value)} placeholder="Ex.: Troca de tela — valor já com mão de obra" /></div>
            <div className="field"><label>Valor (R$)</label><input type="number" min={0} step="0.01" value={servicePrice || ''} onChange={(e) => setServicePrice(Number(e.target.value))} /></div>
          </div>
          {user.role === 'admin' && (
            <div className="field"><label>Custo da peça (R$, opcional — só para o relatório do dono)</label><input type="number" min={0} step="0.01" value={serviceCost || ''} onChange={(e) => setServiceCost(Number(e.target.value))} placeholder="Sem custo, o lucro fica como desconhecido" /></div>
          )}
          <OrderPhotos photos={photos} onChange={setPhotos} />
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
            <button type="submit" className="btn" disabled={saving}>{saving ? 'Abrindo…' : 'Abrir OS'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function OrderDetail({
  db,
  update,
  order,
  user,
  onClose,
  onStatusChange,
  onPrint,
  onPrintLabel,
  onChanged,
  onDeleted,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  order: ServiceOrder;
  user: User;
  onClose: () => void;
  onStatusChange: (o: ServiceOrder, s: OrderStatus) => void;
  onPrint: () => void;
  onPrintLabel: () => void;
  onChanged: (o: ServiceOrder) => void;
  onDeleted: () => void;
}) {
  const [diagnosis, setDiagnosis] = useState(order.diagnosis);
  const [serviceDone, setServiceDone] = useState(order.serviceDone);
  const [devicePassword, setDevicePassword] = useState(order.devicePassword);
  const [discount, setDiscount] = useState(order.discount);
  const [notes, setNotes] = useState(order.internalNotes);
  const [technicianId, setTechnicianId] = useState(order.technicianId || '');
  const [warrantyOf, setWarrantyOf] = useState(order.warrantyOfOrderId || '');
  const [hasChip, setHasChip] = useState<boolean | null>(typeof order.hasChip === 'boolean' ? order.hasChip : null);
  const [partId, setPartId] = useState('');
  const [customName, setCustomName] = useState('');
  const [customPrice, setCustomPrice] = useState(0);
  const [customCost, setCustomCost] = useState(0);
  const [partQty, setPartQty] = useState(1);
  // Status é local até salvar: trocar o status não gera o aviso na hora.
  // Antes, trocar o status avisava na hora com a OS como estava ao abrir o
  // modal (valor ainda não lançado) e a mensagem de "Pronto" saía R$ 0,00.
  const [status, setStatus] = useState<OrderStatus>(order.status);

  // A OS pode mudar em outro aparelho com o detalhe aberto aqui: os campos
  // acompanham a mudança remota, EXCETO os que a pessoa já editou nesta
  // tela (campo editado = diferente do valor anterior da OS; esse fica
  // como está para não atropelar a digitação).
  const prevOrderRef = useRef(order);
  useEffect(() => {
    const prev = prevOrderRef.current;
    prevOrderRef.current = order;
    if (prev === order) return;
    if (diagnosis === prev.diagnosis && order.diagnosis !== prev.diagnosis) setDiagnosis(order.diagnosis);
    if (serviceDone === prev.serviceDone && order.serviceDone !== prev.serviceDone) setServiceDone(order.serviceDone);
    if (devicePassword === prev.devicePassword && order.devicePassword !== prev.devicePassword) setDevicePassword(order.devicePassword);
    if (discount === prev.discount && order.discount !== prev.discount) setDiscount(order.discount);
    if (notes === prev.internalNotes && order.internalNotes !== prev.internalNotes) setNotes(order.internalNotes);
    if (technicianId === (prev.technicianId || '') && order.technicianId !== prev.technicianId) setTechnicianId(order.technicianId || '');
    if (hasChip === (typeof prev.hasChip === 'boolean' ? prev.hasChip : null) && order.hasChip !== prev.hasChip) setHasChip(typeof order.hasChip === 'boolean' ? order.hasChip : null);
    if (status === prev.status && order.status !== prev.status) setStatus(order.status);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order]);

  // Esc fecha o modal
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fotos da OS sob demanda (Supabase: order_photos fora da carga
  // inicial/Realtime; Firestore: já vêm no documento e isto é no-op).
  // A camada de nuvem injeta as fotos no DB da tela ao chegarem, sem
  // quebrar edição nem impressão.
  useEffect(() => {
    void fetchOrderPhotos(order.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id]);

  const customer = db.customers.find((c) => c.id === order.customerId);
  const live: ServiceOrder = { ...order, status, diagnosis, serviceDone, devicePassword, discount, internalNotes: notes, technicianId, warrantyOfOrderId: warrantyOf || undefined, hasChip };

  async function save() {
    // Fase 3 (3b): entregar sem pagamento tira a OS da lista "Cobrar OS"
    // sem avisar — pede confirmação e deixa voltar atrás.
    if (status === 'Entregue' && order.status !== 'Entregue') {
      const warn = deliveredUnpaidWarning({ number: order.number, status, paid: order.paid }, orderTotal(live));
      if (warn && !(await confirmPopup(warn, 'Entregar sem pagamento'))) return;
    }
    // Fase 3 (3d/3f): trava de interface — diagnóstico e senha do aparelho
    // vindos da UI de caixa não são gravados (o campo já vem travado na
    // tela; aqui é a garantia no salvamento). A trava é só de interface:
    // as regras do Firestore permitem escrita de OS para os três perfis.
    const diagToSave = canEditDiagnosis(user.role) ? diagnosis : order.diagnosis;
    const pwdToSave = canSeeDevicePassword(user.role) ? devicePassword : order.devicePassword;
    update((d) => {
      const o = d.orders.find((x) => x.id === order.id);
      if (o) { o.diagnosis = diagToSave; o.devicePassword = pwdToSave; o.serviceDone = serviceDone; o.discount = discount; o.internalNotes = notes; o.technicianId = technicianId; o.warrantyOfOrderId = warrantyOf || undefined; o.hasChip = hasChip; }
    });
    onChanged({ ...live, diagnosis: diagToSave, devicePassword: pwdToSave });
    // Se o status mudou, o aviso sai agora, com a OS já editada (valor final).
    if (status !== order.status) onStatusChange(live, status);
    // Salvar fecha o modal (bug reportado pelo Dhiego: só fechava em "Fechar")
    onClose();
  }

  /** Botões rápidos da previsão: gravam na hora, como o input de data/hora. */
  function setExpectedQuick(minutes: number) {
    const v = quickExpectedDate(minutes);
    update((d) => { const o = d.orders.find((x) => x.id === order.id); if (o) o.expectedDate = v; });
    onChanged({ ...live, expectedDate: v });
  }

  function addPart() {
    const p = db.products.find((x) => x.id === partId);
    if (!p || partQty < 1) return;
    if (p.stock < partQty) { void alertPopup(`Estoque insuficiente de ${p.name} (disponível: ${p.stock}).`); return; }
    update((d) => {
      const o = d.orders.find((x) => x.id === order.id);
      const prod = d.products.find((x) => x.id === p.id);
      if (!o || !prod) return;
      prod.stock -= partQty;
      const existing = o.parts.find((x) => x.productId === p.id);
      if (existing) existing.qty += partQty;
      else o.parts.push({ productId: p.id, name: p.name, price: p.price, qty: partQty, cost: p.cost > 0 ? p.cost : null });
    });
    const next = { ...live, parts: [...live.parts] };
    const ex = next.parts.find((x) => x.productId === p.id);
    if (ex) ex.qty += partQty; else next.parts.push({ productId: p.id, name: p.name, price: p.price, qty: partQty, cost: p.cost > 0 ? p.cost : null });
    onChanged(next);
  }

  /** Serviço/peça fora do estoque (formatação, limpeza, tela encomendada):
   * entra como item da OS com o valor fechado, já com mão de obra — sem
   * baixa de estoque e sem campo de mão de obra separado. */
  function addCustomService() {
    if (!customName.trim() || customPrice <= 0) return;
    const item = { productId: `avulso-${uid()}`, name: customName.trim(), price: customPrice, qty: 1, cost: user.role === 'admin' && customCost > 0 ? customCost : null };
    update((d) => {
      const o = d.orders.find((x) => x.id === order.id);
      if (o) o.parts.push(item);
    });
    onChanged({ ...live, parts: [...live.parts, item] });
    setCustomName('');
    setCustomPrice(0);
    setCustomCost(0);
  }

  async function removePart(productId: string) {
    const part = order.parts.find((x) => x.productId === productId);
    if (!part) return;
    if (!(await confirmPopup(`Remover ${part.qty}x ${part.name} desta OS? Sai do valor da OS${db.products.some((x) => x.id === productId) ? ' e a peça volta para o estoque' : ''}.`, 'Remover peça'))) return;
    update((d) => {
      const o = d.orders.find((x) => x.id === order.id);
      const prod = d.products.find((x) => x.id === productId);
      if (!o) return;
      o.parts = o.parts.filter((x) => x.productId !== productId);
      if (prod) prod.stock += part.qty;
    });
    onChanged({ ...live, parts: live.parts.filter((x) => x.productId !== productId) });
  }

  // Excluir OS: só o Dono vê o botão e o servidor bloqueia os outros.
  // Venda/conta a receber ligada ou nota fiscal (rascunho ou emitida)
  // bloqueiam com aviso simples. A exclusão sincroniza para os outros
  // aparelhos sem ressuscitar; o número liberado é reaproveitado na
  // próxima OS manual (fila de números livres no servidor).
  const [deleting, setDeleting] = useState(false);
  async function deleteOrder() {
    if (deleting || !canDeleteOrderRole(user.role)) return;
    const blocker = orderDeleteBlocker(db, order);
    if (blocker) { await alertPopup(blocker); return; }
    setDeleting(true);
    try {
      const state = await nfseOrderState(order.id);
      if (state.invoices.length > 0) {
        await alertPopup(`A OS #${order.number} tem nota fiscal ligada (rascunho ou emitida) e não pode ser excluída.`);
        return;
      }
    } catch {
      await alertPopup('Não deu para conferir a nota fiscal desta OS agora: o servidor de notas não respondeu. Tente de novo em instantes.');
      return;
    } finally {
      setDeleting(false);
    }
    if (!(await confirmPopup(orderDeleteConfirmText(order, customer?.name || ''), 'Excluir OS'))) return;
    update((d) => { deleteOrderFromDb(d, order.id); });
    onDeleted();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>OS #{order.number} — {customer?.name} • {order.deviceBrand} {order.deviceModel}</h2>
        <p className="muted small">Aberta em {fmtDateTime(order.createdAt)} • Telefone: {customer?.phone || '—'} • IMEI: {order.imei || '—'} • Prioridade: {order.priority} • Chip: <strong>{chipLabel(hasChip)}</strong></p>
        <div className="grid-3">
          <div className="field">
            <label>Status</label>
            <select value={status} onChange={(e) => setStatus(e.target.value as OrderStatus)}>
              {ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Técnico responsável</label>
            <select value={technicianId} onChange={(e) => setTechnicianId(e.target.value)}>
              <option value="">Não atribuído</option>
              {db.users.filter((u) => u.role === 'tecnico' || u.role === 'admin').map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Retorno em garantia da OS</label>
            <select value={warrantyOf} onChange={(e) => setWarrantyOf(e.target.value)}>
              <option value="">Não é retorno em garantia</option>
              {db.orders.filter((o) => o.id !== order.id && o.customerId === order.customerId)
                .sort((a, b) => b.number - a.number).slice(0, 50)
                .map((o) => <option key={o.id} value={o.id}>OS #{o.number} — {o.deviceBrand} {o.deviceModel}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Previsão</label>
            <input type="datetime-local" value={toDatetimeLocalValue(order.expectedDate)} onChange={(e) => { const v = normalizeExpectedDate(e.target.value); update((d) => { const o = d.orders.find((x) => x.id === order.id); if (o) o.expectedDate = v; }); onChanged({ ...live, expectedDate: v }); }} />
            <div className="small" style={{ marginTop: 4 }}>
              <button type="button" className="link-btn" onClick={() => setExpectedQuick(40)}>+40 min</button>{' '}
              <button type="button" className="link-btn" onClick={() => setExpectedQuick(60)}>+1h</button>{' '}
              <button type="button" className="link-btn" onClick={() => setExpectedQuick(120)}>+2h</button>
              <span className="muted"> · hora 00:00 = o dia inteiro</span>
            </div>
          </div>
          <div className="field">
            <label>Celular deixado com chip?</label>
            <select value={hasChip === null ? '' : hasChip ? 'com' : 'sem'} onChange={(e) => setHasChip(e.target.value === '' ? null : e.target.value === 'com')}>
              <option value="">Não informado</option>
              <option value="com">Com chip</option>
              <option value="sem">Sem chip</option>
            </select>
          </div>
        </div>
        <div className="field"><label>Defeito relatado</label><textarea rows={2} value={order.defect} readOnly /></div>
        <OrderPhotos
          photos={order.photos || []}
          onChange={(photos) => {
            update((d) => { const o = d.orders.find((x) => x.id === order.id); if (o) o.photos = photos; });
            onChanged({ ...live, photos });
          }}
        />
        <div className="field"><label>Senha do aparelho</label>
          {canSeeDevicePassword(user.role) ? (
            <input value={devicePassword} onChange={(e) => setDevicePassword(e.target.value)} placeholder="Senha para desbloquear o aparelho" />
          ) : (
            <input value={order.devicePassword ? '••••••••' : ''} readOnly placeholder="Oculta para o perfil caixa" />
          )}
        </div>
        <div className="grid-2">
          <div className="field"><label>Diagnóstico do técnico</label><textarea rows={2} value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} readOnly={!canEditDiagnosis(user.role)} placeholder={canEditDiagnosis(user.role) ? '' : 'Só o técnico ou o dono edita o diagnóstico.'} /></div>
          <div className="field"><label>Serviço executado</label><textarea rows={2} value={serviceDone} onChange={(e) => setServiceDone(e.target.value)} /></div>
        </div>
        <h3>Peças e serviços da OS</h3>
        <table className="data">
          <thead><tr><th>Peça</th><th className="num">Qtd.</th><th className="num">Preço</th>{user.role === 'admin' && <th className="num">Custo</th>}<th className="num">Subtotal</th><th></th></tr></thead>
          <tbody>
            {live.parts.map((p) => (
              <tr key={p.productId}><td data-label="Peça">{p.name}</td><td data-label="Qtd." className="num">{p.qty}</td><td data-label="Preço" className="num">{brl(p.price)}</td>{user.role === 'admin' && (
                <td data-label="Custo" className="num">
                  <input type="number" min={0} step="0.01" value={p.cost ?? ''} placeholder="—" style={{ width: 92 }}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      const cost = v > 0 ? v : null;
                      update((d) => { const o = d.orders.find((x) => x.id === order.id); const part = o?.parts.find((x) => x.productId === p.productId); if (part) part.cost = cost; });
                      onChanged({ ...live, parts: live.parts.map((x) => x.productId === p.productId ? { ...x, cost } : x) });
                    }} />
                </td>
              )}<td data-label="Subtotal" className="num">{brl(p.price * p.qty)}</td><td><button className="link-btn" onClick={() => void removePart(p.productId)}>Remover</button></td></tr>
            ))}
            {live.parts.length === 0 && <tr><td colSpan={user.role === 'admin' ? 6 : 5}><div className="empty">Nenhuma peça lançada.</div></td></tr>}
          </tbody>
        </table>
        <div className="toolbar" style={{ marginTop: 10 }}>
          <select value={partId} onChange={(e) => setPartId(e.target.value)}>
            <option value="">Escolher peça do estoque…</option>
            {(user.role === 'tecnico' ? db.products.filter((p) => p.category === 'peca') : db.products).map((p) => <option key={p.id} value={p.id}>{p.name} — {brl(p.price)} (estoque: {p.stock})</option>)}
          </select>
          <input type="number" min={1} value={partQty} onChange={(e) => setPartQty(Number(e.target.value))} style={{ width: 90 }} />
          <button className="btn secondary" onClick={addPart}>Adicionar peça</button>
        </div>
        <div className="toolbar" style={{ marginTop: 10 }}>
          <input value={customName} onChange={(e) => setCustomName(e.target.value)} placeholder="Serviço/peça fora do estoque (ex.: Formatação, Troca de bateria)" style={{ flex: 1 }} />
          <input type="number" min={0} step="0.01" placeholder="Valor (R$)" value={customPrice || ''} onChange={(e) => setCustomPrice(Number(e.target.value))} style={{ width: 130 }} />
          {user.role === 'admin' && (
            <input type="number" min={0} step="0.01" placeholder="Custo (opcional)" value={customCost || ''} onChange={(e) => setCustomCost(Number(e.target.value))} style={{ width: 150 }} />
          )}
          <button className="btn secondary" onClick={addCustomService}>Adicionar serviço</button>
        </div>
        <p className="muted small">O valor da peça/serviço já inclui a mão de obra — não há valor separado.</p>
        {order.laborCost > 0 && (
          <p className="muted small">Serviço já incluído nesta OS: {brl(order.laborCost)} (valor lançado antes, mantido no total).</p>
        )}
        <div className="grid-2">
          <div className="field"><label>Desconto (R$)</label><input type="number" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(Number(e.target.value))} /></div>
          <div className="field"><label>Total</label><input value={brl(orderTotal(live))} readOnly /></div>
        </div>
        <div className="field"><label>Observações internas (não aparecem para o cliente)</label><textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <p className="small">Pagamento: <strong>{order.paid ? `Pago (${order.paymentMethod})` : 'A receber — cobre no PDV em “Cobrar OS”'}</strong></p>
        {isDeliveredUnpaid(order) && <p className="error">OS entregue sem pagamento — ela não aparece mais em “Cobrar OS”. Registre o recebimento (venda avulsa no PDV) ou cobre o cliente.</p>}
        {customer?.phone && (
          <p className="small"><a href={whatsappLink(customer.phone, buildNotificationMessage(db.settings, live, customer.name, live.status))} target="_blank" rel="noreferrer">Abrir WhatsApp do cliente com a mensagem do status atual</a></p>
        )}
        <NfsePanel db={db} order={live} user={user} />
        <div className="actions">
          {canDeleteOrderRole(user.role) && (
            <button className="btn danger" onClick={() => void deleteOrder()} disabled={deleting}>
              {deleting ? 'Conferindo…' : 'Excluir OS'}
            </button>
          )}
          <button className="btn ghost" onClick={onClose}>Fechar sem salvar</button>
          <button className="btn secondary" onClick={onPrint}>Imprimir OS</button>
          <button className="btn secondary" onClick={onPrintLabel}>Etiqueta QR</button>
          <button className="btn" onClick={save}>Salvar e fechar</button>
        </div>
        <p className="muted small">Quem pode editar: técnico e admin. {user.role === 'caixa' ? 'Você está no perfil caixa: a edição de diagnóstico é feita pelo técnico.' : ''}</p>
      </div>
    </div>
  );
}
