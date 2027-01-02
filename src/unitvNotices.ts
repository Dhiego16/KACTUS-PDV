// Avisos automáticos do UniTV pelo WhatsApp da loja (29/12/2026).
// Lógica pura: quais avisos nascem, dedupe por ciclo e quando podem
// sair. O envio em si usa a mesma fila dos avisos de OS (coleção
// notifications + programa local no PC da loja, ver whatsappLocal.ts).
// Nunca entra usuário/senha da conta UniTV na mensagem.
import type { Customer, Notification, Settings, Subscription } from './types';
import { PLAN_LABELS, planPrice, subscriptionStatus } from './subscriptions';
import { brl, fmtDate, todayISO } from './store';

export type UnitvStage = 'vencendo' | 'hoje' | 'vencido';

const STAGE_ORDER: UnitvStage[] = ['vencendo', 'hoje', 'vencido'];

/** Horário comercial do disparo automático: seg–sáb, 8h–19h (Brasília).
 * Fora disso o aviso fica pendente e sai na manhã seguinte. */
export const UNITV_SEND_START_HOUR = 8;
export const UNITV_SEND_END_HOUR = 19;

/** Retenção do aviso já nascido e não enviado (decisão de 29/12/2026):
 * se o PC da loja ficar desligado no feriado (31/12 e 01/01), o aviso
 * gerado na janela exata fica segurado na fila e sai quando o programa
 * local voltar, em horário comercial, por até 4 dias depois do dia em
 * que nasceu. Passou disso, descarta — aviso velho demais não sai.
 * O nascimento continua só na janela exata (-1/0/+3): segurar a
 * entrega não reabre a enxurrada retroativa. */
export const UNITV_HOLD_DAYS = 4;

/** Telefone brasileiro discável: DDD + 8 ou 9 dígitos (com ou sem 55). */
export function validWhatsappPhone(phone: string): boolean {
  let digits = (phone || '').replace(/\D/g, '');
  if (digits.startsWith('55') && digits.length > 11) digits = digits.slice(2);
  if (digits.length !== 10 && digits.length !== 11) return false;
  if (digits[0] === '0') return false;
  // Celular com nono dígito começa com 9; fixo de 8 dígitos, 2–5.
  return digits.length === 11 ? digits[2] === '9' : digits[2] >= '2' && digits[2] <= '5';
}

/**
 * Etapa do aviso para os dias restantes, em dia civil exato
 * (America/Sao_Paulo, via todayISO): só vence em exatamente 3 dias,
 * vence hoje ou venceu há exatamente 1 dia. Sem tolerância de
 * atraso: janela que passou não nasce atrasada — nem na estreia do
 * recurso, nem depois de o PC ficar desligado por vários dias
 * (correção de 29/12/2026: a tolerância antiga de 1–3 dias gerou
 * aviso para vencido há 3 dias).
 */
export function unitvStageForDays(daysRemaining: number): UnitvStage | null {
  if (daysRemaining === 3) return 'vencendo';
  if (daysRemaining === 0) return 'hoje';
  if (daysRemaining === -1) return 'vencido';
  return null;
}

/** Id determinístico: mesmo assinante + mesmo ciclo + mesma etapa =
 * mesmo aviso em qualquer aparelho, então dois PCs gerando ao mesmo
 * tempo não duplicam (a nuvem guarda um documento só) e reabrir o
 * PDV nunca recria aviso já enviado/descartado. Renovou = ciclo novo
 * = ids novos. */
export function unitvNoticeId(sub: { id: string; expiresAt: string }, stage: UnitvStage): string {
  return `unitv-${sub.id}-${sub.expiresAt.slice(0, 10)}-${stage}`;
}

/** Dia em que o aviso nasceu, derivado do ciclo+etapa (vencendo =
 * 3 dias antes do vencimento, hoje = no vencimento, vencido = 1 dia
 * depois). Derivar em vez de ler createdAt evita fuso/hora da geração. */
function unitvNoticeBirthDay(cycleExpiresAt: string, stage: UnitvStage): string {
  const offset = stage === 'vencendo' ? -3 : stage === 'vencido' ? 1 : 0;
  const d = new Date(cycleExpiresAt.slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

/** Idade do aviso em dias civis: 0 no dia em que nasceu. */
export function unitvNoticeAgeDays(
  n: { cycleExpiresAt?: string; unitvStage?: UnitvStage },
  today: string = todayISO(),
): number {
  if (!n.cycleExpiresAt || !n.unitvStage) return Number.POSITIVE_INFINITY;
  const birth = unitvNoticeBirthDay(n.cycleExpiresAt, n.unitvStage);
  const ms = Date.parse(today + 'T12:00:00Z') - Date.parse(birth + 'T12:00:00Z');
  return Math.round(ms / 86400000);
}

/** Frase do vencimento no tempo certo (pedidos do Dhiego em
 * 02/01/2027, caso Carlos): ontem = "venceu ontem"; hoje = "vence
 * hoje"; amanhã = "vence amanhã"; demais datas = "venceu em
 * DD/MM/AAAA" ou "vence em DD/MM/AAAA". */
export function unitvVencimentoPhrase(expiresAt: string, today: string = todayISO()): string {
  const exp = expiresAt.slice(0, 10);
  const data = fmtDate(expiresAt);
  const dias = Math.round(
    (Date.parse(exp + 'T12:00:00Z') - Date.parse(today + 'T12:00:00Z')) / 86400000,
  );
  if (dias === -1) return 'venceu ontem';
  if (dias === 0) return 'vence hoje';
  if (dias === 1) return 'vence amanhã';
  return dias > 0 ? `vence em ${data}` : `venceu em ${data}`;
}

/** Modelos editáveis das mensagens automáticas do UniTV (pedido do
 * Dhiego em 02/01/2027): o Dono edita na aba "Mensagens UniTV" e os
 * modelos salvos moram em settings.templates (sincroniza entre
 * aparelhos, offline usa o cache). Variáveis: {nome} {plano}
 * {valor} {vencimento} (frase no tempo certo) {data} {loja}.
 * Usuário/senha nunca entram, nem se ele digitar a variável. */
export const UNITV_TEMPLATE_VARS = ['nome', 'plano', 'valor', 'vencimento', 'data', 'loja'] as const;

export function unitvTemplateKey(stage: UnitvStage): string {
  return `unitv:${stage}`;
}

export const DEFAULT_UNITV_TEMPLATES: Record<UnitvStage, string> = {
  vencendo:
    'Olá {nome}! Aqui é da {loja}. Sua assinatura UniTV, plano {plano} de *{valor}*, {vencimento}. Quer renovar pra não ficar sem? É só responder aqui que a gente ativa pra você.',
  hoje:
    'Olá {nome}! Aqui é da {loja}. Sua assinatura UniTV, plano {plano} de *{valor}*, {vencimento}. Quer renovar pra não ficar sem? É só responder aqui que a gente ativa pra você.',
  vencido:
    'Olá {nome}! Aqui é da {loja}. Sua assinatura UniTV, plano {plano} de *{valor}*, {vencimento}. Quer renovar pra voltar a assistir? É só responder aqui que a gente ativa pra você.',
};

export const UNITV_STAGE_LABELS: Record<UnitvStage, string> = {
  vencendo: 'Vencendo (3 dias antes)',
  hoje: 'Vence hoje',
  vencido: 'Vencido (1 dia depois)',
};

/** Erro legível do modelo, ou null se está válido. */
export function unitvTemplateError(template: string): string | null {
  const text = (template || '').trim();
  if (!text) return 'A mensagem não pode ficar vazia.';
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) {
    const v = m[1].trim().toLowerCase();
    if (['usuario', 'usuário', 'senha', 'login'].includes(v)) {
      return 'Usuário e senha nunca vão na mensagem. Tire essa variável.';
    }
    if (!(UNITV_TEMPLATE_VARS as readonly string[]).includes(v)) {
      return `Variável desconhecida: {${m[1]}}. Use só ${UNITV_TEMPLATE_VARS.map((x) => `{${x}}`).join(' ')}.`;
    }
  }
  return null;
}

export interface UnitvTemplateData {
  nome: string;
  plano: string;
  valor: string;
  vencimento: string;
  data: string;
  loja: string;
}

export function renderUnitvTemplate(template: string, data: UnitvTemplateData): string {
  return template.replace(/\{([^{}]*)\}/g, (whole, raw: string) => {
    const v = raw.trim().toLowerCase() as keyof UnitvTemplateData;
    return v in data ? data[v] : whole;
  });
}

/** Modelo salvo válido para a etapa, ou o padrão. */
export function unitvTemplateFor(
  templates: Record<string, string> | undefined, stage: UnitvStage,
): string {
  const saved = templates?.[unitvTemplateKey(stage)];
  return saved && !unitvTemplateError(saved) ? saved : DEFAULT_UNITV_TEMPLATES[stage];
}

function unitvNoticeMessage(
  s: Subscription, name: string, shopName: string, today: string = todayISO(),
  stage: UnitvStage = 'vencendo', templates?: Record<string, string>,
): string {
  const first = (name || '').trim().split(/\s+/)[0] || 'tudo bem';
  const price = s.price > 0 ? s.price : planPrice(s.plan);
  return renderUnitvTemplate(unitvTemplateFor(templates, stage), {
    nome: first,
    plano: PLAN_LABELS[s.plan].toLowerCase(),
    valor: brl(price),
    vencimento: unitvVencimentoPhrase(s.expiresAt, today),
    data: fmtDate(s.expiresAt),
    loja: shopName,
  });
}

/** Prévia da aba de modelos: exemplo real (assinante) ou fictício. */
export function unitvTemplatePreview(
  template: string, stage: UnitvStage, shopName: string,
  exemplo?: { name: string; plan: Subscription['plan']; price: number },
  today: string = todayISO(),
): string {
  const offset = stage === 'vencendo' ? 3 : stage === 'vencido' ? -1 : 0;
  const d = new Date(today + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + offset);
  const expiresAt = d.toISOString().slice(0, 10);
  const s = {
    plan: exemplo?.plan || 'mensal',
    price: exemplo?.price || 0,
    expiresAt,
  } as Subscription;
  return renderUnitvTemplate(template, {
    nome: (exemplo?.name || 'Maria').trim().split(/\s+/)[0],
    plano: PLAN_LABELS[s.plan].toLowerCase(),
    valor: brl(s.price > 0 ? s.price : planPrice(s.plan)),
    vencimento: unitvVencimentoPhrase(expiresAt, today),
    data: fmtDate(expiresAt),
    loja: shopName,
  });
}

/** Aviso pendente segurado (feriado/PC desligado) pode atravessar o
 * vencimento com o texto no tempo errado. Reescreve só a frase do
 * vencimento dos pendentes para o tempo de hoje, preservando o
 * resto do texto (inclusive edição manual). Retorna só os que
 * mudaram. */
export function refreshUnitvNoticeMessages(
  db: UnitvDb, today: string = todayISO(),
): Array<{ id: string; message: string }> {
  const out: Array<{ id: string; message: string }> = [];
  for (const n of db.notifications) {
    if (n.kind !== 'unitv' || n.status !== 'pendente' || !n.cycleExpiresAt) continue;
    const data = fmtDate(n.cycleExpiresAt).replace(/\//g, '\\/');
    const re = new RegExp(
      `(?:tem vencimento em|vence em|venceu em) ${data}`
      + `|vence hoje(?:[ ,]+\\(?${data}\\)?)?|vence amanhã|venceu ontem`,
    );
    let message = n.message.replace(re, unitvVencimentoPhrase(n.cycleExpiresAt, today));
    // Modelo antigo com plano/valor entre parênteses: tira os
    // parênteses e deixa só o valor em negrito (02/01/2027).
    message = message.replace(
      /UniTV \(plano (\S+) \((R\$\s[^)]+)\)\)/g,
      'UniTV, plano $1 de *$2*,',
    );
    if (message !== n.message) out.push({ id: n.id, message });
  }
  return out;
}

export function unitvNoticesEnabled(settings: Settings): boolean {
  return settings.unitvWhatsappAuto !== false;
}

interface UnitvDb {
  subscriptions: Subscription[];
  notifications: Notification[];
  customers: Customer[];
  settings: Settings;
}

function namePhoneOf(db: UnitvDb, s: Subscription): { name: string; phone: string } {
  const legacy = s.customerId ? db.customers.find((c) => c.id === s.customerId) : undefined;
  return {
    name: s.name || legacy?.name || '',
    phone: s.phone || legacy?.phone || '',
  };
}

/**
 * Avisos do UniTV que devem nascer agora. Só a etapa atual de cada
 * assinante (nunca duas etapas no mesmo dia por atraso), só com
 * telefone válido e só se aquela etapa ainda não existe neste ciclo
 * (pendente, enviada ou descartada contam como "já foi").
 */
export function planUnitvNotices(
  db: UnitvDb,
  today: string = todayISO(),
  nowISO: string = new Date().toISOString(),
): Notification[] {
  if (!unitvNoticesEnabled(db.settings)) return [];
  const existing = new Set(db.notifications.map((n) => n.id));
  const out: Notification[] = [];
  for (const s of db.subscriptions) {
    const { daysRemaining } = subscriptionStatus(s, today);
    const stage = unitvStageForDays(daysRemaining);
    if (!stage) continue;
    const id = unitvNoticeId(s, stage);
    if (existing.has(id)) continue;
    // Etapa posterior já existe neste ciclo: a anterior perdeu a vez.
    const later = STAGE_ORDER.slice(STAGE_ORDER.indexOf(stage) + 1);
    if (later.some((st) => existing.has(unitvNoticeId(s, st)))) continue;
    const { name, phone } = namePhoneOf(db, s);
    if (!validWhatsappPhone(phone)) continue;
    out.push({
      id,
      kind: 'unitv',
      subscriptionId: s.id,
      unitvStage: stage,
      cycleExpiresAt: s.expiresAt.slice(0, 10),
      title: name ? `UniTV — ${name}` : 'UniTV',
      orderId: '',
      orderNumber: 0,
      phone,
      message: unitvNoticeMessage(s, name, db.settings.shopName, today, stage, db.settings.templates),
      status: 'pendente',
      createdAt: nowISO,
    });
  }
  return out;
}

/** Avisos pendentes do UniTV que perderam o sentido: assinante
 * renovou, vencimento mudou, assinatura saiu, etapa posterior do
 * mesmo ciclo já existe (ela assume) ou a retenção de
 * UNITV_HOLD_DAYS passou. Dentro da retenção, pendente NÃO é
 * descartado ao virar o dia: fica segurado (feriado/PC desligado)
 * e sai quando o programa local voltar. */
export function staleUnitvNoticeIds(db: UnitvDb, today: string = todayISO()): string[] {
  const byId = new Map(db.subscriptions.map((s) => [s.id, s]));
  const existing = new Set(db.notifications.map((n) => n.id));
  return db.notifications
    .filter((n) => n.kind === 'unitv' && n.status === 'pendente')
    .filter((n) => {
      const s = n.subscriptionId ? byId.get(n.subscriptionId) : undefined;
      if (!s || s.expiresAt.slice(0, 10) !== n.cycleExpiresAt) return true;
      const age = unitvNoticeAgeDays(n, today);
      if (age < 0 || age > UNITV_HOLD_DAYS) return true;
      const later = STAGE_ORDER.slice(STAGE_ORDER.indexOf(n.unitvStage as UnitvStage) + 1);
      return later.some((st) => existing.has(unitvNoticeId(s, st)));
    })
    .map((n) => n.id);
}

/** Fechamentos da loja (feriado/recesso) em horário de Brasília,
 * formato 'AAAA-MM-DDTHH:MM'. Dentro do período nenhum aviso
 * automático sai — fica segurado na fila, sem perder, e sai na
 * reabertura. Aviso manual pelo botão não é afetado.
 * 31/12/2026 fechou às 17h, 01/01/2027 feriado fechado, volta
 * sábado 02/01/2027 às 8h (aviso do Dhiego em 31/12/2026). */
export const STORE_CLOSED_PERIODS: Array<{ from: string; to: string }> = [
  { from: '2026-12-31T17:00', to: '2027-01-02T08:00' },
];

/** Agora a loja está em fechamento (feriado/recesso)? */
export function isStoreClosed(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const local = `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
  return STORE_CLOSED_PERIODS.some((p) => local >= p.from && local < p.to);
}

/**
 * Fechamento da loja segura este aviso automático? Em produção segura
 * TODOS (sai na reabertura). Exceção só da cópia de TESTE
 * (VITE_PDV_TESTE=1 no build dela): aviso de OS sai mesmo no feriado,
 * para o Dhiego provar o envio automático no notebook com o WhatsApp
 * pessoal dele. UniTV/SHOficina continuam segurados também no teste —
 * a base de teste tem assinante real importado e nada pode sair para
 * cliente de verdade pelo número pessoal.
 */
export function closureHoldsAutoNotice(
  n: { id: string; kind?: string; reminderType?: string },
  testEnv: boolean,
  now: Date = new Date(),
): boolean {
  if (!isStoreClosed(now)) return false;
  // Aviso de OS nasce SEM kind (ausente = OS, ver types.ts; a leitura
  // da nuvem só preenche kind para UniTV). Olhar só kind === 'os'
  // segurava o aviso de OS também no teste (relato 01/01/2027 16h16:
  // reabriu o programinha, mudou a OS e nada saiu). SHOficina também
  // não tem kind — identifica pelo prefixo do id — e lembrete manual
  // (OS parada/conta a receber) segue segurado: só o aviso de status
  // da OS lançado no PDV sai no teste.
  const avisoOsDoPdv = n.kind !== 'unitv' && !n.id.startsWith('shof-os-') && !n.reminderType;
  return !(testEnv && avisoOsDoPdv);
}

/** Agora é horário comercial em Brasília? (seg–sáb, 8h–19h,
 * fora de fechamento da loja) */
export function isUnitvSendTime(now: Date = new Date()): boolean {
  if (isStoreClosed(now)) return false;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo',
    weekday: 'short',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const weekday = parts.find((p) => p.type === 'weekday')?.value || '';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || '0');
  if (weekday === 'Sun') return false;
  return hour >= UNITV_SEND_START_HOUR && hour < UNITV_SEND_END_HOUR;
}

/**
 * Um aviso pendente do UniTV pode sair automaticamente agora?
 * Exige recurso ligado, horário comercial, ciclo ainda atual e
 * idade dentro da retenção: aviso segurado no feriado sai na volta
 * do PC, mas passou de UNITV_HOLD_DAYS não sai mais. Etapa
 * posterior do mesmo ciclo assume e segura a anterior.
 */
export function unitvNoticeSendable(
  n: Notification,
  db: UnitvDb,
  today: string = todayISO(),
  now: Date = new Date(),
): boolean {
  if (n.kind !== 'unitv' || n.status !== 'pendente' || !validWhatsappPhone(n.phone)) return false;
  if (!unitvNoticesEnabled(db.settings) || !isUnitvSendTime(now)) return false;
  const s = db.subscriptions.find((x) => x.id === n.subscriptionId);
  if (!s || s.expiresAt.slice(0, 10) !== n.cycleExpiresAt) return false;
  const age = unitvNoticeAgeDays(n, today);
  if (age < 0 || age > UNITV_HOLD_DAYS) return false;
  const existing = new Set(db.notifications.map((x) => x.id));
  const later = STAGE_ORDER.slice(STAGE_ORDER.indexOf(n.unitvStage as UnitvStage) + 1);
  return !later.some((st) => existing.has(unitvNoticeId(s, st)));
}

export function unitvNoticeCounts(notifications: Notification[]): {
  pendentes: number;
  enviados: number;
} {
  let pendentes = 0;
  let enviados = 0;
  for (const n of notifications) {
    if (n.kind !== 'unitv') continue;
    if (n.status === 'pendente') pendentes += 1;
    else if (n.status === 'enviado') enviados += 1;
  }
  return { pendentes, enviados };
}
