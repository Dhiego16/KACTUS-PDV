// Sessão local deste aparelho (auditoria 30/12/2026: refresh na
// abertura, entrada offline com cache, logout limpando o cache).
//
// O marcador guarda SÓ quem entrou por último neste aparelho
// (id/nome/papel + se precisa trocar a senha) — nunca PIN, nunca
// token. Ele serve para: (1) entrada offline com o cache quando já
// houve login neste aparelho e a rede caiu; (2) saber que há sessão
// para tentar o refresh na abertura. A sessão de verdade é o cookie
// HttpOnly de renovação + JWT em memória; marcador sozinho, com
// internet, não entra sem o refresh conferir no servidor.
import type { User } from './types';

export const SESSION_MARKER_KEY = 'kactus-pdv-session-v1';

/** Chaves de cache de DADOS do PDV neste aparelho (logout apaga).
 * Configuração do aparelho (programinha do WhatsApp, impressora
 * automática) NÃO é cache de dados e fica — apagar obrigaria a
 * reconfigurar o PC da loja a cada saída. */
export const PDV_CACHE_KEYS = [
  'kactus-pdv-db-v1',
  'kactus-pdv-db-v1-saved-at',
  'kactus-pdv-outbox-v1',
  'kactus-pdv-outbox-v1:supabase',
  'kactus-pdv-sync-v1:supabase',
  'kactus-pdv-toast-seen-v1',
  'kactus-unitv-renovacao-avisos',
  SESSION_MARKER_KEY,
] as const;

export interface SessionMarker {
  user: User;
  mustChangePin: boolean;
  savedAt: number;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function saveSessionMarker(
  user: User,
  mustChangePin: boolean,
  storage: StorageLike | null = defaultStorage(),
): void {
  try {
    storage?.setItem(
      SESSION_MARKER_KEY,
      JSON.stringify({ user, mustChangePin, savedAt: Date.now() } satisfies SessionMarker),
    );
  } catch { /* sem storage: só não entra offline */ }
}

export function loadSessionMarker(
  storage: StorageLike | null = defaultStorage(),
): SessionMarker | null {
  try {
    const raw = storage?.getItem(SESSION_MARKER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionMarker>;
    const u = parsed.user as Partial<User> | undefined;
    if (!u || typeof u.id !== 'string' || typeof u.name !== 'string' ||
        typeof u.role !== 'string') return null;
    return {
      user: { id: u.id, name: u.name, role: u.role as User['role'] },
      mustChangePin: parsed.mustChangePin === true,
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
    };
  } catch {
    return null;
  }
}

/** Há alterações locais ainda não sincronizadas na fila offline? */
export function hasPendingOutbox(
  storage: StorageLike | null = defaultStorage(),
): boolean {
  try {
    const raw = storage?.getItem('kactus-pdv-outbox-v1:supabase');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { diffs?: unknown[] };
    return Array.isArray(parsed.diffs) && parsed.diffs.length > 0;
  } catch {
    return false;
  }
}

/** Apaga o cache de dados do PDV deste aparelho (só as chaves do PDV). */
export function clearPdvLocalCache(
  storage: StorageLike | null = defaultStorage(),
): void {
  for (const key of PDV_CACHE_KEYS) {
    try { storage?.removeItem(key); } catch { /* segue apagando o resto */ }
  }
}
