// POST /api/status — { number, phone } → dados públicos da OS.
//
// Devolve SÓ os campos seguros que a tela pública já mostrava: número,
// status, marca/modelo, previsão, diagnóstico, serviço executado, valor
// total, pago e garantia (meses + validade). NUNCA IMEI, senha do aparelho,
// observações internas, nome/telefone do cliente.
// O telefone precisa conferir com o cadastro (mesma regra do cliente).
// Erro único para "OS inexistente" e "telefone não confere", para não
// revelar se o número da OS existe.
//
// Limite simples por IP (20 consultas/minuto por IP, em memória — ver
// _lib/rateLimit.ts para a limitação documentada).
import { getAdmin, type AdminDeps } from './_lib/admin.js';
import { phoneMatches } from './_lib/phone.js';
import { clientIp, readJsonBody, send, type ApiRequest, type ApiResponse } from './_lib/http.js';
import { rateLimited } from './_lib/rateLimit.js';
import { dbErrorMessage } from './_lib/dbError.js';
import { resolveBackend } from './_lib/backend.js';
import {
  getSupabaseDeps,
  sha256Hex,
  SUPABASE_MISSING_ERROR,
  type SupabaseDeps,
} from './_lib/supabase.js';

export const STATUS_RATE_LIMIT = 20;
export const STATUS_RATE_WINDOW_MS = 60 * 1000;
export const STATUS_NOT_FOUND_ERROR = 'OS não encontrada ou telefone não confere.';

export interface PublicOrderStatus {
  number: number;
  status: string;
  deviceBrand: string;
  deviceModel: string;
  expectedDate: string;
  diagnosis: string;
  serviceDone: string;
  total: number;
  paid: boolean;
  warrantyMonths: number;
  warrantyValidUntil: string | null;
  shopPhone: string;
}

function orderTotal(o: {
  laborCost: number;
  parts: { price: number; qty: number }[];
  discount: number;
}): number {
  return Math.max(
    0,
    o.laborCost + o.parts.reduce((s, p) => s + p.price * p.qty, 0) - o.discount,
  );
}

/** Soma meses a uma data ISO (mesma regra do cliente, warrantyEndDate). */
export function addMonthsISO(startISO: string, months: number): string {
  if (!startISO) return '';
  const d = new Date(startISO.length === 10 ? startISO + 'T12:00:00' : startISO);
  d.setMonth(d.getMonth() + Math.max(0, months));
  return d.toISOString().slice(0, 10);
}

export function createStatusHandler(admin: AdminDeps | null) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!admin) {
      send(res, 503, {
        error:
          'Consulta indisponível: o servidor não tem a chave da conta de serviço do Firebase (variável FIREBASE_SERVICE_ACCOUNT).',
      });
      return;
    }
    if (rateLimited(`status:${clientIp(req)}`, STATUS_RATE_LIMIT, STATUS_RATE_WINDOW_MS)) {
      send(res, 429, { error: 'Muitas consultas. Aguarde um instante e tente novamente.' });
      return;
    }
    try {
    const body = readJsonBody(req);
    const rawNumber = body.number;
    const number =
      typeof rawNumber === 'number'
        ? rawNumber
        : typeof rawNumber === 'string' && rawNumber.trim() !== ''
          ? Number(rawNumber)
          : NaN;
    const phone = typeof body.phone === 'string' ? body.phone : '';
    if (!Number.isInteger(number)) {
      send(res, 404, { error: STATUS_NOT_FOUND_ERROR });
      return;
    }

    const snap = await admin.firestore
      .collection('orders')
      .where('number', '==', number)
      .limit(1)
      .get();
    if (snap.empty) {
      send(res, 404, { error: STATUS_NOT_FOUND_ERROR });
      return;
    }
    const order = snap.docs[0].data() as Record<string, unknown>;
    const customerId = typeof order.customerId === 'string' ? order.customerId : '';
    const customerSnap = customerId
      ? await admin.firestore.collection('customers').doc(customerId).get()
      : null;
    const customerPhone =
      customerSnap?.exists && typeof customerSnap.data()?.phone === 'string'
        ? (customerSnap.data() as Record<string, unknown>).phone as string
        : '';
    if (!phoneMatches(customerPhone, phone)) {
      send(res, 404, { error: STATUS_NOT_FOUND_ERROR });
      return;
    }

    const settingsSnap = await admin.firestore.collection('meta').doc('settings').get();
    const settings = (settingsSnap.exists ? settingsSnap.data() : {}) as Record<
      string,
      unknown
    >;
    const warrantyMonths = typeof settings.warrantyMonths === 'number' ? settings.warrantyMonths : 3;
    const shopPhone = typeof settings.phone === 'string' ? settings.phone : '';
    const deliveredAt = typeof order.deliveredAt === 'string' ? order.deliveredAt : '';

    const result: PublicOrderStatus = {
      number,
      status: typeof order.status === 'string' ? order.status : '',
      deviceBrand: typeof order.deviceBrand === 'string' ? order.deviceBrand : '',
      deviceModel: typeof order.deviceModel === 'string' ? order.deviceModel : '',
      expectedDate: typeof order.expectedDate === 'string' ? order.expectedDate : '',
      diagnosis: typeof order.diagnosis === 'string' ? order.diagnosis : '',
      serviceDone: typeof order.serviceDone === 'string' ? order.serviceDone : '',
      total: orderTotal({
        laborCost: typeof order.laborCost === 'number' ? order.laborCost : 0,
        parts: Array.isArray(order.parts) ? (order.parts as { price: number; qty: number }[]) : [],
        discount: typeof order.discount === 'number' ? order.discount : 0,
      }),
      paid: order.paid === true,
      warrantyMonths,
      warrantyValidUntil:
        order.status === 'Entregue' && deliveredAt
          ? addMonthsISO(deliveredAt, warrantyMonths)
          : null,
      shopPhone,
    };
    send(res, 200, result);
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

// ---- Ramo Supabase (PDV_BACKEND=supabase) ----
// Mesma rota/contrato. A consulta roda na RPC public_order_status
// (só service_role; anônimo não chama direto), que devolve só os
// campos seguros e aplica limite no banco: 20/min por IP (hash, nunca
// IP cru) + 30 falhas/hora por número de OS. O limite em memória
// continua como primeira barreira, igual ao ramo Firestore.
export function createSupabaseStatusHandler(deps: SupabaseDeps | null) {
  return async (req: ApiRequest, res: ApiResponse): Promise<void> => {
    if (req.method !== 'POST') {
      send(res, 405, { error: 'Método não permitido.' });
      return;
    }
    if (!deps) {
      send(res, 503, { error: SUPABASE_MISSING_ERROR });
      return;
    }
    if (rateLimited(`status:${clientIp(req)}`, STATUS_RATE_LIMIT, STATUS_RATE_WINDOW_MS)) {
      send(res, 429, { error: 'Muitas consultas. Aguarde um instante e tente novamente.' });
      return;
    }
    try {
      const body = readJsonBody(req);
      const rawNumber = body.number;
      const number =
        typeof rawNumber === 'number'
          ? rawNumber
          : typeof rawNumber === 'string' && rawNumber.trim() !== ''
            ? Number(rawNumber)
            : NaN;
      const phone = typeof body.phone === 'string' ? body.phone : '';
      if (!Number.isInteger(number)) {
        send(res, 404, { error: STATUS_NOT_FOUND_ERROR });
        return;
      }
      const result = (await deps.rpc('public_order_status', {
        p_number: number,
        p_phone: phone,
        p_ip_hash: sha256Hex(clientIp(req)),
      })) as { result?: string; data?: PublicOrderStatus } | null;
      if (result?.result === 'rate_limited') {
        send(res, 429, {
          error: 'Muitas consultas. Aguarde um instante e tente novamente.',
        });
        return;
      }
      if (result?.result !== 'ok' || !result.data) {
        send(res, 404, { error: STATUS_NOT_FOUND_ERROR });
        return;
      }
      // Lista fechada de campos, mesmo que a RPC um dia devolva mais.
      const d = result.data;
      send(res, 200, {
        number: d.number,
        status: d.status,
        deviceBrand: d.deviceBrand,
        deviceModel: d.deviceModel,
        expectedDate: d.expectedDate,
        diagnosis: d.diagnosis,
        serviceDone: d.serviceDone,
        total: typeof d.total === 'number' ? d.total : Number(d.total) || 0,
        paid: d.paid === true,
        warrantyMonths: d.warrantyMonths,
        warrantyValidUntil: d.warrantyValidUntil ?? null,
        shopPhone: d.shopPhone ?? '',
      } satisfies PublicOrderStatus);
    } catch (err) {
      send(res, 503, { error: dbErrorMessage(err) });
    }
  };
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const backend = resolveBackend(req, res);
  if (!backend) return;
  if (backend === 'supabase') {
    return createSupabaseStatusHandler(getSupabaseDeps())(req, res);
  }
  return createStatusHandler(getAdmin())(req, res);
}
