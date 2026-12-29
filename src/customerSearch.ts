// Busca de cliente da assistência digitando (28/12/2026) e identificação
// dos clientes que a primeira importação UniTV criou na base errada.
// Assinante UniTV não é cliente da assistência: os dois cadastros não se
// juntam. Testável em Node (tests/customerSearch.mjs).
import type { Customer, DB, Subscription } from './types';

/** Sem acento, minúsculo, espaços colapsados — para comparar nome. */
export function normalizeName(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

const digits = (s: string) => (s || '').replace(/\D/g, '');

// Índice de busca pré-computado (29/12/2026, base de 6.814): nome sem
// acento, telefone e CPF só dígitos, calculados UMA vez por versão da
// lista de clientes (WeakMap pela identidade do array — lista nova da
// sincronização gera índice novo, o antigo some com ela). Antes, cada
// tecla digitada normalizava os 6.814 nomes de novo.
interface CustomerIndexEntry { c: Customer; name: string; phone: string; cpf: string }
const indexCache = new WeakMap<Customer[], CustomerIndexEntry[]>();
function customerIndex(customers: Customer[]): CustomerIndexEntry[] {
  let idx = indexCache.get(customers);
  if (!idx) {
    idx = customers.map((c) => ({
      c,
      name: normalizeName(c.name),
      phone: digits(c.phone),
      cpf: digits(c.cpf || ''),
    }));
    indexCache.set(customers, idx);
  }
  return idx;
}

/**
 * Opções enquanto a atendente digita: só quem combina com o texto
 * (nome sem acento/caixa, todas as palavras; ou telefone com 3+ dígitos).
 * Sem texto (ou 1 letra) não despeja a base inteira. Lista curta.
 */
export function searchCustomers(
  customers: Customer[],
  query: string,
  limit = 8,
): Customer[] {
  const q = normalizeName(query);
  const qDigits = digits(query);
  if (q.length < 2 && qDigits.length < 3) return [];
  const tokens = q.split(' ').filter(Boolean);
  const scored: { c: Customer; score: number }[] = [];
  for (const { c, name, phone } of customerIndex(customers)) {
    const nameHit = tokens.length > 0 && tokens.every((t) => name.includes(t));
    const phoneHit = qDigits.length >= 3 && phone.includes(qDigits);
    if (!nameHit && !phoneHit) continue;
    // Quem começa pelo texto digitado vem primeiro.
    const score = name.startsWith(q) ? 0 : nameHit ? 1 : 2;
    scored.push({ c, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.c.name.localeCompare(b.c.name, 'pt-BR'))
    .slice(0, limit)
    .map((x) => x.c);
}

/**
 * Filtro da tela de Clientes sobre a base local INTEIRA (6.814 depois
 * do SHOficina): nome sem acento/caixa, telefone ou CPF/CNPJ por
 * dígitos. Sem texto, volta todo mundo — quem pagina o desenho é a
 * tela (src/pagination.ts), nunca a busca, para cliente antigo além
 * dos primeiros continuar sendo achado.
 */
export function filterCustomers(customers: Customer[], query: string): Customer[] {
  const q = normalizeName(query);
  const qDigits = digits(query);
  if (!q && !qDigits) return customers;
  const out: Customer[] = [];
  for (const e of customerIndex(customers)) {
    if (
      (q && e.name.includes(q)) ||
      (qDigits && (e.phone.includes(qDigits) || e.cpf.includes(qDigits)))
    ) out.push(e.c);
  }
  return out;
}

/** Já existe cliente com esse nome exato (sem acento/caixa)? */
export function hasExactCustomer(customers: Customer[], name: string): boolean {
  const q = normalizeName(name);
  return !!q && customerIndex(customers).some((e) => e.name === q);
}

// ── Limpeza da primeira importação UniTV (28/12/2026) ───────────────
// A primeira versão do importador criava cliente da assistência para
// cada conta e ligava a assinatura nele (customerId), tudo com o mesmo
// instante de criação (nowISO da importação). Cliente seguro para
// remover = ligado a uma assinatura, criado no MESMO instante dela,
// no dia da importação, sem OS, sem venda, sem CPF e nunca chamado.
// Cliente que já existia (criado antes) fica; qualquer dúvida fica e
// entra na contagem de incertos. Assinatura nunca é apagada.

export const UNITV_IMPORT_DAY = '2026-12-28';

export interface ImportedCleanupPlan {
  /** IDs de clientes criados pela importação, seguros para remover. */
  safeIds: string[];
  /** Ligados a assinatura, mas sem certeza — ficam, só contam. */
  uncertainIds: string[];
  /** Ligados a assinatura e já existentes antes — ficam, sem dúvida. */
  keptLinkedIds: string[];
}

type CleanupDB = Pick<DB, 'customers' | 'subscriptions' | 'orders' | 'sales'>;

export function planImportedUnitvCleanup(db: CleanupDB): ImportedCleanupPlan {
  const subsByCustomer = new Map<string, Subscription[]>();
  for (const s of db.subscriptions) {
    if (!s.customerId) continue;
    const list = subsByCustomer.get(s.customerId) || [];
    list.push(s);
    subsByCustomer.set(s.customerId, list);
  }
  const safeIds: string[] = [];
  const uncertainIds: string[] = [];
  const keptLinkedIds: string[] = [];
  for (const c of db.customers) {
    const subs = subsByCustomer.get(c.id);
    if (!subs?.length) continue;
    const createdDay = (c.createdAt || '').slice(0, 10);
    if (createdDay < UNITV_IMPORT_DAY) {
      keptLinkedIds.push(c.id);
      continue;
    }
    const sameInstant = subs.some((s) => s.createdAt === c.createdAt);
    const hasOrder = db.orders.some((o) => o.customerId === c.id);
    const hasSale = db.sales.some((s) => s.customerId === c.id);
    const clean =
      createdDay === UNITV_IMPORT_DAY &&
      sameInstant &&
      !hasOrder &&
      !hasSale &&
      !(c.cpf || '').trim() &&
      !(c.lastContactedAt || '').trim();
    (clean ? safeIds : uncertainIds).push(c.id);
  }
  return { safeIds, uncertainIds, keptLinkedIds };
}

/**
 * Clientes que aparecem nos seletores da assistência: todos, menos os
 * que a importação UniTV criou (mesmo antes da limpeza rodar, eles não
 * poluem a Nova OS).
 */
export function assistanceCustomers(db: CleanupDB): Customer[] {
  const safe = new Set(planImportedUnitvCleanup(db).safeIds);
  return db.customers.filter((c) => !safe.has(c.id));
}

export interface ImportedCleanupResult {
  customers: Customer[];
  subscriptions: Subscription[];
  removed: number;
  uncertain: number;
  keptLinked: number;
  customersBefore: number;
  customersAfter: number;
}

/** Remove só os seguros e solta o vínculo legado das assinaturas
 * deles (a assinatura fica, com nome/telefone próprios). */
export function applyImportedUnitvCleanup(db: CleanupDB): ImportedCleanupResult {
  const plan = planImportedUnitvCleanup(db);
  const safe = new Set(plan.safeIds);
  const customers = db.customers.filter((c) => !safe.has(c.id));
  const subscriptions = db.subscriptions.map((s) =>
    s.customerId && safe.has(s.customerId) ? { ...s, customerId: undefined } : s,
  );
  return {
    customers,
    subscriptions,
    removed: plan.safeIds.length,
    uncertain: plan.uncertainIds.length,
    keptLinked: plan.keptLinkedIds.length,
    customersBefore: db.customers.length,
    customersAfter: customers.length,
  };
}
