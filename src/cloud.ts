// Fachada da camada de nuvem (migração Firestore → Supabase, 30/12/2026).
//
// As telas conhecem só esta interface — a mesma de sempre. Quem executa
// é cloudFirestore.ts (rollback, comportamento provado) ou
// cloudSupabase.ts (tabelas normalizadas + Realtime), escolhido pela
// flag de build VITE_PDV_BACKEND e carregado com import dinâmico (o
// bundle inicial não carrega os dois SDKs).
//
// Regras da flag: sem dual-write (um backend por vez); flag supabase
// sem VITE_SUPABASE_* ou valor desconhecido falha FECHADO com erro
// visível — nunca cai para o outro banco em silêncio. Rollback é
// voltar VITE_PDV_BACKEND (+ PDV_BACKEND no servidor) e redeploy,
// enquanto não houver escrita nova só no Supabase.
import type { DB, OrderPhoto } from './types';
import {
  DataEpochChangedError,
  pdvBackendFromEnv,
  type CloudHandle,
  type CloudStatus,
  type PdvBackend,
} from './cloudSync';
import type { SenderHeartbeat } from './whatsappSender';

export { DataEpochChangedError };
export type { CloudHandle, CloudStatus, PdvBackend };

interface CloudModule {
  loginWithCustomToken(token: string): Promise<void>;
  getIdToken(): Promise<string | null>;
  signOutCloud(): Promise<void>;
  fetchOrderPhotos(orderId: string): Promise<OrderPhoto[] | null>;
  reserveOrderNumber(localValue: number, localEpoch?: number): Promise<number | null>;
  reserveSaleNumber(localValue: number, localEpoch?: number): Promise<number | null>;
  reserveDeviceSaleNumber(localValue: number, localEpoch?: number): Promise<number | null>;
  claimNotification(id: string, pcId: string, nomePc: string, dataEpoch: number): Promise<boolean>;
  heartbeatWhatsappSender(
    hb: { pcId: string; nomePc: string; numero: string | null },
    dataEpoch: number,
  ): Promise<void>;
  registrarBloqueioWhatsapp(
    bloqueado: { pcId: string; nomePc: string },
    dataEpoch: number,
  ): Promise<void>;
  lerHeartbeatWhatsapp(): Promise<SenderHeartbeat | null>;
  initCloud(opts: {
    local: DB;
    onRemote: (db: DB) => void;
    onStatus: (s: CloudStatus, detail?: string) => void;
  }): Promise<CloudHandle | null>;
}

function env(): Record<string, string | undefined> {
  return (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
}

/** Backend escolhido neste build (null = flag inválida/sem env). */
export function pdvBackend(): PdvBackend | null {
  const r = pdvBackendFromEnv(env());
  return 'backend' in r ? r.backend : null;
}

let modulePromise: Promise<CloudModule> | null = null;
function loadModule(): Promise<CloudModule> {
  if (!modulePromise) {
    const r = pdvBackendFromEnv(env());
    if (!('backend' in r)) {
      modulePromise = Promise.reject(new Error(r.error));
    } else if (r.backend === 'supabase') {
      modulePromise = import('./cloudSupabase') as Promise<CloudModule>;
    } else {
      modulePromise = import('./cloudFirestore') as Promise<CloudModule>;
    }
  }
  return modulePromise;
}

/** Entra com o token devolvido por POST /api/login (custom token do
 * Firebase ou JWT da loja no Supabase, conforme a flag). */
export async function loginWithCustomToken(token: string): Promise<void> {
  const m = await loadModule();
  return m.loginWithCustomToken(token);
}

/** Token da sessão para /api/change-pin e /api/reset-data. */
export async function getIdToken(): Promise<string | null> {
  try {
    const m = await loadModule();
    return m.getIdToken();
  } catch {
    return null;
  }
}
export const getAccessToken = getIdToken;

export async function signOutCloud(): Promise<void> {
  try {
    const m = await loadModule();
    return m.signOutCloud();
  } catch {
    // Flag inválida: não há sessão para encerrar.
  }
}

/** Fotos da OS sob demanda (Supabase: order_photos; Firestore: já vêm
 * no documento, devolve null e a tela mantém as que tem). */
export async function fetchOrderPhotos(orderId: string): Promise<OrderPhoto[] | null> {
  try {
    const m = await loadModule();
    return m.fetchOrderPhotos(orderId);
  } catch {
    return null;
  }
}

export async function reserveOrderNumber(localValue: number, localEpoch = 0): Promise<number | null> {
  const m = await loadModule();
  return m.reserveOrderNumber(localValue, localEpoch);
}

export async function reserveSaleNumber(localValue: number, localEpoch = 0): Promise<number | null> {
  const m = await loadModule();
  return m.reserveSaleNumber(localValue, localEpoch);
}

export async function reserveDeviceSaleNumber(localValue: number, localEpoch = 0): Promise<number | null> {
  const m = await loadModule();
  return m.reserveDeviceSaleNumber(localValue, localEpoch);
}

export async function claimNotification(
  id: string,
  pcId: string,
  nomePc: string,
  dataEpoch: number,
): Promise<boolean> {
  try {
    const m = await loadModule();
    return m.claimNotification(id, pcId, nomePc, dataEpoch);
  } catch {
    return false; // fail closed: sem nuvem certa, não envia duplicado
  }
}

export async function heartbeatWhatsappSender(
  hb: { pcId: string; nomePc: string; numero: string | null },
  dataEpoch: number,
): Promise<void> {
  try {
    const m = await loadModule();
    return m.heartbeatWhatsappSender(hb, dataEpoch);
  } catch { /* informativo */ }
}

export async function registrarBloqueioWhatsapp(
  bloqueado: { pcId: string; nomePc: string },
  dataEpoch: number,
): Promise<void> {
  try {
    const m = await loadModule();
    return m.registrarBloqueioWhatsapp(bloqueado, dataEpoch);
  } catch { /* informativo */ }
}

export async function lerHeartbeatWhatsapp(): Promise<SenderHeartbeat | null> {
  try {
    const m = await loadModule();
    return m.lerHeartbeatWhatsapp();
  } catch {
    return null;
  }
}

export async function initCloud(opts: {
  local: DB;
  onRemote: (db: DB) => void;
  onStatus: (s: CloudStatus, detail?: string) => void;
}): Promise<CloudHandle | null> {
  let m: CloudModule;
  try {
    m = await loadModule();
  } catch (e) {
    opts.onStatus('error', e instanceof Error ? e.message : 'Backend de dados não configurado.');
    return null;
  }
  return m.initCloud(opts);
}
