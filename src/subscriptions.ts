// Assinaturas UniTV (28/12/2026): lógica pura do controle da loja —
// status por vencimento, renovação, resumo e texto de WhatsApp.
// O PDV não entra no painel de revenda nem guarda senha de cliente:
// aqui só vivem plano, valor, vencimento e usuário da conta.
// Testável em Node (tests/subscriptions.mjs).
import type { Subscription, SubscriptionPlan } from './types';
import { brl, fmtDate, todayISO, warrantyEndDate } from './store';

export const PLAN_MONTHS: Record<SubscriptionPlan, number> = {
  mensal: 1,
  trimestral: 3,
  anual: 12,
};

/** Valor padrão do plano mensal (decisão do Dhiego, 28/12/2026):
 * R$ 30 para todos, sem caixa de valor. Trimestral/anual derivam dele. */
export const DEFAULT_MONTHLY_PRICE = 30;

export function planPrice(plan: SubscriptionPlan): number {
  return DEFAULT_MONTHLY_PRICE * PLAN_MONTHS[plan];
}

export const PLAN_LABELS: Record<SubscriptionPlan, string> = {
  mensal: 'Mensal',
  trimestral: 'Trimestral',
  anual: 'Anual',
};

/** Janela do selo âmbar: vence hoje ou nos próximos 3 dias. */
export const EXPIRING_WINDOW_DAYS = 3;

/** Abaixo disto a faixa de créditos do painel vira aviso. */
export const LOW_CREDITS_THRESHOLD = 5;

/** Créditos do painel que uma renovação consome: 1 por mês do plano
 * (mensal 1, trimestral 3, anual 12) — mesma conta do valor. */
export function renewalCreditsCost(plan: SubscriptionPlan): number {
  return PLAN_MONTHS[plan];
}

/**
 * Saldo de créditos depois de renovar (01/01/2027, pedido do Dhiego):
 * apertar Renovar já baixa o crédito sozinho, sem ele precisar digitar
 * o novo saldo na mão. Nunca fica negativo — saldo lançado menor que o
 * consumo zera (e a tela avisa para conferir/recarregar o painel).
 */
export function panelCreditsAfterRenewal(current: number, plan: SubscriptionPlan): number {
  const saldo = Number.isFinite(current) ? Math.max(0, Math.floor(current)) : 0;
  return Math.max(0, saldo - renewalCreditsCost(plan));
}

export type SubscriptionState = 'ativo' | 'vencendo' | 'vencido';

export interface SubscriptionStatus {
  state: SubscriptionState;
  /** Dias até o vencimento: 0 = vence hoje, negativo = vencido há N dias. */
  daysRemaining: number;
  label: string;
}

function dayNumber(iso: string): number | null {
  const m = (iso || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

/** Situação da assinatura em `today` ("YYYY-MM-DD", Brasília). */
export function subscriptionStatus(
  sub: { expiresAt: string },
  today: string = todayISO(),
): SubscriptionStatus {
  const end = dayNumber(sub.expiresAt);
  const now = dayNumber(today);
  if (end === null || now === null) {
    return { state: 'vencido', daysRemaining: 0, label: 'Sem vencimento' };
  }
  const days = end - now;
  if (days < 0) {
    const ago = -days;
    return {
      state: 'vencido',
      daysRemaining: days,
      label: ago === 1 ? 'Vencido há 1 dia' : `Vencido há ${ago} dias`,
    };
  }
  if (days <= EXPIRING_WINDOW_DAYS) {
    return {
      state: 'vencendo',
      daysRemaining: days,
      label:
        days === 0
          ? 'Vence hoje'
          : days === 1
            ? 'Vence amanhã'
            : `Vence em ${days} dias`,
    };
  }
  return { state: 'ativo', daysRemaining: days, label: 'Ativo' };
}

/** Soma meses a uma data "YYYY-MM-DD" sem estourar o fim do mês
 * (31/01 + 1 mês = 28/02), mesma regra da garantia. */
export function addPlanMonths(dateISO: string, plan: SubscriptionPlan): string {
  return warrantyEndDate(dateISO, PLAN_MONTHS[plan]);
}

/**
 * Novo vencimento ao renovar: quem ainda está ativo (ou vence hoje)
 * empurra a partir do vencimento atual — renovar adiantado não perde
 * dia pago. Quem já venceu recomeça de hoje.
 */
export function renewalExpiresAt(
  sub: { plan: SubscriptionPlan; expiresAt: string },
  today: string = todayISO(),
): string {
  const end = dayNumber(sub.expiresAt);
  const now = dayNumber(today);
  const base = end !== null && now !== null && end >= now ? sub.expiresAt.slice(0, 10) : today;
  return addPlanMonths(base, sub.plan);
}

/** Contagens dos cartões do topo. Categorias exclusivas: ativo é quem
 * vence depois da janela âmbar; vencendo e vencido têm cartão próprio. */
export function subscriptionSummary(
  subs: { expiresAt: string }[],
  today: string = todayISO(),
): { ativos: number; vencendo: number; vencidos: number } {
  const out = { ativos: 0, vencendo: 0, vencidos: 0 };
  for (const s of subs) {
    const st = subscriptionStatus(s, today).state;
    if (st === 'ativo') out.ativos += 1;
    else if (st === 'vencendo') out.vencendo += 1;
    else out.vencidos += 1;
  }
  return out;
}

/** Quem precisa de atenção primeiro: vencido mais antigo no topo,
 * depois quem vence antes. */
export function sortSubscriptions<T extends { expiresAt: string }>(subs: T[]): T[] {
  return [...subs].sort((a, b) => (a.expiresAt || '').localeCompare(b.expiresAt || ''));
}

export function validateSubscriptionForm(f: {
  name: string;
  phone: string;
  startedAt: string;
  expiresAt: string;
  username: string;
}): string | null {
  if (!f.name.trim()) return 'Informe o nome do assinante.';
  if (!f.username.trim()) return 'Informe o usuário da conta no painel.';
  if (dayNumber(f.startedAt) === null) return 'Informe a data de início.';
  if (dayNumber(f.expiresAt) === null) return 'Informe a data de vencimento.';
  if (f.expiresAt < f.startedAt) return 'O vencimento não pode ser antes do início.';
  return null;
}

/** Nome do item na venda de renovação (aparece no cupom e no caixa). */
export function renewalItemName(sub: { plan: SubscriptionPlan; username: string }): string {
  return `Assinatura UniTV — Plano ${PLAN_LABELS[sub.plan]} (${sub.username})`;
}

/** Texto pronto do WhatsApp conforme o status. Editável antes de abrir;
 * o envio é sempre da pessoa, nunca automático. */
export function subscriptionWhatsappMessage(
  sub: Subscription,
  customerName: string,
  shopName: string,
  today: string = todayISO(),
): string {
  const st = subscriptionStatus(sub, today);
  const first = (customerName || '').trim().split(/\s+/)[0] || 'tudo bem';
  // Sem parênteses e só o valor em negrito do WhatsApp (02/01/2027).
  const plan = `plano ${PLAN_LABELS[sub.plan].toLowerCase()} de *${brl(sub.price)}*`;
  if (st.state === 'vencido') {
    const quando = st.daysRemaining === -1 ? 'venceu ontem' : `venceu em ${fmtDate(sub.expiresAt)}`;
    return `Olá ${first}! Aqui é da ${shopName}. Sua assinatura UniTV, ${plan}, ${quando}. Quer renovar pra voltar a assistir? É só responder aqui que a gente ativa pra você.`;
  }
  if (st.state === 'vencendo') {
    const when = st.daysRemaining === 0 ? 'hoje' : st.daysRemaining === 1 ? 'amanhã' : `em ${st.daysRemaining} dias`;
    return `Olá ${first}! Aqui é da ${shopName}. Sua assinatura UniTV, ${plan}, vence ${when}, ${fmtDate(sub.expiresAt)}. Quer renovar agora pra não ficar sem? É só responder aqui.`;
  }
  return `Olá ${first}! Aqui é da ${shopName}. Sua assinatura UniTV, ${plan}, está ativa até ${fmtDate(sub.expiresAt)}. Qualquer coisa, chama a gente por aqui.`;
}


// ── Importação da planilha exportada do painel (28/12/2026) ──────────
// A planilha traz uma coluna de senha inicial: ela é IGNORADA sempre —
// nunca lida para o cadastro, nunca gravada. Só entram nome, telefone,
// usuário, validade e criação. Valor/plano são informados na importação
// (a planilha não traz preço).

export interface SubscriptionImportRecord {
  name: string;
  phone: string;
  username: string;
  startedAt: string;
  expiresAt: string;
}

const normHeader = (h: string) =>
  (h || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

function importDate(v: string): string {
  const s = (v || '').trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;
  return '';
}

/** Linhas (cabeçalho + dados) da planilha → registros importáveis.
 * A coluna de senha é descartada pelo nome do cabeçalho. */
export function parseSubscriptionImportRows(rows: string[][]): SubscriptionImportRecord[] {
  if (!rows.length) return [];
  const head = rows[0].map(normHeader);
  const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
  const iUser = col('conta', 'usuario', 'username');
  const iName = col('nome do comprador', 'nome', 'cliente');
  const iPhone = col('telefone do comprador', 'telefone', 'whatsapp');
  const iExp = col('data de validade da conta', 'validade', 'vencimento');
  const iStart = col('data de criacao', 'criacao', 'inicio');
  if (iUser < 0 || iExp < 0) return [];
  const out: SubscriptionImportRecord[] = [];
  for (const r of rows.slice(1)) {
    const username = (r[iUser] || '').trim();
    const expiresAt = importDate(r[iExp] || '');
    if (!username || !expiresAt) continue;
    const started = iStart >= 0 ? importDate(r[iStart] || '') : '';
    out.push({
      name: (iName >= 0 ? r[iName] || '' : '').trim() || username,
      phone: (iPhone >= 0 ? r[iPhone] || '' : '').replace(/\D/g, ''),
      username,
      startedAt: started && started <= expiresAt ? started : expiresAt,
      expiresAt,
    });
  }
  return out;
}

export interface SubscriptionImportResult {
  subscriptions: Subscription[];
  imported: number;
  updated: number;
}

/** Mescla os registros nas assinaturas sem duplicar: casa pelo usuário
 * (atualiza nome/telefone/vencimento). Assinante UniTV NÃO entra nem
 * casa com o cadastro de clientes da assistência — nome e telefone
 * vivem na própria assinatura. Valor é o padrão (R$ 30 mensal).
 * Nada é apagado. */
export function mergeSubscriptionImport(
  current: { subscriptions: Subscription[] },
  records: SubscriptionImportRecord[],
  opts: { nowISO: string; uid: () => string },
): SubscriptionImportResult {
  const subscriptions = current.subscriptions.map((s) => ({ ...s }));
  let imported = 0;
  let updated = 0;
  for (const rec of records) {
    const existing = subscriptions.find(
      (s) => s.username.trim().toLowerCase() === rec.username.toLowerCase(),
    );
    if (existing) {
      existing.name = rec.name;
      if (rec.phone) existing.phone = rec.phone;
      existing.plan = 'mensal';
      existing.price = planPrice('mensal');
      existing.expiresAt = rec.expiresAt;
      if (rec.startedAt < existing.startedAt) existing.startedAt = rec.startedAt;
      updated += 1;
    } else {
      subscriptions.push({
        id: opts.uid(),
        name: rec.name,
        phone: rec.phone,
        plan: 'mensal',
        price: planPrice('mensal'),
        startedAt: rec.startedAt,
        expiresAt: rec.expiresAt,
        username: rec.username,
        createdAt: opts.nowISO,
      });
      imported += 1;
    }
  }
  return { subscriptions, imported, updated };
}

// ── Importação automática UniTV (30/12/2026) ────────────────────────
// O programinha local vigia a pasta Downloads: quando a exportação do
// painel cai lá, ele serve o pacote e o PDV mescla aqui. Regras do
// Dhiego: casa pelo usuário UniTV normalizado, nunca duplica, nunca
// apaga assinatura que sumiu da exportação, nunca mistura com cliente
// da assistência e senha nunca entra. Vencimento MAIOR que o do PDV =
// renovaram só no painel e esqueceram de renovar aqui: marca renovado
// sozinho com origem "veio do painel", SEM venda/caixa. Vencimento
// menor ou igual NÃO regride (exportação velha não desfaz renovação).

/** Usuário UniTV normalizado para casar cadastro: sem espaços nas
 * pontas e sem diferença de maiúsculas. */
export function normalizeUnitvUsername(username: string): string {
  return (username || '').trim().toLowerCase();
}

export interface UnitvRenovadoDoPainel {
  subscriptionId: string;
  username: string;
  name: string;
  phone: string;
  /** Vencimento que estava no PDV e o novo, vindo do painel. */
  vencimentoAnterior: string;
  vencimento: string;
}

export interface UnitvAutoImportResult {
  subscriptions: Subscription[];
  /** Assinantes novos criados a partir da exportação. */
  novos: number;
  /** Assinantes que já existiam e mudaram (nome/telefone/vencimento). */
  atualizados: number;
  /** Registros válidos processados (deduplicados por usuário). */
  total: number;
  /** Renovações só-painel detectadas (vencimento maior): quem chama
   * dispara a confirmação de WhatsApp uma vez por vencimento. */
  renovadosDoPainel: UnitvRenovadoDoPainel[];
}

/**
 * Mescla os registros da exportação automática. Diferente da
 * importação manual da planilha, aqui plano/valor de quem já existe
 * são preservados (só nome/telefone/vencimento atualizam, e só se
 * mudou — reimportar o mesmo arquivo conta zero). Assinante novo
 * entra como mensal no valor padrão (R$ 30), igual à manual.
 */
export function mergeUnitvAutoImport(
  current: { subscriptions: Subscription[] },
  records: SubscriptionImportRecord[],
  opts: { nowISO: string; uid: () => string },
): UnitvAutoImportResult {
  // Mesmo usuário repetido na exportação: vale a última linha.
  const porUsuario = new Map<string, SubscriptionImportRecord>();
  for (const rec of records) {
    const chave = normalizeUnitvUsername(rec.username);
    if (chave && rec.expiresAt) porUsuario.set(chave, rec);
  }

  const subscriptions = current.subscriptions.map((s) => ({ ...s }));
  const porChave = new Map<string, Subscription>();
  for (const s of subscriptions) {
    const chave = normalizeUnitvUsername(s.username);
    if (chave && !porChave.has(chave)) porChave.set(chave, s);
  }

  let novos = 0;
  let atualizados = 0;
  const renovadosDoPainel: UnitvRenovadoDoPainel[] = [];

  for (const rec of porUsuario.values()) {
    const existing = porChave.get(normalizeUnitvUsername(rec.username));
    if (!existing) {
      const criada: Subscription = {
        id: opts.uid(),
        name: rec.name.trim() || rec.username.trim(),
        phone: rec.phone,
        plan: 'mensal',
        price: planPrice('mensal'),
        startedAt: rec.startedAt && rec.startedAt <= rec.expiresAt ? rec.startedAt : rec.expiresAt,
        expiresAt: rec.expiresAt,
        username: rec.username.trim(),
        createdAt: opts.nowISO,
      };
      subscriptions.push(criada);
      porChave.set(normalizeUnitvUsername(criada.username), criada);
      novos += 1;
      continue;
    }

    let mudou = false;
    const nomeNovo = rec.name.trim();
    if (nomeNovo && nomeNovo !== (existing.name || '')) {
      existing.name = nomeNovo;
      mudou = true;
    }
    if (rec.phone && rec.phone !== (existing.phone || '')) {
      existing.phone = rec.phone;
      mudou = true;
    }
    if (rec.expiresAt > existing.expiresAt) {
      // Renovou só no painel: atualiza vencimento/status e registra a
      // origem. Nenhuma venda é gerada — caixa não é tocado.
      const anterior = existing.expiresAt;
      existing.expiresAt = rec.expiresAt;
      if (rec.startedAt && rec.startedAt > existing.startedAt && rec.startedAt <= rec.expiresAt) {
        existing.startedAt = rec.startedAt;
      }
      existing.lastRenewedAt = opts.nowISO;
      existing.lastRenewalSource = 'painel';
      renovadosDoPainel.push({
        subscriptionId: existing.id,
        username: existing.username,
        name: existing.name || nomeNovo || existing.username,
        phone: existing.phone || '',
        vencimentoAnterior: anterior,
        vencimento: rec.expiresAt,
      });
      mudou = true;
    }
    // Vencimento menor/igual: não regride nem marca renovação.
    if (mudou) atualizados += 1;
  }

  return { subscriptions, novos, atualizados, total: porUsuario.size, renovadosDoPainel };
}
