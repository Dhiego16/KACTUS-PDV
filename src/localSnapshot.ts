// Backup local da base (pedido do Dhiego em 29/12/2026): ao entrar, o
// PDV abre do backup guardado NESTE aparelho e só busca na nuvem o que
// mudou (cursor do log de mudanças do Supabase).
// Sem nada novo, usa o local — sem reler a base inteira.
//
// Por que IndexedDB e não localStorage: a base importada (6.814
// clientes + 4.374 OS) passa de 2 MB de JSON e, junto da fila offline,
// estourava a cota do localStorage — o cache simplesmente não salvava
// (foi parte do episódio dos "5.000 clientes"). IndexedDB guarda o
// objeto direto, sem stringify travando a tela e sem cota apertada.
//
// O snapshot é gravado (com debounce) a cada sincronização/mudança
// local, sempre sem as fotos das OS (elas vivem na nuvem e voltam pelo
// listener, como já era no cache do localStorage).
import type { DB } from './types';

export interface LocalSnapshot {
  v: 1;
  savedAt: number;
  dataEpoch: number;
  db: DB;
  /** Backend que gravou o backup. Só 'supabase' entra: backup sem
   * carimbo é da era Firestore (fechado em 30/12/2026) e nunca é
   * usado — bases de bancos diferentes não se misturam. */
  backend?: 'supabase';
  /** Cursor do log de mudanças (sync_changes.seq) já aplicado neste
   * aparelho, quando o backend é Supabase. Ausente = sem cursor
   * (leitura completa paginada na próxima abertura). */
  cursor?: number;
}

/** Backend/cursor que os próximos salvamentos devem carimbar. Quem
 * liga é a camada de nuvem ao iniciar (setSnapshotSyncMeta); antes
 * disso o backup segue sem carimbo, como sempre foi. */
let snapshotMeta: { backend?: 'supabase'; cursor?: number } = { backend: 'supabase' };
export function setSnapshotSyncMeta(meta: {
  backend?: 'supabase';
  cursor?: number;
}): void {
  snapshotMeta = { ...snapshotMeta, ...meta };
}

/** Registros que contam para saber se um backup está mais completo. */
export function snapshotRecordCount(db: DB): number {
  return (
    db.customers.length + db.orders.length + db.products.length +
    db.sales.length + db.subscriptions.length +
    // Backup antigo (antes de 30/12/2026) não tem deviceSales.
    (db.deviceSales?.length ?? 0)
  );
}

/** Monta o snapshot gravável (sem fotos de OS). Puro/testável. */
export function makeSnapshot(
  db: DB,
  savedAt: number,
  meta: { backend?: 'supabase'; cursor?: number } = snapshotMeta,
): LocalSnapshot {
  return {
    v: 1,
    savedAt,
    dataEpoch: db.dataEpoch ?? 0,
    db: { ...db, orders: db.orders.map((o) => ({ ...o, photos: [] })) },
    ...(meta.backend ? { backend: meta.backend } : {}),
    ...(typeof meta.cursor === 'number' ? { cursor: meta.cursor } : {}),
  };
}

/**
 * O backup local deve substituir o que a abertura leu do localStorage?
 * - Geração (dataEpoch) maior manda; menor nunca volta.
 * - Mesma geração: backup mais completo que o atual (localStorage
 *   parcial/antigo) ou gravado depois do último salvamento conhecido
 *   do localStorage entra; senão o atual fica.
 * Puro/testável (tests/localSnapshot.mjs).
 */
export function shouldUseSnapshot(
  current: DB,
  snapshot: LocalSnapshot | null,
  currentSavedAt: number,
  backend: 'supabase' = 'supabase',
): boolean {
  if (!snapshot || snapshot.v !== 1 || !snapshot.db) return false;
  // Backup sem carimbo 'supabase' é da era Firestore: nunca entra.
  if (snapshot.backend !== backend) return false;
  const currentEpoch = current.dataEpoch ?? 0;
  if (snapshot.dataEpoch > currentEpoch) return true;
  if (snapshot.dataEpoch < currentEpoch) return false;
  if (snapshotRecordCount(snapshot.db) > snapshotRecordCount(current)) return true;
  return snapshot.savedAt > currentSavedAt && snapshotRecordCount(snapshot.db) > 0;
}

const IDB_NAME = 'kactus-pdv-local';
const IDB_STORE = 'snapshot';
const IDB_KEY = 'db';

function openIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Lê o backup local deste aparelho (null se não houver/for ilegível). */
export async function loadLocalSnapshot(): Promise<LocalSnapshot | null> {
  const idb = await openIdb();
  if (!idb) return null;
  try {
    const raw = await new Promise<unknown>((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    });
    const snap = raw as LocalSnapshot | null;
    if (!snap || snap.v !== 1 || !snap.db) return null;
    // Quem chama normaliza (normalizeDB do store) — sem import circular.
    return snap;
  } catch {
    return null;
  } finally {
    idb.close();
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingDb: DB | null = null;

/**
 * Agenda a gravação do backup local (debounce de 800ms): sincronização
 * em rajada (listeners entregando coleção por coleção) grava uma vez
 * só, fora do caminho da tela. Nunca lança.
 */
export function scheduleLocalSnapshotSave(db: DB): void {
  pendingDb = db;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const toSave = pendingDb;
    pendingDb = null;
    if (toSave) void saveLocalSnapshotNow(toSave);
  }, 800);
}

export async function saveLocalSnapshotNow(db: DB): Promise<boolean> {
  const idb = await openIdb();
  if (!idb) return false;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(makeSnapshot(db, Date.now()), IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return true;
  } catch {
    return false;
  } finally {
    idb.close();
  }
}

/** Apaga o backup local deste aparelho (logout — auditoria
 * 30/12/2026). Cancela salvamento agendado para não ressuscitar. */
export async function clearLocalSnapshot(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  pendingDb = null;
  snapshotMeta = { backend: 'supabase' };
  const idb = await openIdb();
  if (!idb) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(IDB_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch { /* logout local já vale */ } finally {
    idb.close();
  }
}
