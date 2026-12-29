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
      const c: Customer = {
        id: `sh-cliente-${rec.legacyId}`,
        name: rec.name.trim(),
        phone: rec.phone || '',
        cpf: cpf ? formatCpfCnpj(cpf) : '',
        createdAt: rec.createdAt ? noon(rec.createdAt) : nowISO,
        legacyId: rec.legacyId,
      };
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
      const grupo = normName(rec.group);
      const p: Product = {
        id: `sh-produto-${rec.legacyId}`,
        name: rec.name.trim(),
        category: /acessor|capinha|pelicula|carregador|fone|cabo/.test(grupo + ' ' + normName(rec.name))
          ? 'acessorio'
          : 'peca',
        cost: Math.max(0, rec.cost || 0),
        price: Math.max(0, rec.price || 0),
        stock: suspeito && opts.zerarEstoqueSuspeito ? 0 : Math.max(0, Math.floor(rec.stock || 0)),
        minStock: Math.max(0, Math.floor(rec.minStock || 0)),
        barcode: rec.barcode || '',
        legacyId: rec.legacyId,
      };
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
    const { status, arquivada } = shofOrderStatus(rec, today);
    if (status === 'Aguard. aprovação') stats.osAbertasRecentes += 1;
    if (arquivada) stats.osArquivadas += 1;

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
