// Avisos automáticos do UniTV pelo WhatsApp da loja (29/12/2026).
// Lógica pura: quais avisos nascem, dedupe por ciclo e quando podem
// sair. O envio em si usa a mesma fila dos avisos de OS (coleção
// notifications + programa local no PC da loja, ver whatsappLocal.ts).
// Nunca entra usuário/senha da conta UniTV na mensagem.
import type { Customer, Notification, Settings, Subscription } from './types';
import { planPrice, subscriptionStatus, subscriptionWhatsappMessage } from './subscriptions';
import { todayISO } from './store';

export type UnitvStage = 'vencendo' | 'hoje' | 'vencido';

const STAGE_ORDER: UnitvStage[] = ['vencendo', 'hoje', 'vencido'];

/** Horário comercial do disparo automático: seg–sáb, 8h–19h (Brasília).
 * Fora disso o aviso fica pendente e sai na manhã seguinte. */
export const UNITV_SEND_START_HOUR = 8;
export const UNITV_SEND_END_HOUR = 19;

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
    const priced = { ...s, price: s.price > 0 ? s.price : planPrice(s.plan) };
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
      message: subscriptionWhatsappMessage(priced, name, db.settings.shopName, today),
      status: 'pendente',
      createdAt: nowISO,
    });
  }
  return out;
}

/** Avisos pendentes do UniTV que perderam o sentido (assinante
 * renovou, vencimento mudou, assinatura saiu ou o dia exato da etapa
 * já passou): descartar em vez de mandar cobrança de um ciclo que
 * já não existe ou aviso atrasado fora da janela. */
export function staleUnitvNoticeIds(db: UnitvDb, today: string = todayISO()): string[] {
  const byId = new Map(db.subscriptions.map((s) => [s.id, s]));
  return db.notifications
    .filter((n) => n.kind === 'unitv' && n.status === 'pendente')
    .filter((n) => {
      const s = n.subscriptionId ? byId.get(n.subscriptionId) : undefined;
      if (!s || s.expiresAt.slice(0, 10) !== n.cycleExpiresAt) return true;
      const { daysRemaining } = subscriptionStatus(s, today);
      return unitvStageForDays(daysRemaining) !== n.unitvStage;
    })
    .map((n) => n.id);
}

/** Agora é horário comercial em Brasília? (seg–sáb, 8h–19h) */
export function isUnitvSendTime(now: Date = new Date()): boolean {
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
 * vencimento ainda dentro da janela (aviso velho não sai atrasado).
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
  const { daysRemaining } = subscriptionStatus(s, today);
  return unitvStageForDays(daysRemaining) === n.unitvStage;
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
