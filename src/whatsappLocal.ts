// WhatsApp automático pelo PC da loja: um programinha local (gateway)
// roda no PC do balcão, pareado com o WhatsApp da loja, e o PDV pede os
// envios para ele em http://127.0.0.1. A configuração (endereço + chave)
// fica só neste aparelho (localStorage) — nunca vai para a nuvem nem
// para o código. Sem gateway no ar, o aviso continua pendente e o
// botão manual segue como reserva.

export interface WhatsappLocalConfig {
  ativo: boolean;
  endereco: string;
  chave: string;
}

const STORAGE_KEY = 'kactus-whatsapp-local';

export function loadWhatsappConfig(): WhatsappLocalConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<WhatsappLocalConfig>;
      return {
        ativo: !!p.ativo,
        endereco: p.endereco || 'http://127.0.0.1:3333',
        chave: p.chave || '',
      };
    }
  } catch { /* configuração ilegível: volta ao padrão desligado */ }
  return { ativo: false, endereco: 'http://127.0.0.1:3333', chave: '' };
}

export function saveWhatsappConfig(cfg: WhatsappLocalConfig): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
}

export interface GatewayStatus {
  conectado: boolean;
  pareado: boolean;
  numero: string | null;
  naFila: number;
  /** Identidade deste PC/programinha (29/12/2026): o Dono designa um
   * PC como enviador oficial e os outros são bloqueados. Ausente em
   * programinha antigo. */
  pcId?: string;
  nomePc?: string;
  /** false = este programinha foi marcado como NÃO oficial e recusa
   * envio. Ausente/true = pode (compatibilidade). */
  oficial?: boolean;
}

/** Chamada ao programinha local com a chave deste aparelho. Reusada
 * pelo WhatsApp, pelas impressoras e pela sincronização do SHOficina
 * (src/shoficinaSync.ts) — mesmo programa, mesmo endereço, mesma chave. */
export async function chamar(
  cfg: WhatsappLocalConfig,
  rota: string,
  init?: RequestInit,
  timeoutMs = 8000,
): Promise<Response> {
  const base = cfg.endereco.replace(/\/+$/, '');
  return fetch(base + rota, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'X-Chave': cfg.chave, ...(init?.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export async function gatewayStatus(cfg: WhatsappLocalConfig): Promise<GatewayStatus> {
  const res = await chamar(cfg, '/status');
  if (res.status === 401) throw new Error('Chave incorreta. Confira a chave no arquivo config.json do programa no PC.');
  if (!res.ok) throw new Error('O programa do PC respondeu com erro.');
  return (await res.json()) as GatewayStatus;
}

export type EstadoEnvio = 'fila' | 'enviado' | 'erro';

/** Manda o aviso para a fila do gateway. O id é o do aviso: repetir a
 * chamada com o mesmo id não duplica o envio (o gateway reconhece). */
export async function gatewayEnviar(
  cfg: WhatsappLocalConfig,
  aviso: { id: string; phone: string; message: string; remetenteId?: string },
): Promise<EstadoEnvio> {
  const res = await chamar(cfg, '/enviar', {
    method: 'POST',
    body: JSON.stringify({
      id: aviso.id, telefone: aviso.phone, mensagem: aviso.message,
      remetenteId: aviso.remetenteId || undefined,
    }),
  });
  if (res.status === 401) throw new Error('Chave incorreta.');
  if (res.status === 403) throw new Error('Este PC não é o enviador oficial do WhatsApp. Nada foi enviado.');
  if (!res.ok) throw new Error('O programa do PC recusou o aviso.');
  const data = (await res.json()) as { estado: EstadoEnvio };
  return data.estado;
}

export async function gatewayEstadoEnvio(cfg: WhatsappLocalConfig, id: string): Promise<EstadoEnvio | null> {
  const res = await chamar(cfg, `/envio?id=${encodeURIComponent(id)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('O programa do PC respondeu com erro.');
  const data = (await res.json()) as { estado: EstadoEnvio };
  return data.estado;
}

/** Marca/desmarca este programinha como enviador oficial. O PDV
 * sincroniza isso com a designação do Dono: PC que não é o oficial
 * passa a recusar envio no próprio programa, não só na tela. */
export async function gatewayDefinirOficial(cfg: WhatsappLocalConfig, oficial: boolean): Promise<void> {
  const res = await chamar(cfg, '/enviador-oficial', {
    method: 'POST',
    body: JSON.stringify({ oficial }),
  });
  if (!res.ok) throw new Error('O programa do PC não aceitou a marcação de enviador.');
}

/** Só tenta automático: aviso pendente, com telefone, e ainda não
 * marcado como enviado pelo gateway. */
export function deveEnviarAutomatico(n: {
  status: string;
  phone: string;
  sentVia?: string;
}): boolean {
  return n.status === 'pendente' && !!n.phone && n.sentVia !== 'automatico';
}
