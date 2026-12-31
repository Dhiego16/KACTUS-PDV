// Chave de acesso do Dono (Face ID / Windows Hello / QR do iPhone).
// PIN continua reserva. Nada de segredo fica neste aparelho: quem
// guarda a chave privada é o iPhone/Windows; o servidor só tem a pública.
import { startAuthentication, startRegistration, browserSupportsWebAuthn } from '@simplewebauthn/browser';
import { getIdToken } from './cloud';

export function passkeySupported(): boolean {
  try { return browserSupportsWebAuthn(); } catch { return false; }
}

async function call(body: Record<string, unknown>, auth = false) {
  const token = auth ? await getIdToken() : null;
  const res = await fetch('/api/passkey', {
    method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { ok: res.ok, status: res.status, data };
}

export interface PasskeyLoginResult {
  token: string; expiresAt: string; mustChangePin: boolean;
  user: { id: string; name: string; role: string };
}

/** Entrar como Dono confirmando no aparelho. Lança Error com texto claro. */
export async function loginWithPasskey(): Promise<PasskeyLoginResult> {
  if (!passkeySupported()) throw new Error('Este navegador não suporta chave de acesso. Entre com o PIN.');
  const opt = await call({ action: 'loginOptions' });
  if (!opt.ok) throw new Error(String(opt.data.error || 'Não foi possível iniciar o Face ID. Entre com o PIN.'));
  let response;
  try {
    response = await startAuthentication({ optionsJSON: opt.data.options });
  } catch {
    throw new Error('PIN certo, mas a confirmação no aparelho não concluiu. No PC, escaneie o QR com o iPhone quando a janela da chave aparecer; se ela não aparecer no programa instalado, abra o PDV no Chrome/Edge deste PC, entre como Dono e cadastre o Windows Hello em Dados da loja > Face ID do Dono.');
  }
  const ver = await call({ action: 'loginVerify', response, challengeId: opt.data.challengeId });
  if (!ver.ok || !ver.data.token) throw new Error(String(ver.data.error || 'Não foi possível entrar com Face ID. Entre com o PIN.'));
  return ver.data as PasskeyLoginResult;
}

/** Cadastrar este aparelho (logado como Dono). */
export async function registerPasskey(name: string): Promise<void> {
  if (!passkeySupported()) throw new Error('Este navegador não suporta chave de acesso.');
  const opt = await call({ action: 'registerOptions' }, true);
  if (!opt.ok) throw new Error(String(opt.data.error || 'Não foi possível iniciar o cadastro.'));
  let response;
  try {
    response = await startRegistration({ optionsJSON: opt.data.options });
  } catch {
    throw new Error('Cadastro cancelado ou aparelho já cadastrado. Se já cadastrou neste aparelho, entre com o PIN que ele pede o Face ID sozinho na primeira vez.');
  }
  const ver = await call({ action: 'registerVerify', response, name, challengeId: opt.data.challengeId }, true);
  if (!ver.ok) throw new Error(String(ver.data.error || 'Não foi possível cadastrar esta chave.'));
}

export interface PasskeyInfo { id: string; name: string; deviceType: string; backedUp: boolean; createdAt: string; lastUsedAt: string | null }
export async function listPasskeys(): Promise<PasskeyInfo[]> {
  const r = await call({ action: 'list' }, true);
  if (!r.ok) throw new Error(String(r.data.error || 'Não foi possível listar as chaves.'));
  return (r.data.credentials ?? []) as PasskeyInfo[];
}
export async function revokePasskey(id: string): Promise<void> {
  const r = await call({ action: 'revoke', credentialId: id }, true);
  if (!r.ok) throw new Error(String(r.data.error || 'Não foi possível revogar.'));
}
export interface PasskeyAttempt { kind: string; ip: string; created_at: string }
export async function listPasskeyAttempts(): Promise<PasskeyAttempt[]> {
  const r = await call({ action: 'attempts' }, true);
  return r.ok ? ((r.data.attempts ?? []) as PasskeyAttempt[]) : [];
}
export async function revokeOwnerSessions(): Promise<void> {
  const r = await call({ action: 'revokeSessions' }, true);
  if (!r.ok) throw new Error(String(r.data.error || 'Não foi possível encerrar as sessões.'));
}

/** Confirmação extra do Dono para ação sensível (financeiro/fiscal/certificado).
 * Sem chave cadastrada, devolve false sem travar quem ainda usa só PIN. */
export async function confirmOwnerPasskey(): Promise<'ok' | 'none' | 'cancelled'> {
  if (!passkeySupported()) return 'none';
  const opt = await call({ action: 'stepupOptions' }, true);
  if (!opt.ok) return 'none';
  try {
    const response = await startAuthentication({ optionsJSON: opt.data.options });
    const ver = await call({ action: 'stepupVerify', response, challengeId: opt.data.challengeId }, true);
    return ver.ok ? 'ok' : 'cancelled';
  } catch { return 'cancelled'; }
}
