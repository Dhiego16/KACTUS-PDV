// Aviso de WhatsApp ao cliente quando a OS cai no PDV pela
// sincronização do SHOficina já com status (pedido do Dhiego em
// 30/12/2026: "quando cair vir com status de aguardando orçamento
// essas coisas assim já enviasse uma mensagem também pro cliente
// com o número cadastrado"). Lógica pura: quais avisos nascem dos
// eventos do sync (src/shoficina.ts), dedupe, trava anti-spam e
// quando podem sair. O envio em si é a mesma fila dos avisos de OS
// (coleção notifications + programinha no PC da loja, enviador
// oficial único e reivindicação atômica — ver App.tsx).
import type { Customer, Notification, OrderStatus, ServiceOrder, Settings } from './types';
import { buildNotificationMessage, orderTotal, todayISO } from './store';
import { isUnitvSendTime, validWhatsappPhone } from './unitvNotices';
import type { ShofOsEvento } from './shoficina';

/** Janela de recência do aviso (dias civis, incluindo hoje): OS nova
 * só avisa se entrou no SHOficina hoje ou nos últimos 3 dias — cobre
 * fim de semana/feriado com o PC desligado sem disparar para o
 * histórico na primeira sincronização nem em reprocessamento. */
export const SHOF_AVISO_JANELA_DIAS = 3;

/** Teto de avisos por sincronização: acima disso é carga em massa
 * (PC desligado por muito tempo, base trocada), não movimento do
 * dia — nenhum aviso nasce e o motivo fica registrado. */
export const SHOF_AVISO_MAX_POR_SYNC = 20;

/** Status que geram aviso ao cair pelo sync. "Entregue" fica fora:
 * o cliente já retirou o aparelho, e é o status da imensa maioria
 * do histórico sincronizado. */
export const SHOF_AVISO_STATUS: OrderStatus[] = [
  'Recebido', 'Em análise', 'Aguard. aprovação', 'Em reparo', 'Pronto',
];

const STATUS_SLUG: Record<string, string> = {
  'Recebido': 'recebido',
  'Em análise': 'em-analise',
  'Aguard. aprovação': 'aguard-aprovacao',
  'Em reparo': 'em-reparo',
  'Pronto': 'pronto',
  'Entregue': 'entregue',
};
const SLUG_STATUS: Record<string, OrderStatus> = Object.fromEntries(
  Object.entries(STATUS_SLUG).map(([status, slug]) => [slug, status as OrderStatus]),
);

/** Id determinístico OS+status: sincronizar de novo, outro aparelho
 * gerando ao mesmo tempo ou reabrir o PDV nunca duplica o aviso —
 * pendente, enviado ou descartado contam como "já foi". O prefixo
 * também marca a origem (vale a trava de horário comercial) sem
 * precisar de coluna nova no banco. */
export function shofNoticeId(legacyId: string, status: OrderStatus): string {
  return `shof-os-${legacyId}-${STATUS_SLUG[status] || 'status'}`;
}

export function isShofNotice(n: { id: string }): boolean {
  return n.id.startsWith('shof-os-');
}

/** Status do aviso a partir do id (null se não for aviso do sync). */
export function shofNoticeStatus(n: { id: string }): OrderStatus | null {
  if (!isShofNotice(n)) return null;
  const slug = n.id.slice('shof-os-'.length).split('-').slice(1).join('-');
  return SLUG_STATUS[slug] || null;
}

function dayMs(day: string): number {
  const m = (day || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
}

/** Idade em dias civis: 0 = hoje, negativo = data futura. */
function idadeDias(day: string, today: string): number {
  const a = dayMs(day);
  const b = dayMs(today);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.POSITIVE_INFINITY;
  return Math.round((b - a) / 86400000);
}

/** O evento é recente de verdade?
 *  • OS nova: entrada hoje ou nos últimos SHOF_AVISO_JANELA_DIAS.
 *  • Mudança de status: a data da mudança (pronto/saída do pacote)
 *    na mesma janela; sem data de mudança no pacote, vale a OS
 *    ainda aberta e recente (entrada em até 90 dias, o mesmo corte
 *    de OS aberta do sync) — a mudança foi detectada agora pelo
 *    baseline, então ela é de agora, não do histórico. */
function eventoRecente(ev: ShofOsEvento, today: string): boolean {
  if (ev.tipo === 'nova') {
    const idade = idadeDias(ev.entrada, today);
    return idade >= -1 && idade <= SHOF_AVISO_JANELA_DIAS;
  }
  const mudanca = ev.pronto || ev.saida;
  if (mudanca) {
    const idade = idadeDias(mudanca, today);
    return idade >= -1 && idade <= SHOF_AVISO_JANELA_DIAS;
  }
  const idade = idadeDias(ev.entrada, today);
  return idade >= -1 && idade <= 90;
}

export interface ShofNoticeDb {
  customers: Customer[];
  orders: ServiceOrder[];
  notifications: Notification[];
  settings: Settings;
}

export interface ShofNoticePlan {
  avisos: Notification[];
  ignorados: { orderNumber: number; status: OrderStatus; motivo: string }[];
}

/** Orçamento/pronto sem valor lançado: o modelo aprovado fala
 * "ficou em {valor}" / "valor {valor}" — mandar R$ 0,00 confunde o
 * cliente. O aviso nasce segurado (sem telefone, motivo visível na
 * aba Avisos) e é liberado sozinho quando o valor aparecer num
 * sync seguinte (repararAvisosShof). */
function seguradoSemValor(status: OrderStatus, order: ServiceOrder): boolean {
  return (status === 'Aguard. aprovação' || status === 'Pronto') && orderTotal(order) <= 0;
}

const MOTIVO_SEM_VALOR =
  'Segurado: orçamento ainda sem valor no SHOficina — lance o valor lá que o aviso sai sozinho, ou avise o cliente na mão.';
const MOTIVO_SEM_TELEFONE =
  'Segurado: cliente sem telefone válido cadastrado — corrija o cadastro que o aviso sai sozinho.';

/**
 * Avisos que devem nascer dos eventos desta sincronização. Só OS
 * nova recente ou mudança de status recente, só status relevante,
 * um por OS+status para sempre (id determinístico). Sem telefone
 * válido ou sem valor no orçamento, o aviso nasce segurado e
 * visível na aba Avisos — nunca sai assim e nunca trava o sync.
 */
export function planShofNotices(
  db: ShofNoticeDb,
  eventos: ShofOsEvento[],
  today: string = todayISO(),
  nowISO: string = new Date().toISOString(),
): ShofNoticePlan {
  const relevantes = eventos.filter((ev) => SHOF_AVISO_STATUS.includes(ev.status));
  if (relevantes.length > SHOF_AVISO_MAX_POR_SYNC) {
    return {
      avisos: [],
      ignorados: relevantes.map((ev) => ({
        orderNumber: ev.orderNumber,
        status: ev.status,
        motivo: `carga em massa (${relevantes.length} OS de uma vez): nenhum aviso automático gerado`,
      })),
    };
  }
  const existingIds = new Set(db.notifications.map((n) => n.id));
  const avisos: Notification[] = [];
  const ignorados: ShofNoticePlan['ignorados'] = [];
  const vistos = new Set<string>();
  for (const ev of relevantes) {
    const id = shofNoticeId(ev.legacyId, ev.status);
    if (vistos.has(id)) continue;
    vistos.add(id);
    if (existingIds.has(id)) {
      ignorados.push({ orderNumber: ev.orderNumber, status: ev.status, motivo: 'já avisado neste status' });
      continue;
    }
    if (!eventoRecente(ev, today)) {
      ignorados.push({ orderNumber: ev.orderNumber, status: ev.status, motivo: 'OS antiga/histórico: sem aviso' });
      continue;
    }
    const order = db.orders.find((o) => o.id === ev.orderId);
    if (!order || order.status !== ev.status) {
      ignorados.push({ orderNumber: ev.orderNumber, status: ev.status, motivo: 'status não é mais o que vale no PDV' });
      continue;
    }
    const customer = db.customers.find((c) => c.id === order.customerId);
    const message = buildNotificationMessage(db.settings, order, customer?.name || '', ev.status);
    // Aviso manual do mesmo status já pendente/enviado (atendente
    // avisou na mão): não duplica pelo automático.
    const jaManual = db.notifications.some(
      (n) => n.orderId === order.id && n.message === message && n.status !== 'descartado',
    );
    if (jaManual) {
      ignorados.push({ orderNumber: ev.orderNumber, status: ev.status, motivo: 'já existe aviso deste status' });
      continue;
    }
    const semValor = seguradoSemValor(ev.status, order);
    const telefoneOk = !!customer && validWhatsappPhone(customer.phone);
    avisos.push({
      id,
      title: `OS #${order.number} — ${ev.status} (SHOficina)`,
      orderId: order.id,
      orderNumber: order.number,
      phone: telefoneOk && !semValor ? customer!.phone : '',
      message,
      status: 'pendente',
      createdAt: nowISO,
      createdBy: { id: 'shoficina', name: 'Sincronização SHOficina' },
      ...(semValor
        ? { autoError: MOTIVO_SEM_VALOR }
        : !telefoneOk
          ? { autoError: MOTIVO_SEM_TELEFONE }
          : {}),
    });
  }
  return { avisos, ignorados };
}

export interface ShofNoticeRepair {
  id: string;
  phone: string;
  message: string;
}

/** Avisos segurados que já podem sair: o valor do orçamento ou o
 * telefone válido apareceu (sync seguinte ou cadastro corrigido).
 * Devolve a atualização para aplicar; o envio em si segue a fila
 * normal, com horário comercial e enviador oficial. */
export function repararAvisosShof(db: ShofNoticeDb): ShofNoticeRepair[] {
  const out: ShofNoticeRepair[] = [];
  for (const n of db.notifications) {
    if (!isShofNotice(n) || n.status !== 'pendente') continue;
    if (validWhatsappPhone(n.phone) && !n.autoError?.startsWith('Segurado:')) continue;
    const status = shofNoticeStatus(n);
    const order = db.orders.find((o) => o.id === n.orderId);
    if (!status || !order || order.status !== status) continue;
    if (seguradoSemValor(status, order)) continue;
    const customer = db.customers.find((c) => c.id === order.customerId);
    if (!customer || !validWhatsappPhone(customer.phone)) continue;
    out.push({
      id: n.id,
      phone: customer.phone,
      message: buildNotificationMessage(db.settings, order, customer.name, status),
    });
  }
  return out;
}

/** Avisos pendentes do sync que perderam o sentido: a OS mudou de
 * status de novo (o aviso novo assume) ou sumiu do PDV. */
export function staleShofNoticeIds(db: ShofNoticeDb): string[] {
  return db.notifications
    .filter((n) => isShofNotice(n) && n.status === 'pendente')
    .filter((n) => {
      const status = shofNoticeStatus(n);
      const order = db.orders.find((o) => o.id === n.orderId);
      return !status || !order || order.status !== status;
    })
    .map((n) => n.id);
}

/**
 * Um aviso pendente vindo do sync pode sair automaticamente agora?
 * Mesmo horário comercial dos avisos automáticos da loja
 * (seg–sáb, 8h–19h de Brasília): fora dele fica segurado na fila e
 * sai na manhã seguinte. Também exige telefone válido, não estar
 * segurado por falta de valor/telefone e o status continuar sendo
 * o que vale na OS. O enviador oficial e a reivindicação atômica
 * são conferidos no caminho de envio (App.tsx), igual aos demais.
 */
export function shofNoticeSendable(
  n: Notification,
  db: ShofNoticeDb,
  now: Date = new Date(),
): boolean {
  if (!isShofNotice(n) || n.status !== 'pendente') return false;
  if (!validWhatsappPhone(n.phone)) return false;
  if (n.autoError?.startsWith('Segurado:')) return false;
  if (!isUnitvSendTime(now)) return false;
  const status = shofNoticeStatus(n);
  const order = db.orders.find((o) => o.id === n.orderId);
  return !!status && !!order && order.status === status;
}
