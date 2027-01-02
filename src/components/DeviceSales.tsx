import { useEffect, useMemo, useState } from 'react';
import type { DB, DeviceSale, Sale, User } from '../types';
import {
  brl, findDeviceSaleByImei as findSaleIdByImei, fmtDate, fmtDateTimeFull,
  formatCpfCnpj, imeiDigits, isValidCpfCnpj, uid,
  warrantyEndDate, warrantyText,
} from '../store';
import { assistanceCustomers, hasExactCustomer, normalizeName, searchCustomers } from '../customerSearch';
import { LIST_PAGE_SIZE, nextShown, pageOf } from '../pagination';
import { reserveSaleNumber, reserveDeviceSaleNumber, DataEpochChangedError } from '../cloud';
import { confirmPopup } from '../popupQueue';
import { PrintDoc, PrintPreview } from './PrintDoc';
import { BrandInput } from './BrandInput';
import { OS_PRINT_FORMAT } from '../printFormat';

// Venda de aparelhos (desenho aprovado pelo Dhiego em 29/12/2026,
// publicação aprovada em 30/12/2026): aba Aparelhos para dono e
// atendente, cliente por busca digitando, IMEI de 15 dígitos,
// novo/seminovo, valor, forma de pagamento e garantia editável
// (padrão 3 meses). Salvar cria a venda do aparelho E a venda no
// caixa numa atualização só do DB, e abre o documento A4 em 2 vias
// (cliente/loja) com o termo de garantia completo e as assinaturas.
// O técnico não vê a aba (mesmo padrão de PDV/Clientes/Assinaturas);
// se a tela abrir para ele, é só leitura e reimpressão.

export const DEVICE_CONDITION_LABELS: Record<DeviceSale['condition'], string> = {
  novo: 'Novo',
  seminovo: 'Seminovo',
};

/** IMEI guardado só com dígitos: aceita colado formatado
 * ("35 123456 789012 3", com pontos/traços) e normaliza. */
export function normalizeImei(value: string): string {
  return imeiDigits(value);
}

/** Já existe venda de aparelho com esse IMEI? É a trava contra vender
 * o mesmo aparelho duas vezes (ou digitar o IMEI de um já vendido). */
export function findDeviceSaleByImei(
  deviceSales: DeviceSale[],
  imei: string,
): DeviceSale | undefined {
  const hit = findSaleIdByImei(deviceSales, imei);
  return hit ? deviceSales.find((s) => s.id === hit.id) : undefined;
}

export function duplicateImeiMessage(existing: DeviceSale): string {
  return `Este IMEI já foi vendido na venda de aparelho #${existing.number} para ${existing.customerName} em ${fmtDate(existing.createdAt)}. Confira o IMEI digitado — o mesmo aparelho não pode ser vendido de novo.`;
}

export interface DeviceSaleFormValues {
  customerId: string;
  newName: string;
  newPhone: string;
  cpf: string;
  brand: string;
  model: string;
  imei: string;
  price: number;
  paymentMethod: string;
  received: number;
  warrantyMonths: number;
}

/** Validação antes de qualquer escrita (cliente novo não nasce órfão
 * se o aparelho/valor falhar). Retorna o erro ou null. */
export function validateDeviceSaleForm(f: DeviceSaleFormValues): string | null {
  if (f.customerId === '__new__') {
    if (!f.newName.trim() || !f.newPhone.trim()) {
      return 'Informe nome e telefone do cliente.';
    }
  } else if (!f.customerId) {
    return 'Selecione ou cadastre um cliente.';
  }
  if (!isValidCpfCnpj(f.cpf || '')) {
    return 'CPF/CNPJ inválido. Confira os números ou deixe em branco.';
  }
  if (!f.model.trim()) {
    return 'Informe o modelo do aparelho.';
  }
  const imei = normalizeImei(f.imei);
  if (imei.length !== 15) {
    return `IMEI precisa ter 15 dígitos (você digitou ${imei.length}). Confira no aparelho em *#06#.`;
  }
  if (!(f.price > 0)) {
    return 'Informe o valor da venda (maior que zero).';
  }
  if (!f.paymentMethod.trim()) {
    return 'Escolha a forma de pagamento.';
  }
  if (f.paymentMethod === 'Dinheiro' && f.received < f.price) {
    return 'Valor recebido menor que o valor da venda.';
  }
  if (!Number.isInteger(f.warrantyMonths) || f.warrantyMonths < 0 || f.warrantyMonths > 60) {
    return 'Garantia precisa ser um número inteiro de meses, de 0 a 60.';
  }
  return null;
}

/** Nome do item que entra no caixa (a venda do PDV): o IMEI no nome é
 * o que amarra o dinheiro ao aparelho na conferência do caixa. */
export function deviceSaleItemName(s: {
  deviceBrand: string;
  deviceModel: string;
  imei: string;
}): string {
  return `Aparelho ${s.deviceBrand} ${s.deviceModel} IMEI ${normalizeImei(s.imei)}`
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Monta os dois registros da venda: a venda do aparelho (documento,
 * garantia, reimpressão) e a venda do caixa (dinheiro do dia), já
 * amarradas pelo saleId. Quem chama grava os dois numa atualização
 * só do DB e incrementa os dois contadores.
 */
export function buildDeviceSaleRecords(input: {
  deviceSaleId: string;
  deviceSaleNumber: number;
  saleId: string;
  saleNumber: number;
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerCpf?: string;
  deviceBrand: string;
  deviceModel: string;
  imei: string;
  condition: DeviceSale['condition'];
  price: number;
  paymentMethod: string;
  received: number;
  warrantyMonths: number;
  cashier: string;
  createdAt: string;
}): { deviceSale: DeviceSale; sale: Sale } {
  const imei = normalizeImei(input.imei);
  const deviceSale: DeviceSale = {
    id: input.deviceSaleId,
    number: input.deviceSaleNumber,
    customerId: input.customerId,
    customerName: input.customerName.trim(),
    customerPhone: input.customerPhone.trim(),
    customerCpf: input.customerCpf ? formatCpfCnpj(input.customerCpf) : undefined,
    deviceBrand: input.deviceBrand.trim(),
    deviceModel: input.deviceModel.trim(),
    imei,
    condition: input.condition,
    price: input.price,
    paymentMethod: input.paymentMethod,
    warrantyMonths: input.warrantyMonths,
    cashier: input.cashier,
    createdAt: input.createdAt,
    saleId: input.saleId,
  };
  const sale: Sale = {
    id: input.saleId,
    number: input.saleNumber,
    items: [{
      productId: null,
      name: deviceSaleItemName(deviceSale),
      price: input.price,
      qty: 1,
    }],
    subtotal: input.price,
    discount: 0,
    total: input.price,
    paymentMethod: input.paymentMethod,
    change: input.paymentMethod === 'Dinheiro'
      ? Math.max(0, input.received - input.price)
      : 0,
    orderId: null,
    orderIds: [],
    customerId: input.customerId,
    cashier: input.cashier,
    createdAt: input.createdAt,
  };
  return { deviceSale, sale };
}

/**
 * Busca nas vendas de aparelhos já feitas (para reimprimir o
 * documento): nome do cliente sem acento, telefone, IMEI (inteiro ou
 * pedaço), marca/modelo, novo/seminovo ou número da venda. Sem texto
 * volta lista vazia — a tela nunca despeja tudo sem pesquisar/clicar.
 */
export function searchDeviceSales(deviceSales: DeviceSale[], query: string): DeviceSale[] {
  const q = normalizeName(query);
  const qDigits = normalizeImei(query);
  if (!q && !qDigits) return [];
  const tokens = q.split(' ').filter(Boolean);
  return deviceSales
    .filter((s) => {
      if (qDigits && String(s.number) === qDigits) return true;
      if (qDigits.length >= 3 && (
        normalizeImei(s.imei).includes(qDigits) ||
        normalizeImei(s.customerPhone).includes(qDigits)
      )) return true;
      if (!tokens.length) return false;
      const haystack = normalizeName(
        `${s.customerName} ${s.deviceBrand} ${s.deviceModel} ${DEVICE_CONDITION_LABELS[s.condition]} ${s.reviewNote ? 'conferir ' + s.reviewNote : ''} ${s.legacyId ? 'shoficina' : ''}`,
      );
      return tokens.every((t) => haystack.includes(t));
    })
    .sort((a, b) => b.number - a.number || b.createdAt.localeCompare(a.createdAt));
}

export default function DeviceSales({
  db,
  update,
  user,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
}) {
  const canSell = user.role === 'admin' || user.role === 'caixa';
  const deviceSales = db.deviceSales ?? [];

  // Lista limpa por padrão: venda antiga só aparece pesquisando ou
  // clicando em "Ver vendas" (nunca despeja a lista inteira).
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [shown, setShown] = useState(LIST_PAGE_SIZE);
  const searching = search.trim().length > 0;
  const filtered = useMemo(
    () => (searching
      ? searchDeviceSales(deviceSales, search)
      : [...deviceSales].sort((a, b) => b.number - a.number || b.createdAt.localeCompare(a.createdAt))),
    [deviceSales, search, searching],
  );
  const visible = pageOf(filtered, shown);
  useEffect(() => { setShown(LIST_PAGE_SIZE); }, [search, showAll]);

  const [showForm, setShowForm] = useState(false);
  const [printSale, setPrintSale] = useState<DeviceSale | null>(null);
  // Impressão a partir da venda atual do banco (mudança de outro
  // aparelho entra); se sumiu, cai para a cópia conhecida.
  const printLive = printSale
    ? deviceSales.find((s) => s.id === printSale.id) || printSale
    : null;

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 4 }}>
        <div>
          <h1 style={{ margin: 0 }}>Venda de aparelho</h1>
          <p className="subtitle" style={{ margin: '2px 0 0' }}>
            Venda de aparelho novo ou seminovo, com documento e garantia.
          </p>
        </div>
        <span className="spacer" />
        {canSell && (
          <button className="btn" onClick={() => setShowForm(true)}>+ Nova venda de aparelho</button>
        )}
      </div>

      <div className="panel">
        <h2>Vendas de aparelhos</h2>
        <div className="toolbar">
          <input
            type="search"
            placeholder="Buscar por cliente, telefone, IMEI, modelo ou nº…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Buscar venda de aparelho"
            style={{ flex: 1 }}
          />
          {searching && (
            <button type="button" className="btn ghost" onClick={() => setSearch('')}>Limpar</button>
          )}
        </div>

        {!searching && !showAll ? (
          <div className="pos-clean">
            <p className="muted">
              Digite o nome do cliente, o telefone ou o IMEI para achar uma venda
              e reimprimir o documento.
            </p>
            <button className="btn secondary" onClick={() => setShowAll(true)}>
              Ver vendas de aparelhos
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty">
            {deviceSales.length === 0
              ? 'Nenhuma venda de aparelho ainda. Toque em + Nova venda de aparelho para registrar a primeira.'
              : `Nenhuma venda de aparelho encontrada para “${search.trim()}”. Confira o nome, o telefone ou o IMEI.`}
          </div>
        ) : (
          <>
            <div className="toolbar">
              <span className="muted small">
                {searching
                  ? `${filtered.length} venda(s) encontrada(s)`
                  : `Mostrando ${visible.length} de ${filtered.length} venda(s)`}
              </span>
              <span className="spacer" />
              {!searching && showAll && (
                <button className="btn ghost" onClick={() => setShowAll(false)}>Esconder vendas</button>
              )}
            </div>
            <div className="table-wrap">
              <table className="data">
                <thead>
                  <tr>
                    <th>Venda</th><th>Cliente</th><th>Aparelho</th><th>IMEI</th>
                    <th className="num">Valor</th><th>Pagamento</th><th>Garantia</th>
                    <th>Data</th><th></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((s) => {
                    const until = warrantyEndDate(s.createdAt, s.warrantyMonths);
                    return (
                      <tr key={s.id}>
                        <td data-label="Venda"><strong>#{s.number}</strong></td>
                        <td data-label="Cliente">
                          <strong>{s.customerName}</strong>
                          {s.customerPhone && <><br /><span className="muted small">{s.customerPhone}</span></>}
                        </td>
                        <td data-label="Aparelho">
                          {`${s.deviceBrand} ${s.deviceModel}`.trim()}{' '}
                          <span className={`pill ${s.condition === 'novo' ? 'green' : 'amber'}`}>
                            {DEVICE_CONDITION_LABELS[s.condition]}
                          </span>
                          {s.reviewNote && (
                            <><br /><span className="pill red" title={s.reviewNote}>Conferir IMEI</span></>
                          )}
                        </td>
                        <td data-label="IMEI">{s.imei || <span className="muted small">sem IMEI</span>}</td>
                        <td data-label="Valor" className="num">{brl(s.price)}</td>
                        <td data-label="Pagamento">{s.paymentMethod}</td>
                        <td data-label="Garantia">
                          {s.warrantyMonths > 0
                            ? <>{warrantyText(s.warrantyMonths)}{until && <><br /><span className="muted small">até {fmtDate(until)}</span></>}</>
                            : 'Sem garantia'}
                        </td>
                        <td data-label="Data">{fmtDate(s.createdAt)}</td>
                        <td data-label="">
                          <div className="device-actions">
                            <button className="btn secondary" onClick={() => setPrintSale(s)}>
                              Reimprimir documento
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {visible.length < filtered.length && (
              <div className="toolbar" style={{ marginTop: 12 }}>
                <span className="muted small">Mostrando {visible.length} de {filtered.length} venda(s)</span>
                <button className="btn secondary" onClick={() => setShown((v) => nextShown(v, filtered.length))}>
                  Mostrar mais
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {showForm && canSell && (
        <DeviceSaleForm
          db={db}
          update={update}
          user={user}
          onClose={() => setShowForm(false)}
          onSaved={(saved) => {
            setShowForm(false);
            // A venda recém-feita fica achada na lista atrás do modal
            // de imprimir, pelo IMEI.
            setSearch(saved.imei);
            setShowAll(false);
            setPrintSale(saved);
          }}
        />
      )}

      {printLive && (
        <>
          <PrintDoc
            format={OS_PRINT_FORMAT}
            settings={db.settings}
            deviceSale={printLive}
            printedBy={user.name}
          />
          <PrintPreview
            title={`Imprimir venda de aparelho #${printLive.number}`}
            format={OS_PRINT_FORMAT}
            onFormat={() => {}}
            allowedFormats={[OS_PRINT_FORMAT]}
            hint="O documento sai em folha A4 em 2 vias (cliente e loja), com a garantia e as assinaturas, na impressora designada pelo dono."
            settings={db.settings}
            kind="os"
            onClose={() => setPrintSale(null)}
          >
            <p>
              <strong>Venda #{printLive.number}</strong> — {printLive.customerName}
              <br />
              {`${printLive.deviceBrand} ${printLive.deviceModel}`.trim()} (
              {DEVICE_CONDITION_LABELS[printLive.condition].toLowerCase()}) — IMEI {printLive.imei}
              <br />
              <strong>{brl(printLive.price)}</strong> ({printLive.paymentMethod}) —{' '}
              {printLive.warrantyMonths > 0
                ? `garantia de ${warrantyText(printLive.warrantyMonths)}`
                : 'sem garantia da loja'}
              {' • '}{fmtDateTimeFull(printLive.createdAt)}
            </p>
            <p className="muted small">
              A prévia acima é um resumo. O documento impresso sai em folha A4, em 2 vias,
              com logo, endereço, WhatsApp, termo de garantia completo e assinaturas.
            </p>
          </PrintPreview>
        </>
      )}
    </div>
  );
}

function DeviceSaleForm({
  db,
  update,
  user,
  onClose,
  onSaved,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
  onClose: () => void;
  onSaved: (saved: DeviceSale) => void;
}) {
  // Cliente por busca digitando, igual à Nova OS: só parecido aparece,
  // sem despejar a base e sem assinante UniTV misturado; sem nome
  // igual, botão de adicionar novo cliente.
  const assistance = useMemo(() => assistanceCustomers(db), [db]);
  // Marcas já usadas (vendas de aparelho + OS) para as sugestões.
  const usedBrands = useMemo(
    () => [...(db.deviceSales ?? []), ...db.orders].map((x) => x.deviceBrand),
    [db],
  );
  const [customerId, setCustomerId] = useState('');
  const [customerQuery, setCustomerQuery] = useState('');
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
  const [cpf, setCpf] = useState('');

  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [imei, setImei] = useState('');
  const [condition, setCondition] = useState<DeviceSale['condition']>('seminovo');
  const [price, setPrice] = useState(0);
  const [payment, setPayment] = useState('Pix');
  const [received, setReceived] = useState(0);
  const [warrantyMonths, setWarrantyMonths] = useState(3);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const imeiDigits = normalizeImei(imei);
  const duplicate = imeiDigits.length === 15
    ? findDeviceSaleByImei(db.deviceSales ?? [], imeiDigits)
    : undefined;

  // Esc fecha o modal (sem salvar nada).
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pickCustomer(id: string) {
    const c = assistance.find((x) => x.id === id);
    setCustomerId(id);
    setCustomerQuery(c?.name || '');
    setCpf(c?.cpf || '');
  }

  function clearCustomer() {
    setCustomerId('');
    setCustomerQuery('');
    setNewName('');
    setNewPhone('');
    setCpf('');
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const err = validateDeviceSaleForm({
      customerId, newName, newPhone, cpf, brand, model, imei,
      price, paymentMethod: payment, received, warrantyMonths,
    });
    if (err) { setError(err); return; }
    const already = findDeviceSaleByImei(db.deviceSales ?? [], imeiDigits);
    if (already) { setError(duplicateImeiMessage(already)); return; }

    const customerName = customerId === '__new__' ? newName.trim() : selectedCustomer?.name || '';
    const deviceLabel = `${brand} ${model}`.trim();
    const ok = await confirmPopup(
      `Vender ${deviceLabel} (${DEVICE_CONDITION_LABELS[condition].toLowerCase()}), IMEI ${imeiDigits}, para ${customerName} por ${brl(price)} no ${payment}, com garantia de ${warrantyMonths > 0 ? warrantyText(warrantyMonths) : 'nenhuma (sem garantia da loja)'}? Salvar gera a venda no caixa e abre o documento para imprimir e assinar.`,
      'Confirmar venda de aparelho',
    );
    if (!ok) return;

    setSaving(true);
    setError('');
    // Reserva o número da venda do caixa na nuvem (transação atômica),
    // igual ao PDV e às Assinaturas: dois aparelhos nunca geram duas
    // vendas do caixa com o mesmo número. Sem nuvem, contador local.
    let reserved: number | null;
    let reservedDevice: number | null;
    try {
      reserved = await reserveSaleNumber(db.nextSaleNumber, db.dataEpoch ?? 0);
      reservedDevice = await reserveDeviceSaleNumber(db.nextDeviceSaleNumber || 1, db.dataEpoch ?? 0);
    } catch (e2) {
      setSaving(false);
      setError(e2 instanceof DataEpochChangedError
        ? e2.message
        : 'Não foi possível reservar o número da venda. Tente de novo.');
      return;
    }

    const createdAt = new Date().toISOString();
    let saved: DeviceSale | null = null;
    let blockedBy: DeviceSale | null = null;
    // Uma atualização só: cliente novo (se houver), venda do aparelho,
    // venda no caixa e os dois contadores — a sincronização em tempo
    // real leva tudo junto para os outros aparelhos.
    update((d) => {
      if (!Array.isArray(d.deviceSales)) d.deviceSales = [];
      // Outra venda com o mesmo IMEI pode ter chegado de outro
      // aparelho enquanto o formulário estava aberto: barra aqui,
      // antes de criar qualquer registro.
      const dup = findDeviceSaleByImei(d.deviceSales, imeiDigits);
      if (dup) { blockedBy = dup; return; }

      let cid = customerId;
      let cName = customerName;
      let cPhone = selectedCustomer?.phone || '';
      if (customerId === '__new__') {
        cid = uid();
        cName = newName.trim();
        cPhone = newPhone.trim();
        d.customers.push({
          id: cid,
          name: cName,
          phone: cPhone,
          cpf: formatCpfCnpj(cpf),
          createdAt,
        });
      } else if (cpf.trim()) {
        // CPF digitado agora entra no cadastro e no documento.
        const c = d.customers.find((x) => x.id === cid);
        if (c && formatCpfCnpj(cpf) !== (c.cpf || '')) c.cpf = formatCpfCnpj(cpf);
      }

      const deviceSaleNumber = Math.max(reservedDevice ?? 0, d.nextDeviceSaleNumber || 1);
      const saleNumber = Math.max(reserved ?? 0, d.nextSaleNumber || 1);
      const records = buildDeviceSaleRecords({
        deviceSaleId: uid(),
        deviceSaleNumber,
        saleId: uid(),
        saleNumber,
        customerId: cid,
        customerName: cName,
        customerPhone: cPhone,
        customerCpf: cpf.trim() ? cpf : selectedCustomer?.cpf,
        deviceBrand: brand,
        deviceModel: model,
        imei: imeiDigits,
        condition,
        price,
        paymentMethod: payment,
        received,
        warrantyMonths,
        cashier: user.name,
        createdAt,
      });
      d.deviceSales.push(records.deviceSale);
      d.sales.push(records.sale);
      d.nextDeviceSaleNumber = deviceSaleNumber + 1;
      d.nextSaleNumber = Math.max(d.nextSaleNumber + 1, saleNumber + 1);
      saved = records.deviceSale;
    });

    setSaving(false);
    if (blockedBy) { setError(duplicateImeiMessage(blockedBy)); return; }
    if (saved) onSaved(saved);
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <h2>Nova venda de aparelho</h2>
        <form onSubmit={submit}>
          <div className="grid-2">
            <div className="field">
              <label>Cliente</label>
              {selectedCustomer ? (
                <div className="customer-selected">
                  <span>
                    <strong>{selectedCustomer.name}</strong>
                    {selectedCustomer.phone ? ` — ${selectedCustomer.phone}` : ''}
                  </span>
                  <button type="button" className="link-btn" onClick={clearCustomer}>Trocar</button>
                </div>
              ) : customerId === '__new__' ? (
                <div className="customer-selected">
                  <span>Novo cliente: <strong>{newName || customerQuery}</strong></span>
                  <button type="button" className="link-btn" onClick={clearCustomer}>Trocar</button>
                </div>
              ) : (
                <>
                  <input
                    value={customerQuery}
                    onChange={(e) => { setCustomerQuery(e.target.value); setCustomerId(''); }}
                    placeholder="Digite o nome do cliente…"
                    autoComplete="off"
                    autoFocus
                  />
                  {customerOptions.length > 0 && (
                    <div className="customer-options">
                      {customerOptions.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="customer-option"
                          onClick={() => pickCustomer(c.id)}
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
              <label>CPF/CNPJ do cliente (opcional)</label>
              <input
                value={cpf}
                onChange={(e) => setCpf(e.target.value)}
                placeholder="Sai impresso no documento em folha A4"
                inputMode="numeric"
              />
            </div>
          </div>

          {customerId === '__new__' && (
            <div className="grid-2">
              <div className="field">
                <label>Nome do cliente</label>
                <input value={newName} onChange={(e) => setNewName(e.target.value)} autoFocus />
              </div>
              <div className="field">
                <label>Telefone / WhatsApp</label>
                <input
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="(62) 99999-9999"
                  inputMode="tel"
                />
              </div>
            </div>
          )}

          <div className="grid-4">
            <div className="field">
              <label>Marca</label>
              <BrandInput value={brand} onChange={setBrand} usedBrands={usedBrands} />
            </div>
            <div className="field">
              <label>Modelo</label>
              <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Galaxy A14, iPhone 11…" />
            </div>
            <div className="field">
              <label>Condição</label>
              <select
                value={condition}
                onChange={(e) => setCondition(e.target.value as DeviceSale['condition'])}
              >
                <option value="novo">Novo</option>
                <option value="seminovo">Seminovo</option>
              </select>
            </div>
            <div className="field">
              <label>IMEI (15 dígitos)</label>
              <input
                value={imei}
                onChange={(e) => setImei(e.target.value)}
                placeholder="Digite *#06# no aparelho"
                inputMode="numeric"
                autoComplete="off"
              />
              {imeiDigits.length > 0 && imeiDigits.length !== 15 && (
                <p className="muted small" style={{ margin: '4px 0 0' }}>
                  {imeiDigits.length} de 15 dígitos.
                </p>
              )}
            </div>
          </div>

          {duplicate && (
            <div className="notice" role="alert">
              <strong>IMEI já vendido.</strong> {duplicateImeiMessage(duplicate)}
            </div>
          )}

          <div className="grid-4">
            <div className="field">
              <label>Valor da venda (R$)</label>
              <input
                type="number" min={0} step="0.01" inputMode="decimal"
                value={price || ''}
                onChange={(e) => setPrice(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label>Forma de pagamento</label>
              <select value={payment} onChange={(e) => setPayment(e.target.value)}>
                <option>Pix</option>
                <option>Dinheiro</option>
                <option>Cartão de crédito</option>
                <option>Cartão de débito</option>
              </select>
            </div>
            {payment === 'Dinheiro' ? (
              <div className="field">
                <label>Valor recebido (R$)</label>
                <input
                  type="number" min={0} step="0.01" inputMode="decimal"
                  value={received || ''}
                  onChange={(e) => setReceived(Number(e.target.value))}
                />
                {received > 0 && price > 0 && (
                  <p className="small" style={{ margin: '4px 0 0' }}>
                    Troco: <strong>{brl(Math.max(0, received - price))}</strong>
                  </p>
                )}
              </div>
            ) : (
              <div className="field">
                <label>Total</label>
                <input value={price > 0 ? brl(price) : ''} readOnly placeholder="R$ 0,00" />
              </div>
            )}
            <div className="field">
              <label>Garantia (meses)</label>
              <input
                type="number" min={0} max={60} step={1} inputMode="numeric"
                value={warrantyMonths}
                onChange={(e) => setWarrantyMonths(Number(e.target.value))}
              />
              <p className="muted small" style={{ margin: '4px 0 0' }}>
                Padrão 3 meses. O termo completo sai no documento A4.
              </p>
            </div>
          </div>

          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button type="button" className="btn ghost" onClick={onClose} disabled={saving}>
              Cancelar
            </button>
            <button type="submit" className="btn success" disabled={saving || !!duplicate}>
              {saving ? 'Salvando…' : 'Salvar venda de aparelho'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
