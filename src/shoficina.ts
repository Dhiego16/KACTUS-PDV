// Importação do SHOficina (29/12/2026): clientes, produtos e OS de
// 2025 em diante, a partir do pacote JSON gerado do backup Dados.MDB.
// Lógica pura e idempotente: a chave é o id legado (legacyId), então
// reimportar o mesmo pacote atualiza sem duplicar. OS importada é
// histórico — nunca gera venda nem mexe no caixa. Senha, financeiro e
// log do programa antigo não entram no pacote.
// Testável em Node (tests/shoficina.mjs).
import type { Customer, DB, OrderPart, OrderStatus, Product, ServiceOrder } from './types';
import { formatCpfCnpj, todayISO } from './store';

export interface ShofCliente {
  legacyId: string;
  name: string;
  phone: string;
  cpf: string;
  createdAt: string;
}

export interface ShofProduto {
  legacyId: string;
  name: string;
  group: string;
  cost: number;
  price: number;
  stock: number;
  minStock: number;
  barcode: string;
}

export interface ShofOrdem {
  legacyId: string;
  legacyCustomerId: string;
  entrada: string;
  saida: string;
  pronto: string;
  previsto: string;
  situacao: string;
  aparelho: string;
  marca: string;
  modelo: string;
  serie: string;
  defeito: string;
  laudo: string;
  obsServico: string;
  parts: { legacyProductId: string; name: string; price: number; qty: number }[];
  totalPecas: number;
  totalMao: number;
  totalOutros: number;
  somaParts: number;
}

export interface ShofPacote {
  formato: string;
  geradoEm: string;
  origem: string;
  clientes: ShofCliente[];
  produtos: ShofProduto[];
  ordens: ShofOrdem[];
}

/** Valida o arquivo escolhido pelo Dono. Devolve null se não for o pacote. */
export function parseShofPacote(parsed: unknown): ShofPacote | null {
  const p = parsed as Partial<ShofPacote> | null;
  if (!p || p.formato !== 'kactus-pdv-shoficina-v1') return null;
  if (!Array.isArray(p.clientes) || !Array.isArray(p.produtos) || !Array.isArray(p.ordens)) return null;
  return p as ShofPacote;
}

/** Telefone canônico para casar cadastro: só dígitos, sem 55, e sem o
 * nono dígito (conta antiga registrada sem o 9 casa com a nova com 9). */
export function phoneCanon(phone: string): string {
  let d = (phone || '').replace(/\D/g, '');
  if (d.startsWith('55') && d.length > 11) d = d.slice(2);
  if (d.length === 11 && d[2] === '9') d = d.slice(0, 2) + d.slice(3);
  return d.length >= 10 ? d : '';
}

function cpfCanon(cpf: string): string {
  const d = (cpf || '').replace(/\D/g, '');
  return d.length === 11 || d.length === 14 ? d : '';
}

const normName = (n: string) =>
  (n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Estoque que não entra como está: gigante (provável item genérico
 * fictício) ou negativo. A prévia mostra e o Dono decide zerar. */
export function stockSuspeito(stock: number): boolean {
  return stock < 0 || stock >= 1000;
}

export interface ShofStats {
  clientesNovos: number;
  clientesAtualizados: number;
  clientesMesclados: number;
  produtosNovos: number;
  produtosAtualizados: number;
  estoqueSuspeito: { name: string; stock: number }[];
  osNovas: number;
  osAtualizadas: number;
  osAbertasRecentes: number;
  osArquivadas: number;
}

export interface ShofResult {
  customers: Customer[];
  products: Product[];
  orders: ServiceOrder[];
  stats: ShofStats;
}

/** OS aguardando autorização há mais de 90 dias entra arquivada
 * (fechada, sem poluir a tela do técnico); recente entra aberta. */
export const SHOF_ABERTA_RECENTE_DIAS = 90;

function dayMs(iso: string): number {
  const m = (iso || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
}

export function shofOrderStatus(
  o: { situacao: string; entrada: string; saida: string },
  today: string,
): { status: OrderStatus; arquivada: boolean } {
  const sit = normName(o.situacao);
  if (sit.includes('pronto')) return { status: 'Pronto', arquivada: false };
  if (sit.includes('aguardando') || sit.includes('autoriza')) {
    const idade = (dayMs(today) - dayMs(o.entrada)) / 86400000;
    if (Number.isFinite(idade) && idade <= SHOF_ABERTA_RECENTE_DIAS) {
      return { status: 'Aguard. aprovação', arquivada: false };
    }
    return { status: 'Entregue', arquivada: true };
  }
  return { status: 'Entregue', arquivada: false };
}

const noon = (day: string) => (day ? `${day}T12:00:00` : '');

/** Situação de OS ainda esperando autorização no SHOficina. */
function shofAguardandoAutorizacao(rec: { situacao: string }): boolean {
  const sit = normName(rec.situacao);
  return sit.includes('aguardando') || sit.includes('autoriza');
}

// Construtores do registro do PDV a partir do pacote — compartilhados
// pela importação manual e pela sincronização automática, para os dois
// caminhos produzirem exatamente o mesmo registro derivado.

function buildShofCustomer(rec: ShofCliente, nowISO: string): Customer {
  const cpf = cpfCanon(rec.cpf);
  return {
    id: `sh-cliente-${rec.legacyId}`,
    name: rec.name.trim(),
    phone: rec.phone || '',
    cpf: cpf ? formatCpfCnpj(cpf) : '',
    createdAt: rec.createdAt ? noon(rec.createdAt) : nowISO,
    legacyId: rec.legacyId,
  };
}

function buildShofProduct(rec: ShofProduto, zerarEstoqueSuspeito: boolean): Product {
  const grupo = normName(rec.group);
  const suspeito = stockSuspeito(rec.stock);
  return {
    id: `sh-produto-${rec.legacyId}`,
    name: rec.name.trim(),
    category: /acessor|capinha|pelicula|carregador|fone|cabo/.test(grupo + ' ' + normName(rec.name))
      ? 'acessorio'
      : 'peca',
    cost: Math.max(0, rec.cost || 0),
    price: Math.max(0, rec.price || 0),
    stock: suspeito && zerarEstoqueSuspeito ? 0 : Math.max(0, Math.floor(rec.stock || 0)),
    minStock: Math.max(0, Math.floor(rec.minStock || 0)),
    barcode: rec.barcode || '',
    legacyId: rec.legacyId,
  };
}

function buildShofOrder(
  rec: ShofOrdem,
  customerId: string,
  productIdByLegacy: Map<string, string>,
  today: string,
  nowISO: string,
  // Sincronização: OS aguardando autorização mantém o status que já
  // está no PDV (aberta recente, arquivada ou já em trabalho aqui) —
  // arquivar por idade é política do PDV, não mudança do SHOficina.
  statusOverride?: { status: OrderStatus; arquivada: boolean },
): { built: ServiceOrder; status: OrderStatus; arquivada: boolean } {
  const { status, arquivada } = statusOverride || shofOrderStatus(rec, today);
  const parts: OrderPart[] = rec.parts.map((p) => ({
    productId: productIdByLegacy.get(p.legacyProductId) || '',
    name: p.name || 'Serviço',
    price: Math.max(0, p.price || 0),
    qty: p.qty > 0 ? p.qty : 1,
  }));
  // Mão de obra já está incluída no total (regra da loja): se as
  // peças lançadas somam menos que o total do SHOficina, a diferença
  // entra como serviço fechado para o total histórico não mudar.
  const totalLegado = Math.round((rec.totalPecas + rec.totalMao + rec.totalOutros) * 100) / 100;
  const somaParts = Math.round(parts.reduce((a, p) => a + p.price * p.qty, 0) * 100) / 100;
  if (totalLegado > somaParts + 0.01) {
    parts.push({ productId: '', name: 'Serviço (SHOficina)', price: Math.round((totalLegado - somaParts) * 100) / 100, qty: 1 });
  }

  const legacyNumber = Number(rec.legacyId) || 0;
  const notes = [
    `Importada do SHOficina (OS antiga nº ${legacyNumber}).`,
    arquivada ? 'Estava aguardando autorização sem saída registrada; entrou arquivada.' : '',
    rec.obsServico || '',
    rec.serie && !/^\d{14,17}$/.test(rec.serie.replace(/\D/g, '')) ? `Série: ${rec.serie}` : '',
  ].filter(Boolean).join(' ');

  const built: ServiceOrder = {
    id: `sh-os-${rec.legacyId}`,
    number: legacyNumber,
    customerId,
    technicianId: '',
    deviceBrand: rec.marca || rec.aparelho || '',
    deviceModel: rec.modelo || '',
    imei: /^\d{14,17}$/.test(rec.serie.replace(/\D/g, '')) ? rec.serie.replace(/\D/g, '') : '',
    devicePassword: '',
    defect: rec.defeito || '',
    diagnosis: rec.laudo || '',
    serviceDone: '',
    priority: 'Normal',
    status,
    expectedDate: rec.previsto || '',
    laborCost: 0,
    discount: 0,
    parts,
    paid: status === 'Entregue',
    paymentMethod: '',
    internalNotes: notes,
    createdAt: noon(rec.entrada) || nowISO,
    deliveredAt: status === 'Entregue' && rec.saida ? noon(rec.saida) : '',
    legacyId: rec.legacyId,
    legacyNumber,
  };
  return { built, status, arquivada };
}

/**
 * Mescla o pacote no banco atual sem mutar o original. A mesma função
 * serve de prévia (só olhar as contagens) e de aplicação (gravar o
 * resultado). Vendas, caixa, despesas e avisos não são tocados.
 */
export function mergeShofImport(
  db: Pick<DB, 'customers' | 'products' | 'orders'>,
  pacote: ShofPacote,
  opts: { zerarEstoqueSuspeito: boolean; today?: string; nowISO?: string },
): ShofResult {
  const today = opts.today || todayISO();
  const nowISO = opts.nowISO || new Date().toISOString();
  const stats: ShofStats = {
    clientesNovos: 0, clientesAtualizados: 0, clientesMesclados: 0,
    produtosNovos: 0, produtosAtualizados: 0, estoqueSuspeito: [],
    osNovas: 0, osAtualizadas: 0, osAbertasRecentes: 0, osArquivadas: 0,
  };

  // ── Clientes ──────────────────────────────────────────────────────
  const customers = db.customers.map((c) => ({ ...c }));
  const byLegacy = new Map<string, Customer>();
  const byPhone = new Map<string, Customer>();
  const byCpf = new Map<string, Customer>();
  const indexCustomer = (c: Customer) => {
    if (c.legacyId) byLegacy.set(c.legacyId, c);
    const ph = phoneCanon(c.phone);
    if (ph && !byPhone.has(ph)) byPhone.set(ph, c);
    const cpf = cpfCanon(c.cpf || '');
    if (cpf && !byCpf.has(cpf)) byCpf.set(cpf, c);
  };
  customers.forEach(indexCustomer);

  const customerIdByLegacy = new Map<string, string>();
  for (const rec of pacote.clientes) {
    if (!rec.name?.trim()) continue;
    const ph = phoneCanon(rec.phone);
    const cpf = cpfCanon(rec.cpf);
    const existing =
      byLegacy.get(rec.legacyId) ||
      (ph ? byPhone.get(ph) : undefined) ||
      (cpf ? byCpf.get(cpf) : undefined);
    if (existing) {
      const jaEraLegado = existing.legacyId === rec.legacyId;
      let changed = false;
      if (!existing.legacyId) { existing.legacyId = rec.legacyId; changed = true; }
      if (!phoneCanon(existing.phone) && ph) { existing.phone = rec.phone; changed = true; }
      if (!cpfCanon(existing.cpf || '') && cpf) { existing.cpf = formatCpfCnpj(cpf); changed = true; }
      indexCustomer(existing);
      customerIdByLegacy.set(rec.legacyId, existing.id);
      if (changed) stats.clientesAtualizados += 1;
      else if (!jaEraLegado) stats.clientesMesclados += 1;
    } else {
      const c = buildShofCustomer(rec, nowISO);
      customers.push(c);
      indexCustomer(c);
      customerIdByLegacy.set(rec.legacyId, c.id);
      stats.clientesNovos += 1;
    }
  }

  // ── Produtos ──────────────────────────────────────────────────────
  const products = db.products.map((p) => ({ ...p }));
  const prodByLegacy = new Map<string, Product>();
  const prodByBarcode = new Map<string, Product>();
  const prodByName = new Map<string, Product>();
  for (const p of products) {
    if (p.legacyId) prodByLegacy.set(p.legacyId, p);
    if (p.barcode) prodByBarcode.set(p.barcode, p);
    if (!prodByName.has(normName(p.name))) prodByName.set(normName(p.name), p);
  }
  const productIdByLegacy = new Map<string, string>();
  for (const rec of pacote.produtos) {
    if (!rec.name?.trim()) continue;
    const suspeito = stockSuspeito(rec.stock);
    if (suspeito) stats.estoqueSuspeito.push({ name: rec.name, stock: rec.stock });
    const existing =
      prodByLegacy.get(rec.legacyId) ||
      (rec.barcode ? prodByBarcode.get(rec.barcode) : undefined) ||
      prodByName.get(normName(rec.name));
    if (existing) {
      // Produto que já existe: atualiza cadastro/preço, mas NÃO mexe no
      // estoque — venda feita no PDV novo não pode ser desfeita por
      // reimportação.
      let changed = false;
      if (!existing.legacyId) { existing.legacyId = rec.legacyId; changed = true; }
      if (rec.price > 0 && existing.price !== rec.price) { existing.price = rec.price; changed = true; }
      if (rec.cost > 0 && existing.cost !== rec.cost) { existing.cost = rec.cost; changed = true; }
      if (!existing.barcode && rec.barcode) { existing.barcode = rec.barcode; changed = true; }
      prodByLegacy.set(rec.legacyId, existing);
      productIdByLegacy.set(rec.legacyId, existing.id);
      if (changed) stats.produtosAtualizados += 1;
    } else {
      const p = buildShofProduct(rec, opts.zerarEstoqueSuspeito);
      products.push(p);
      prodByLegacy.set(rec.legacyId, p);
      productIdByLegacy.set(rec.legacyId, p.id);
      stats.produtosNovos += 1;
    }
  }

  // ── OS de 2025 em diante (histórico, sem caixa) ───────────────────
  const orders = db.orders.map((o) => ({ ...o, parts: o.parts.map((x) => ({ ...x })) }));
  const orderByLegacy = new Map<string, ServiceOrder>();
  for (const o of orders) if (o.legacyId) orderByLegacy.set(o.legacyId, o);

  for (const rec of pacote.ordens) {
    const customerId = customerIdByLegacy.get(rec.legacyCustomerId) || '';
    const { built, status, arquivada } = buildShofOrder(rec, customerId, productIdByLegacy, today, nowISO);
    if (status === 'Aguard. aprovação') stats.osAbertasRecentes += 1;
    if (arquivada) stats.osArquivadas += 1;

    const existing = orderByLegacy.get(rec.legacyId);
    if (existing) {
      const before = JSON.stringify({ ...existing, photos: undefined });
      const after = JSON.stringify({ ...built, id: existing.id, photos: undefined });
      if (before !== after) {
        Object.assign(existing, built, { id: existing.id, photos: existing.photos });
        stats.osAtualizadas += 1;
      }
    } else {
      orders.push(built);
      orderByLegacy.set(rec.legacyId, built);
      stats.osNovas += 1;
    }
  }

  return { customers, products, orders, stats };
}

// ── Sincronização automática SHOficina → PDV (30/12/2026) ───────────
// O programinha local no PC da loja vigia os backups do SHOficina e
// expõe o mesmo pacote da importação manual. A sincronização é de mão
// única e conservadora (pedido do Dhiego):
//   • só registro novo ou alterado no SHOficina entra, sem duplicar;
//   • lançamento direto no PDV nunca é apagado nem sobrescrito;
//   • alterado nos dois lados: o PDV ganha e o conflito fica
//     registrado para o Dono resolver na tela;
//   • OS sincronizada é histórico, nunca gera venda/caixa;
//   • estoque de produto existente nunca é mexido.
// A decisão usa um baseline por registro (guardado no programinha):
// hash do registro como veio do SHOficina (shof) e hash dos campos
// derivados-do-SHOficina como ficaram no PDV (pdv) na última
// sincronização aplicada. Comparando os hashes atuais com o baseline
// dá para saber quem mexeu: ninguém, só o SHOficina (aplica), só o
// PDV (preserva) ou os dois (conflito).

/** Baseline por registro: chave `cliente:<legacyId>`, `produto:<legacyId>`
 * ou `os:<legacyId>`. Guardado pelo programinha local, nunca na nuvem. */
export type ShofSyncEstado = Record<string, { shof: string; pdv: string }>;

export interface ShofConflito {
  chave: string;
  tipo: 'cliente' | 'produto' | 'os';
  legacyId: string;
  rotulo: string;
  detalhe: string;
  /** Hash do registro atual do pacote e dos campos derivados atuais
   * no PDV: o programinha usa os dois para gravar o baseline quando o
   * Dono resolve "manter o do PDV", sem recalcular hash do front. */
  shofHash: string;
  pdvHash: string;
}

export interface ShofSyncStats extends ShofStats {
  conflitos: number;
}

export interface ShofSyncResult {
  customers: Customer[];
  products: Product[];
  orders: ServiceOrder[];
  stats: ShofSyncStats;
  novoEstado: ShofSyncEstado;
  conflitos: ShofConflito[];
}

/** JSON com chaves ordenadas (recursivo), para hash estável. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** cyrb53: hash rápido e estável, hex de 14 caracteres. */
function hashEstavel(value: unknown): string {
  const str = stableStringify(value);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(6, '0');
}

const trimStr = (s: string | undefined) => (s || '').trim();

// Campos derivados-do-SHOficina de cada registro, normalizados para
// comparar PDV × pacote sem brigar por formatação (acento/caixa no
// nome, nono dígito no telefone, pontuação no CPF).
function clienteCanonPdv(c: Customer) {
  return { name: normName(c.name), phone: phoneCanon(c.phone), cpf: cpfCanon(c.cpf || '') };
}
function clienteCanonPacote(rec: ShofCliente) {
  return { name: normName(rec.name), phone: phoneCanon(rec.phone), cpf: cpfCanon(rec.cpf) };
}
/** Como o cliente ficaria após aplicar o pacote: telefone/CPF vazios
 * no pacote não apagam o que está no PDV (campo vazio é curinga). */
function clienteCanonConstruido(rec: ShofCliente, existing?: Customer) {
  const pacote = clienteCanonPacote(rec);
  return {
    name: pacote.name,
    phone: pacote.phone || (existing ? phoneCanon(existing.phone) : ''),
    cpf: pacote.cpf || (existing ? cpfCanon(existing.cpf || '') : ''),
  };
}

function produtoCanonPdv(p: Product) {
  return {
    name: normName(p.name), price: p.price, cost: p.cost,
    barcode: trimStr(p.barcode), minStock: p.minStock,
  };
}
/** Estoque e grupo ficam fora: estoque de existente nunca é mexido
 * (e muda a toda venda no sistema antigo) e grupo só define a
 * categoria na criação. */
function produtoCanonPacote(rec: ShofProduto) {
  return {
    name: normName(rec.name),
    price: Math.max(0, rec.price || 0),
    cost: Math.max(0, rec.cost || 0),
    barcode: trimStr(rec.barcode),
    minStock: Math.max(0, Math.floor(rec.minStock || 0)),
  };
}
function produtoCanonConstruido(rec: ShofProduto, existing?: Product) {
  const pacote = produtoCanonPacote(rec);
  return { ...pacote, barcode: pacote.barcode || (existing ? trimStr(existing.barcode) : '') };
}

/** Campos da OS derivados do SHOficina. Fora da conta ficam os campos
 * só-do-PDV: photos, technicianId, devicePassword, serviceDone,
 * priority, discount, paymentMethod, paid e id. */
function osCanonPdv(o: ServiceOrder) {
  return {
    number: o.number,
    customerId: o.customerId,
    deviceBrand: trimStr(o.deviceBrand),
    deviceModel: trimStr(o.deviceModel),
    imei: trimStr(o.imei),
    defect: trimStr(o.defect),
    diagnosis: trimStr(o.diagnosis),
    status: o.status,
    expectedDate: trimStr(o.expectedDate),
    laborCost: o.laborCost,
    parts: o.parts.map((p) => ({ productId: p.productId, name: trimStr(p.name), price: p.price, qty: p.qty })),
    internalNotes: trimStr(o.internalNotes),
    createdAt: o.createdAt,
    deliveredAt: o.deliveredAt,
    legacyId: o.legacyId || '',
    legacyNumber: o.legacyNumber || 0,
  };
}

/** Registro da OS como veio do pacote (só campos que viram dado no
 * PDV): é o lado "shof" do baseline, independente do estado do PDV. */
function osCanonPacote(rec: ShofOrdem) {
  return {
    legacyCustomerId: rec.legacyCustomerId,
    entrada: trimStr(rec.entrada),
    saida: trimStr(rec.saida),
    pronto: trimStr(rec.pronto),
    previsto: trimStr(rec.previsto),
    situacao: trimStr(rec.situacao),
    aparelho: trimStr(rec.aparelho),
    marca: trimStr(rec.marca),
    modelo: trimStr(rec.modelo),
    serie: trimStr(rec.serie),
    defeito: trimStr(rec.defeito),
    laudo: trimStr(rec.laudo),
    obsServico: trimStr(rec.obsServico),
    parts: rec.parts.map((p) => ({
      legacyProductId: p.legacyProductId, name: trimStr(p.name), price: p.price, qty: p.qty,
    })),
    totalPecas: rec.totalPecas,
    totalMao: rec.totalMao,
    totalOutros: rec.totalOutros,
  };
}

type ShofSyncAcao = 'novo' | 'nada' | 'aplicar' | 'baseline' | 'conflito' | 'alias';

function decidirSync(args: {
  existe: boolean;
  /** Casou com registro que já pertence a outro legacyId (duplicado
   * mesclado na importação): nunca sobrescreve o registro do outro. */
  alias: boolean;
  baseline?: { shof: string; pdv: string };
  shofHash: string;
  pdvHash: string;
  builtHash: string;
  forcar: boolean;
}): ShofSyncAcao {
  if (!args.existe) return 'novo';
  if (args.forcar) return 'aplicar';
  if (args.alias) return 'alias';
  if (args.baseline) {
    if (args.shofHash === args.baseline.shof) return 'nada';
    return args.pdvHash === args.baseline.pdv ? 'aplicar' : 'conflito';
  }
  // Sem baseline (primeira sincronização): só grava o baseline se o
  // PDV já está igual ao pacote; divergente é conflito — a primeira
  // sincronização não sobrescreve o que já foi mexido no PDV desde a
  // importação manual.
  return args.pdvHash === args.builtHash ? 'baseline' : 'conflito';
}

/**
 * Sincroniza o pacote no banco atual sem mutar o original. `estado` é
 * o baseline guardado pelo programinha; o retorno traz o `novoEstado`
 * para ele guardar e os conflitos visíveis. Registro que sumiu do
 * pacote é ignorado (nunca apaga). `opts.forcar` traz as chaves que o
 * Dono resolveu como "usar o do SHOficina": aplicam mesmo divergentes.
 */
export function mergeShofSync(
  db: Pick<DB, 'customers' | 'products' | 'orders'>,
  pacote: ShofPacote,
  estado: ShofSyncEstado,
  opts: { forcar?: Set<string>; today?: string; nowISO?: string; zerarEstoqueSuspeito?: boolean } = {},
): ShofSyncResult {
  const today = opts.today || todayISO();
  const nowISO = opts.nowISO || new Date().toISOString();
  const forcar = opts.forcar || new Set<string>();
  const zerarEstoqueSuspeito = opts.zerarEstoqueSuspeito ?? true;
  const stats: ShofSyncStats = {
    clientesNovos: 0, clientesAtualizados: 0, clientesMesclados: 0,
    produtosNovos: 0, produtosAtualizados: 0, estoqueSuspeito: [],
    osNovas: 0, osAtualizadas: 0, osAbertasRecentes: 0, osArquivadas: 0,
    conflitos: 0,
  };
  const novoEstado: ShofSyncEstado = {};
  for (const [chave, v] of Object.entries(estado || {})) {
    if (v && typeof v.shof === 'string' && typeof v.pdv === 'string') {
      novoEstado[chave] = { shof: v.shof, pdv: v.pdv };
    }
  }
  const conflitos: ShofConflito[] = [];
  const registrarConflito = (c: ShofConflito) => {
    const i = conflitos.findIndex((x) => x.chave === c.chave);
    if (i >= 0) conflitos[i] = c;
    else conflitos.push(c);
  };
  const detalheConflito = (comBaseline: boolean) => (comBaseline
    ? 'Alterado no PDV e no SHOficina desde a última sincronização; mantido o do PDV.'
    : 'Já estava diferente no PDV antes da primeira sincronização; mantido o do PDV.');

  // ── Clientes ──────────────────────────────────────────────────────
  const customers = db.customers.map((c) => ({ ...c }));
  const byLegacy = new Map<string, Customer>();
  const byPhone = new Map<string, Customer>();
  const byCpf = new Map<string, Customer>();
  const indexCustomer = (c: Customer) => {
    if (c.legacyId) byLegacy.set(c.legacyId, c);
    const ph = phoneCanon(c.phone);
    if (ph && !byPhone.has(ph)) byPhone.set(ph, c);
    const cpf = cpfCanon(c.cpf || '');
    if (cpf && !byCpf.has(cpf)) byCpf.set(cpf, c);
  };
  customers.forEach(indexCustomer);
  // Semeia legacyId → id com o que já existe: OS cujo cliente não veio
  // neste pacote continua ligada no cliente certo.
  const customerIdByLegacy = new Map<string, string>();
  for (const c of customers) if (c.legacyId) customerIdByLegacy.set(c.legacyId, c.id);

  for (const rec of pacote.clientes) {
    if (!rec.name?.trim()) continue;
    const chave = `cliente:${rec.legacyId}`;
    const ph = phoneCanon(rec.phone);
    const cpf = cpfCanon(rec.cpf);
    const existing =
      byLegacy.get(rec.legacyId) ||
      (ph ? byPhone.get(ph) : undefined) ||
      (cpf ? byCpf.get(cpf) : undefined);
    const shofHash = hashEstavel(clienteCanonPacote(rec));
    if (!existing && novoEstado[chave] && !forcar.has(chave)) {
      // Já sincronizou um dia e sumiu do PDV: foi apagado aqui de
      // propósito — não ressuscita. Baseline acompanha o pacote.
      novoEstado[chave] = { shof: shofHash, pdv: novoEstado[chave].pdv };
      continue;
    }
    if (!existing) {
      const c = buildShofCustomer(rec, nowISO);
      customers.push(c);
      indexCustomer(c);
      customerIdByLegacy.set(rec.legacyId, c.id);
      novoEstado[chave] = { shof: shofHash, pdv: hashEstavel(clienteCanonPdv(c)) };
      stats.clientesNovos += 1;
      continue;
    }
    customerIdByLegacy.set(rec.legacyId, existing.id);
    const pdvHash = hashEstavel(clienteCanonPdv(existing));
    const builtHash = hashEstavel(clienteCanonConstruido(rec, existing));
    const baseline = novoEstado[chave];
    const acao = decidirSync({
      existe: true,
      alias: !!existing.legacyId && existing.legacyId !== rec.legacyId,
      baseline, shofHash, pdvHash, builtHash, forcar: forcar.has(chave),
    });
    if (acao === 'alias') {
      // Duplicado mesclado em outro cadastro: baseline com o pdv do
      // construído (≠ atual), para uma mudança futura neste registro
      // virar conflito visível em vez de sobrescrever o outro cliente.
      novoEstado[chave] = { shof: shofHash, pdv: builtHash };
      stats.clientesMesclados += 1;
      continue;
    }
    if (acao === 'conflito') {
      registrarConflito({
        chave, tipo: 'cliente', legacyId: rec.legacyId,
        rotulo: existing.name, detalhe: detalheConflito(!!baseline),
        shofHash, pdvHash,
      });
      continue;
    }
    let mudou = false;
    if (acao === 'aplicar') {
      existing.name = rec.name.trim();
      if (rec.phone?.trim()) existing.phone = rec.phone;
      if (cpf) existing.cpf = formatCpfCnpj(cpf);
      mudou = pdvHash !== builtHash;
    }
    if (!existing.legacyId) { existing.legacyId = rec.legacyId; mudou = true; }
    indexCustomer(existing);
    novoEstado[chave] = { shof: shofHash, pdv: hashEstavel(clienteCanonPdv(existing)) };
    if (mudou) stats.clientesAtualizados += 1;
  }

  // ── Produtos ──────────────────────────────────────────────────────
  const products = db.products.map((p) => ({ ...p }));
  const prodByLegacy = new Map<string, Product>();
  const prodByBarcode = new Map<string, Product>();
  const prodByName = new Map<string, Product>();
  const indexProduct = (p: Product) => {
    if (p.legacyId) prodByLegacy.set(p.legacyId, p);
    if (p.barcode && !prodByBarcode.has(p.barcode)) prodByBarcode.set(p.barcode, p);
    if (!prodByName.has(normName(p.name))) prodByName.set(normName(p.name), p);
  };
  products.forEach(indexProduct);
  const productIdByLegacy = new Map<string, string>();
  for (const p of products) if (p.legacyId) productIdByLegacy.set(p.legacyId, p.id);

  for (const rec of pacote.produtos) {
    if (!rec.name?.trim()) continue;
    const chave = `produto:${rec.legacyId}`;
    const existing =
      prodByLegacy.get(rec.legacyId) ||
      (rec.barcode ? prodByBarcode.get(rec.barcode) : undefined) ||
      prodByName.get(normName(rec.name));
    const shofHash = hashEstavel(produtoCanonPacote(rec));
    if (!existing && novoEstado[chave] && !forcar.has(chave)) {
      novoEstado[chave] = { shof: shofHash, pdv: novoEstado[chave].pdv };
      continue;
    }
    if (!existing) {
      if (stockSuspeito(rec.stock)) stats.estoqueSuspeito.push({ name: rec.name, stock: rec.stock });
      const p = buildShofProduct(rec, zerarEstoqueSuspeito);
      products.push(p);
      indexProduct(p);
      productIdByLegacy.set(rec.legacyId, p.id);
      novoEstado[chave] = { shof: shofHash, pdv: hashEstavel(produtoCanonPdv(p)) };
      stats.produtosNovos += 1;
      continue;
    }
    productIdByLegacy.set(rec.legacyId, existing.id);
    const pdvHash = hashEstavel(produtoCanonPdv(existing));
    const builtHash = hashEstavel(produtoCanonConstruido(rec, existing));
    const baseline = novoEstado[chave];
    const acao = decidirSync({
      existe: true,
      alias: !!existing.legacyId && existing.legacyId !== rec.legacyId,
      baseline, shofHash, pdvHash, builtHash, forcar: forcar.has(chave),
    });
    if (acao === 'alias') {
      novoEstado[chave] = { shof: shofHash, pdv: builtHash };
      continue;
    }
    if (acao === 'conflito') {
      registrarConflito({
        chave, tipo: 'produto', legacyId: rec.legacyId,
        rotulo: existing.name, detalhe: detalheConflito(!!baseline),
        shofHash, pdvHash,
      });
      continue;
    }
    let mudou = false;
    if (acao === 'aplicar') {
      // Cadastro/preço atualizam; estoque e categoria nunca são mexidos.
      existing.name = rec.name.trim();
      existing.price = Math.max(0, rec.price || 0);
      existing.cost = Math.max(0, rec.cost || 0);
      if (rec.barcode?.trim()) existing.barcode = rec.barcode;
      existing.minStock = Math.max(0, Math.floor(rec.minStock || 0));
      mudou = pdvHash !== builtHash;
    }
    if (!existing.legacyId) { existing.legacyId = rec.legacyId; mudou = true; }
    indexProduct(existing);
    novoEstado[chave] = { shof: shofHash, pdv: hashEstavel(produtoCanonPdv(existing)) };
    if (mudou) stats.produtosAtualizados += 1;
  }

  // ── OS (histórico, sem caixa) ─────────────────────────────────────
  const orders = db.orders.map((o) => ({ ...o, parts: o.parts.map((x) => ({ ...x })) }));
  const orderByLegacy = new Map<string, ServiceOrder>();
  for (const o of orders) if (o.legacyId) orderByLegacy.set(o.legacyId, o);

  for (const rec of pacote.ordens) {
    const chave = `os:${rec.legacyId}`;
    const customerId = customerIdByLegacy.get(rec.legacyCustomerId) || '';
    const existing = orderByLegacy.get(rec.legacyId);
    const shofHash = hashEstavel(osCanonPacote(rec));
    // OS aguardando autorização mantém o status que já está no PDV;
    // sem entrada no pacote, mantém a data de criação que já está aqui
    // (senão cada sincronização "mudaria" a OS pelo relógio).
    const override = existing && shofAguardandoAutorizacao(rec)
      ? {
          status: existing.status,
          arquivada: existing.internalNotes.includes('entrou arquivada'),
        }
      : undefined;
    const { built, status, arquivada } = buildShofOrder(
      rec, customerId, productIdByLegacy, today, nowISO, override,
    );
    if (existing && !rec.entrada) built.createdAt = existing.createdAt;
    if (existing) {
      // Cliente/produto que não resolveu neste pacote (ex.: cliente
      // duplicado mesclado que sumiu do pacote) não desliga o vínculo
      // que a OS já tem no PDV.
      if (!built.customerId) built.customerId = existing.customerId;
      // Cliente duplicado mesclado: o legacyCustomerId da OS não existe
      // como cadastro próprio no PDV (foi mesclado em outro) e o destino
      // do mescla pode variar entre passadas — o vínculo que a OS já tem
      // fica, senão a primeira sincronização gera conflito falso (ensaio
      // com a base real, OS 6826). Troca de cliente de verdade (cadastro
      // direto existe) continua aplicando.
      const clienteDireto = customers.find((c) => c.legacyId === rec.legacyCustomerId);
      if (existing.customerId && built.customerId !== existing.customerId &&
          (!clienteDireto || clienteDireto.id !== built.customerId)) {
        built.customerId = existing.customerId;
      }
      built.parts.forEach((parte, i) => {
        const parteExistente = existing.parts[i];
        const legadoParte = rec.parts[i]?.legacyProductId;
        const produtoDireto = legadoParte
          ? products.find((p) => p.legacyId === legadoParte)
          : undefined;
        if (parteExistente?.productId && parte.productId !== parteExistente.productId &&
            (!produtoDireto || produtoDireto.id !== parte.productId)) {
          parte.productId = parteExistente.productId;
        }
      });
      const produtoPorNome = new Map<string, string>();
      for (const parte of existing.parts) {
        if (parte.productId && !produtoPorNome.has(normName(parte.name))) {
          produtoPorNome.set(normName(parte.name), parte.productId);
        }
      }
      for (const parte of built.parts) {
        if (!parte.productId) parte.productId = produtoPorNome.get(normName(parte.name)) || '';
      }
    }

    if (!existing && novoEstado[chave] && !forcar.has(chave)) {
      // OS já sincronizada e apagada no PDV: não ressuscita.
      novoEstado[chave] = { shof: shofHash, pdv: novoEstado[chave].pdv };
      continue;
    }
    if (!existing) {
      orders.push(built);
      orderByLegacy.set(rec.legacyId, built);
      novoEstado[chave] = { shof: shofHash, pdv: hashEstavel(osCanonPdv(built)) };
      stats.osNovas += 1;
      if (status === 'Aguard. aprovação') stats.osAbertasRecentes += 1;
      if (arquivada) stats.osArquivadas += 1;
      continue;
    }
    const pdvHash = hashEstavel(osCanonPdv(existing));
    const builtHash = hashEstavel(osCanonPdv(built));
    const baseline = novoEstado[chave];
    const acao = decidirSync({
      existe: true, alias: false, baseline, shofHash, pdvHash, builtHash,
      forcar: forcar.has(chave),
    });
    if (acao === 'conflito') {
      registrarConflito({
        chave, tipo: 'os', legacyId: rec.legacyId,
        rotulo: `OS antiga nº ${Number(rec.legacyId) || rec.legacyId}${existing.deviceModel ? ` (${existing.deviceModel})` : ''}`,
        detalhe: detalheConflito(!!baseline),
        shofHash, pdvHash,
      });
      continue;
    }
    let mudou = false;
    if (acao === 'aplicar') {
      const statusAntigo = existing.status;
      Object.assign(existing, built, {
        id: existing.id,
        photos: existing.photos,
        technicianId: existing.technicianId,
        devicePassword: existing.devicePassword,
        serviceDone: existing.serviceDone,
        priority: existing.priority,
        discount: existing.discount,
        paymentMethod: existing.paymentMethod,
        // Pago só vira true sozinho quando a OS passa a Entregue agora;
        // nos outros casos o que está no PDV manda.
        paid: built.status === 'Entregue' && statusAntigo !== 'Entregue' ? true : existing.paid,
      });
      mudou = pdvHash !== builtHash;
      if (mudou) {
        if (status === 'Aguard. aprovação') stats.osAbertasRecentes += 1;
        if (arquivada) stats.osArquivadas += 1;
      }
    }
    novoEstado[chave] = { shof: shofHash, pdv: hashEstavel(osCanonPdv(existing)) };
    if (mudou) stats.osAtualizadas += 1;
  }

  stats.conflitos = conflitos.length;
  return { customers, products, orders, stats, novoEstado, conflitos };
}
