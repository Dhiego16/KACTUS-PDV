// Backend Firestore (rollback da migração Supabase de 30/12/2026): este é
// o cloud.ts original renomeado, sem mudança de comportamento. Quem
// escolhe o backend é a fachada src/cloud.ts (VITE_PDV_BACKEND).
//
// Sincronização com o Firestore (projeto kactus-pdv, Firebase separado só
// para o PDV). O localStorage continua como cache imediato; a nuvem é a
// fonte da verdade entre os computadores da loja.
//
// - Auth por custom token (Fase 1 de segurança): o login é feito no
//   servidor (POST /api/login), que verifica o PIN contra o hash scrypt
//   e devolve um custom token com claim { role }. O cliente entra com
//   signInWithCustomToken e o Firestore só aceita esse usuário (ver
//   firestore.rules). NÃO existe mais signInAnonymously: qualquer pessoa
//   com a URL entrava anônima e lia/apagava tudo.
// - initCloud SÓ é chamado depois do login, com o usuário já autenticado
//   (a sessão do Firebase Auth persiste); sem usuário autenticado, a
//   nuvem fica desligada (status 'error').
// - Cache offline persistente do Firestore (IndexedDB): funciona sem
//   internet e envia quando voltar.
// - Cada update() do App empurra só o diff por entidade (cloudSync.ts).
//   Falhas de envio ficam numa fila e são tentadas de novo.
// - Os números de OS/venda são reservados por transação (reserveNumber),
//   para dois computadores nunca criarem duas OS com o mesmo número.
//   Sem nuvem (offline ou sem config), usa o contador local como antes.
//
// A config vem das variáveis VITE_FIREBASE_* (Vercel). Sem elas, a nuvem
// fica desligada e o app funciona só com localStorage, como antes.
import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, signInWithCustomToken, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDocFromCache,
  getDocFromServer,
  getFirestore,
  getCountFromServer,
  getDocsFromCache,
  getDocsFromServer,
  increment,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  runTransaction,
  setDoc,
  writeBatch,
  updateDoc,
  type DocumentSnapshot,
  type Firestore,
  type QuerySnapshot,
} from 'firebase/firestore';
import type { DB } from './types';
import {
  applyPendingDiffs,
  cacheIsComplete,
  chunkWrites,
  DataEpochChangedError,
  cloudIsEmpty,
  COLLECTIONS,
  dbToDocs,
  decideMigration,
  diffDB,
  diffIsEmpty,
  describeSyncError,
  diffTouchedKeys,
  diffToWrites,
  docsToDb,
  emptyCloudDocs,
  META_COUNTERS_ID,
  META_PANEL_CREDITS_ID,
  META_SETTINGS_ID,
  nextCounterValue,
  OUTBOX_STORAGE_KEY,
  pendingWriteCount,
  restampCompatibilitiesDiff,
  parseOutbox,
  serializeOutbox,
  type CloudDocs,
  type Diff,
} from './cloudSync';

export type CloudStatus = 'off' | 'connecting' | 'syncing' | 'online' | 'offline' | 'error';

export interface CloudHandle {
  /** Empurra o diff de uma mudança local (não bloqueia; retenta sozinho). */
  pushDiff(prev: DB, next: DB): void;
  /** Reserva um número de OS/venda na nuvem (transação atômica).
   * `localValue` é o contador atual do aparelho (nunca reserva abaixo dele). */
  reserveNumber(kind: 'order' | 'sale' | 'deviceSale', localValue: number, localEpoch: number): Promise<number | null>;
  stop(): void;
}

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
}

function getFirebaseConfig(): FirebaseConfig | null {
  const env = import.meta.env;
  const apiKey = env.VITE_FIREBASE_API_KEY as string | undefined;
  const authDomain = env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined;
  const projectId = env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const storageBucket = env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined;
  const messagingSenderId = env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined;
  const appId = env.VITE_FIREBASE_APP_ID as string | undefined;
  if (!apiKey || !authDomain || !projectId || !storageBucket || !messagingSenderId || !appId) {
    return null;
  }
  return { apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId };
}

/** Instância única do app Firebase (o login e o initCloud usam a mesma,
 * para a sessão do custom token valer nos dois). */
let firebaseApp: FirebaseApp | null = null;

export function ensureFirebaseApp(): FirebaseApp | null {
  if (firebaseApp) return firebaseApp;
  const config = getFirebaseConfig();
  if (!config) return null;
  firebaseApp = initializeApp(config);
  return firebaseApp;
}

/** Entra com o custom token devolvido por POST /api/login. */
export async function loginWithCustomToken(token: string): Promise<void> {
  const app = ensureFirebaseApp();
  if (!app) throw new Error('Firebase não configurado (faltam as variáveis VITE_FIREBASE_*).');
  await signInWithCustomToken(getAuth(app), token);
}

/** idToken do usuário logado (para chamar /api/change-pin como admin). */
/** Fotos da OS: no Firestore elas já vêm dentro do documento da OS,
 * então não há busca sob demanda (no Supabase moram em order_photos). */
export async function fetchOrderPhotos(_orderId: string): Promise<null> {
  return null;
}

export async function getIdToken(): Promise<string | null> {
  const app = firebaseApp;
  if (!app) return null;
  const current = getAuth(app).currentUser;
  if (!current) return null;
  return current.getIdToken();
}

/** Encerra a sessão do Firebase Auth (chamado no logout do App). */
export async function signOutCloud(): Promise<void> {
  if (!firebaseApp) return;
  await signOut(getAuth(firebaseApp));
}

/** Handle ativo (para os componentes reservarem números sem prop drilling). */
let activeHandle: CloudHandle | null = null;

export function reserveOrderNumber(localValue: number, localEpoch = 0): Promise<number | null> {
  return activeHandle ? activeHandle.reserveNumber('order', localValue, localEpoch) : Promise.resolve(null);
}

export function reserveSaleNumber(localValue: number, localEpoch = 0): Promise<number | null> {
  return activeHandle ? activeHandle.reserveNumber('sale', localValue, localEpoch) : Promise.resolve(null);
}

export function reserveDeviceSaleNumber(localValue: number, localEpoch = 0): Promise<number | null> {
  return activeHandle ? activeHandle.reserveNumber('deviceSale', localValue, localEpoch) : Promise.resolve(null);
}

// ---------- um enviador só do WhatsApp (29/12/2026) ----------
// Reivindicação atômica por aviso + sinal de vida do enviador oficial.
// Ver src/whatsappSender.ts para o desenho. Sem nuvem ativa, nada aqui
// envia: a reivindicação falha e o aviso espera (fail closed — melhor
// atrasar do que duplicar de dois números).
import {
  decideClaim, SENDER_DOC_ID, type SenderHeartbeat,
} from './whatsappSender';
import {
  ECO_MODE_MS, HEARTBEAT_INTERVAL_MS, ecoActive, isQuotaError,
  listenerRetryDelay, outboxRetryDelay,
} from './quotaGuard';

/** Modo econômico (quotaGuard): erro de cota detectado neste aparelho
 * pausa o consumo repetido por 30 min. A loja segue no backup local. */
let ecoUntilMs = 0;
function noteQuotaError(err: unknown): boolean {
  if (!isQuotaError(err)) return false;
  ecoUntilMs = Date.now() + ECO_MODE_MS;
  return true;
}

function firestoreAtivo(): Firestore | null {
  if (!activeHandle) return null;
  const app = ensureFirebaseApp();
  if (!app) return null;
  try { return getFirestore(app); } catch { return null; }
}

/** Reivindica o aviso para este PC numa transação: dois PCs em
 * corrida, só um ganha. false = outro PC pegou (ou aviso não está
 * mais pendente na nuvem, ou ainda não subiu) — não enviar. */
export async function claimNotification(
  id: string,
  pcId: string,
  nomePc: string,
  dataEpoch: number,
): Promise<boolean> {
  const fs = firestoreAtivo();
  if (!fs || !pcId) return false;
  try {
    return await runTransaction(fs, async (tx) => {
      const ref = doc(fs, 'notifications', id);
      const snap = await tx.get(ref);
      if (!snap.exists()) return false;
      const atual = snap.data() as { status?: string; claimBy?: string; claimUntil?: string };
      const decisao = decideClaim(atual, pcId, Date.now());
      if (!decisao.ganha) return false;
      tx.update(ref, {
        claimBy: pcId,
        claimNome: nomePc,
        claimAt: new Date().toISOString(),
        claimUntil: decisao.claimUntil,
        dataEpoch,
      });
      return true;
    });
  } catch {
    return false;
  }
}

/** Sinal de vida do enviador oficial (documento especial fora da
 * lista de avisos). `desde` preserva o início da sessão atual. */
let ultimoHeartbeat = 0;
let ultimoHeartbeatPc = '';
export async function heartbeatWhatsappSender(
  hb: { pcId: string; nomePc: string; numero: string | null },
  dataEpoch: number,
): Promise<void> {
  const fs = firestoreAtivo();
  if (!fs) return;
  // Sinal de vida no máximo a cada 5 min (antes: 20s, depois 2 min;
  // cada batida é leitura+escrita e acorda o listener de avisos em
  // todos os aparelhos). Em modo econômico, nem bate: sinal de vida
  // é informativo e não vale gastar cota estourada com ele.
  const agoraMs = Date.now();
  if (ecoActive(ecoUntilMs, agoraMs)) return;
  if (hb.pcId === ultimoHeartbeatPc && agoraMs - ultimoHeartbeat < HEARTBEAT_INTERVAL_MS) return;
  ultimoHeartbeat = agoraMs;
  ultimoHeartbeatPc = hb.pcId;
  try {
    await runTransaction(fs, async (tx) => {
      const ref = doc(fs, 'notifications', SENDER_DOC_ID);
      const snap = await tx.get(ref);
      const atual = (snap.exists() ? snap.data() : {}) as SenderHeartbeat;
      const agora = new Date().toISOString();
      const mesmaSessao = atual.pcId === hb.pcId && atual.heartbeatAt
        && Date.now() - Date.parse(atual.heartbeatAt) <= 12 * 60 * 1000;
      tx.set(ref, {
        ...atual,
        pcId: hb.pcId,
        nomePc: hb.nomePc,
        numero: hb.numero,
        heartbeatAt: agora,
        desde: mesmaSessao && atual.desde ? atual.desde : agora,
        dataEpoch,
      });
    });
  } catch (e) { noteQuotaError(e); /* sinal de vida é informativo: falhar não trava envio */ }
}

/** Registra que outro PC tentou enviar e foi bloqueado (para o Dono
 * ver na tela de Avisos). */
export async function registrarBloqueioWhatsapp(
  bloqueado: { pcId: string; nomePc: string },
  dataEpoch: number,
): Promise<void> {
  const fs = firestoreAtivo();
  if (!fs) return;
  try {
    await runTransaction(fs, async (tx) => {
      const ref = doc(fs, 'notifications', SENDER_DOC_ID);
      const snap = await tx.get(ref);
      const atual = (snap.exists() ? snap.data() : {}) as SenderHeartbeat;
      tx.set(ref, {
        ...atual,
        bloqueadoId: bloqueado.pcId,
        bloqueadoNome: bloqueado.nomePc,
        bloqueadoAt: new Date().toISOString(),
        dataEpoch,
      });
    });
  } catch { /* idem */ }
}

export async function lerHeartbeatWhatsapp(): Promise<SenderHeartbeat | null> {
  const fs = firestoreAtivo();
  if (!fs) return null;
  try {
    const snap = await getDocFromServer(doc(fs, 'notifications', SENDER_DOC_ID));
    return snap.exists() ? (snap.data() as SenderHeartbeat) : null;
  } catch {
    return null;
  }
}

export { DataEpochChangedError };

/** Lê a fila offline persistida (Fase 2, item 2f): localStorage corrompido
 * ou indisponível volta como fila vazia, nunca trava a abertura. */
function loadPersistedOutbox(): Diff[] {
  try {
    return parseOutbox(localStorage.getItem(OUTBOX_STORAGE_KEY));
  } catch {
    return [];
  }
}

/**
 * Leitura inicial CACHE-FIRST (29/12/2026, base do SHOficina com
 * 6.814 clientes + 4.374 OS): antes, toda abertura forçava
 * getDocsFromServer de TODAS as coleções — mais de 11 mil leituras
 * pagas por abertura, contra o teto gratuito de 50 mil/dia, e os
 * listeners entregavam tudo de novo logo depois. Agora a leitura
 * inicial usa o cache persistente do Firestore (IndexedDB) e só vai
 * ao servidor na coleção que ainda está vazia neste aparelho
 * (primeira abertura / aparelho novo). Os listeners em tempo real
 * seguem sendo a fonte da verdade: o que mudou em outro aparelho
 * chega por eles, e leitura de listener só cobra documento que vem
 * do servidor. A decisão de migração (nuvem vazia → subir o local)
 * continua autoritativa: cache vazio em tudo cai para o servidor.
 *
 * Resiliente por coleção: uma coleção negada pelas regras (ex.:
 * coleção nova antes de publicar a regra) não pode derrubar a
 * sincronização inteira nem fazer o app tratar a nuvem como vazia.
 * Coleções que falharam voltam em `failed` para o chamador preservar
 * o que já tem localmente e mostrar erro, em vez de apagar.
 */
async function fetchCollectionCacheFirst(fs: Firestore, c: string): Promise<QuerySnapshot> {
  let cached: QuerySnapshot | null = null;
  try {
    cached = await getDocsFromCache(collection(fs, c));
  } catch {
    // Sem cache persistente neste aparelho: vai ao servidor.
  }
  // Contagem de conferência só nas coleções grandes (clientes/OS):
  // nas pequenas o cache parcial se completa pelo listener sem custo
  // relevante, e cada contagem é leitura cobrada a cada abertura.
  if (cached && !cached.empty && (c === 'customers' || c === 'orders')) {
    // Cache PARCIAL não é base completa (29/12/2026: aparelho com 5.000
    // de 6.814 clientes no cache servia os 5.000 como se fosse tudo).
    // Confere a contagem no servidor — agregação custa ~1 leitura a
    // cada 1.000 documentos — e só usa o cache se fechar. Se a
    // contagem falhar (offline/cota), serve o cache e o listener/erro
    // mostra o estado; completar sem servidor é impossível mesmo.
    try {
      const count = await getCountFromServer(collection(fs, c));
      if (cacheIsComplete(cached.size, count.data().count)) return cached;
    } catch {
      return cached;
    }
  } else if (cached && !cached.empty) {
    return cached;
  }
  return getDocsFromServer(collection(fs, c));
}

async function fetchMetaCacheFirst(fs: Firestore, id: string): Promise<DocumentSnapshot> {
  try {
    const cached = await getDocFromCache(doc(fs, 'meta', id));
    if (cached.exists()) return cached;
  } catch {
    // Sem cache persistente neste aparelho: vai ao servidor.
  }
  return getDocFromServer(doc(fs, 'meta', id));
}

async function fetchAllFromServer(
  fs: Firestore,
): Promise<{ docs: CloudDocs; failed: string[]; reasons: Record<string, string> }> {
  const docs = emptyCloudDocs();
  const failed: string[] = [];
  const reasons: Record<string, string> = {};
  const snaps = await Promise.allSettled(
    COLLECTIONS.map((c) => fetchCollectionCacheFirst(fs, c)),
  );
  COLLECTIONS.forEach((c, i) => {
    const snap = snaps[i];
    if (snap.status === 'fulfilled') {
      for (const d of snap.value.docs) {
        docs.collections[c][d.id] = d.data() as Record<string, unknown>;
      }
    } else {
      failed.push(c);
      reasons[c] = describeSyncError(snap.reason, `leitura de ${c}`);
    }
  });
  const [settingsSnap, countersSnap, panelCreditsSnap] = await Promise.allSettled([
    fetchMetaCacheFirst(fs, META_SETTINGS_ID),
    fetchMetaCacheFirst(fs, META_COUNTERS_ID),
    fetchMetaCacheFirst(fs, META_PANEL_CREDITS_ID),
  ]);
  if (settingsSnap.status === 'fulfilled') {
    if (settingsSnap.value.exists()) {
      docs.settings = settingsSnap.value.data() as Record<string, unknown>;
    }
  } else {
    failed.push('meta/settings');
    reasons['meta/settings'] = describeSyncError(settingsSnap.reason, 'leitura de meta/settings');
  }
  if (countersSnap.status === 'fulfilled') {
    if (countersSnap.value.exists()) {
      docs.counters = countersSnap.value.data() as Record<string, unknown>;
    }
  } else {
    failed.push('meta/counters');
    reasons['meta/counters'] = describeSyncError(countersSnap.reason, 'leitura de meta/counters');
  }
  if (panelCreditsSnap.status === 'fulfilled') {
    if (panelCreditsSnap.value.exists()) {
      docs.panelCredits = panelCreditsSnap.value.data() as Record<string, unknown>;
    }
  } else {
    failed.push('meta/panelCredits');
    reasons['meta/panelCredits'] = describeSyncError(panelCreditsSnap.reason, 'leitura de meta/panelCredits');
  }
  return { docs, failed, reasons };
}

export async function initCloud(opts: {
  local: DB;
  onRemote: (db: DB) => void;
  onStatus: (s: CloudStatus, detail?: string) => void;
}): Promise<CloudHandle | null> {
  const config = getFirebaseConfig();
  if (!config) {
    opts.onStatus('off');
    return null;
  }
  // O usuário JÁ tem que estar autenticado (custom token do /api/login):
  // sem login, a nuvem não inicia — a tela pública (StatusLookup) nem
  // chega a chamar initCloud, e o login nunca carrega dados da nuvem.
  const app = ensureFirebaseApp();
  if (!app || !getAuth(app).currentUser) {
    opts.onStatus('error');
    return null;
  }
  let fs: Firestore;
  try {
    fs = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    // Cache persistente indisponível neste aparelho (ex.: Safari do
    // iPhone, modo privado, IndexedDB bloqueado) ou Firestore já
    // inicializado numa tentativa anterior: NÃO desliga a nuvem por
    // isso. Cai para a instância padrão (cache em memória) — perde o
    // cache offline, mas a sincronização em tempo real continua, que é
    // o que faz a mudança de um aparelho aparecer no outro.
    try {
      fs = getFirestore(app);
    } catch {
      opts.onStatus('error');
      return null;
    }
  }
  opts.onStatus('connecting');

  let stopped = false;
  let online = false;
  // Escrita pendente que a nuvem recusou/falhou e listener caído NÃO são
  // "sincronizado": enquanto houver um dos dois, o estado visível é erro
  // (online) ou sem internet (offline), nunca 'online'. Antes, snapshot
  // de outra coleção voltava o selo para "sincronizado" mesmo com o
  // cadastro preso na fila — o defeito de 27/12/2026 passou despercebido
  // por isso.
  let writeFailed = false;
  // Coleções cuja leitura inicial foi negada/falhou: o erro só limpa
  // quando o listener daquela coleção voltar a entregar snapshot —
  // antes o flush da fila limpava o selo mesmo com coleção ilegível.
  const failedReads = new Set<string>();
  const listenerOk = new Set<string>();
  let brokenListeners = 0;
  let lastErrorDetail = '';
  // Registros ainda subindo: enquanto houver fila, o selo NÃO pode dizer
  // "sincronizado" (29/12/2026: importação de 11 mil registros subindo
  // um-a-um com selo verde; a aba fechou e a nuvem ficou parcial).
  let pendingWrites = 0;
  const refreshStatus = () => {
    if (stopped) return;
    if (writeFailed || failedReads.size > 0 || brokenListeners > 0) {
      opts.onStatus(navigator.onLine ? 'error' : 'offline', lastErrorDetail || undefined);
    } else if (pendingWrites > 0 && navigator.onLine) {
      opts.onStatus('syncing', `enviando ${pendingWrites} registro(s) para a nuvem — não feche esta aba`);
    } else {
      opts.onStatus(online ? 'online' : 'offline');
    }
  };
  const noteSyncError = (detail: string) => {
    lastErrorDetail = detail;
    console.warn(`[cloud] ${detail}`);
  };
  const setOnline = (value: boolean) => {
    if (stopped) return;
    online = value;
    refreshStatus();
  };

  // Fila de diffs que falharam (ex.: sem internet): tenta de novo sozinha.
  // Fase 2 (2f): a fila é persistida no localStorage (chave versionada
  // 'kactus-pdv-outbox-v1') para sobreviver ao reload da aba — antes ela
  // vivia só em memória e se perdia. Carrega na inicialização e salva a
  // cada push/flush. FIFO: o flush remove do início após o sucesso, então
  // um diff só some da fila depois de aplicado (não é reenviado).
  const outbox: Diff[] = loadPersistedOutbox();
  // Geração dos dados conhecida da nuvem. Quando ela avança (limpeza
  // total), diffs da fila nascidos na geração antiga são descartados:
  // enviá-los ressuscitaria registros apagados.
  let knownEpoch = opts.local.dataEpoch ?? 0;
  // Fila persistida de geração diferente da local atual nunca sobe.
  for (let i = outbox.length - 1; i >= 0; i--) {
    if ((outbox[i].dataEpoch ?? 0) !== knownEpoch) outbox.splice(i, 1);
  }
  pendingWrites = pendingWriteCount(outbox);
  function noteEpoch(epoch: unknown): void {
    if (typeof epoch !== 'number' || epoch <= knownEpoch) return;
    knownEpoch = epoch;
    let dropped = false;
    for (let i = outbox.length - 1; i >= 0; i--) {
      if ((outbox[i].dataEpoch ?? 0) < knownEpoch) {
        // Cadastro de compatibilidade preso com época antiga é
        // recarimbado (conhecimento do balcão, preservado na limpeza);
        // qualquer outro dado de geração antiga é descartado.
        const restamped = restampCompatibilitiesDiff(outbox[i], knownEpoch);
        if (restamped) outbox[i] = restamped;
        else outbox.splice(i, 1);
        dropped = true;
      }
    }
    if (dropped) persistOutbox();
    if (outbox.length === 0 && writeFailed) {
      writeFailed = false;
      refreshStatus();
    }
  }
  let flushing = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let outboxAttempt = 0;

  function persistOutbox(): void {
    pendingWrites = pendingWriteCount(outbox);
    refreshStatus();
    try {
      localStorage.setItem(OUTBOX_STORAGE_KEY, serializeOutbox(outbox));
    } catch {
      // localStorage indisponível (ex.: modo privado): a fila segue só em
      // memória nesta sessão; nada trava por causa disso.
    }
  }

  /**
   * Aplica um diff na nuvem seguindo o plano de escritas (cloudSync):
   * doc novo → setDoc inteiro; patch → updateDoc só dos campos alterados;
   * delta de estoque → updateDoc com FieldValue.increment() (atômico: dois
   * PCs baixando o mesmo produto não perdem um decremento); delete →
   * deleteDoc. Limitação documentada no README: se a aba recarregar no
   * intervalo entre o servidor aplicar um delta e a fila ser salva, o
   * delta pode ser aplicado duas vezes na volta.
   */
  async function applyDiff(d: Diff): Promise<void> {
    const writes = diffToWrites(d);
    const increments = writes.filter((w) => w.kind === 'increment');
    const batchable = writes.filter((w) => w.kind !== 'increment');
    // Lotes de 400 (WriteBatch): importação grande sobe em segundos, não
    // em minutos um-a-um. Patch vai como set com merge (só os campos
    // alterados; doc apagado em outro aparelho volta só com esses
    // campos, igual ao fallback antigo) para caber no lote sem um
    // updateDoc not-found derrubar o lote inteiro.
    for (const chunk of chunkWrites(batchable)) {
      const batch = writeBatch(fs);
      for (const w of chunk) {
        const ref = doc(fs, w.collection, w.id);
        if (w.kind === 'set') batch.set(ref, { ...w.data, updatedAt: Date.now() });
        else if (w.kind === 'update') batch.set(ref, { ...w.data, updatedAt: Date.now() }, { merge: true });
        else if (w.kind === 'delete') batch.delete(ref);
      }
      try {
        await batch.commit();
      } catch (e) {
        noteSyncError(describeSyncError(e, `escrita em lote de ${chunk.length} registro(s) (${chunk[0]?.collection ?? ''}…, época do cadastro ${d.dataEpoch ?? 0}, geração conhecida ${knownEpoch})`));
        throw e;
      }
      pendingWrites = Math.max(0, pendingWrites - chunk.length);
      refreshStatus();
    }
    for (const w of increments) {
      if (w.kind !== 'increment') continue;
      const ref = doc(fs, w.collection, w.id);
      try {
        await updateDoc(ref, { [w.field]: increment(w.delta), dataEpoch: w.dataEpoch, updatedAt: Date.now() });
      } catch (e) {
        if ((e as { code?: string })?.code !== 'not-found') {
          noteSyncError(describeSyncError(e, `escrita em ${w.collection} (increment, época do cadastro ${d.dataEpoch ?? 0}, geração conhecida ${knownEpoch})`));
          throw e;
        }
        // Doc do produto sumiu no servidor: descarta o delta e segue.
        console.warn(`[cloud] delta de estoque do produto ${w.id} descartado: doc não existe na nuvem.`);
      }
      pendingWrites = Math.max(0, pendingWrites - 1);
      refreshStatus();
    }
    if (d.settings !== null) {
      try {
        await setDoc(doc(fs, 'meta', META_SETTINGS_ID), { ...d.settings });
      } catch (e) {
        noteSyncError(describeSyncError(e, 'escrita em meta/settings'));
        throw e;
      }
    }
    if (typeof d.panelCredits === 'number') {
      try {
        await setDoc(doc(fs, 'meta', META_PANEL_CREDITS_ID), {
          credits: d.panelCredits,
          dataEpoch: d.dataEpoch ?? 0,
        });
      } catch (e) {
        noteSyncError(describeSyncError(e, 'escrita em meta/panelCredits'));
        throw e;
      }
    }
  }

  async function flushOutbox(): Promise<void> {
    if (flushing || stopped) return;
    flushing = true;
    try {
      // Um diff recusado (regra negando, rede caindo no meio) NÃO
      // bloqueia a fila inteira: ele fica pendente para o retry de 10s
      // e os diffs seguintes de OUTROS registros seguem. Só espera
      // quem toca o mesmo registro do diff preso, para create/delete
      // do mesmo item nunca saírem fora de ordem. O selo mostra erro
      // enquanto houver diff preso, e o registro pendente continua
      // visível via applyPendingDiffs no rebuild.
      const blockedKeys = new Set<string>();
      for (const d of [...outbox]) {
        if (stopped) break;
        const idx = outbox.indexOf(d);
        if (idx < 0) continue;
        // Diff de outra geração (fila antiga envenenada) é descartado,
        // nunca retentado: as regras negariam e ele travaria a fila.
        if ((d.dataEpoch ?? 0) !== knownEpoch) {
          outbox.splice(idx, 1);
          persistOutbox();
          continue;
        }
        const keys = diffTouchedKeys(d);
        if (keys.some((k) => blockedKeys.has(k))) continue;
        try {
          await applyDiff(d);
          const at = outbox.indexOf(d);
          if (at >= 0) outbox.splice(at, 1);
          persistOutbox();
        } catch (e) {
          noteQuotaError(e);
          // Escrita negada: pode ser época do cadastro divergente da
          // geração real em meta/counters (aparelho com época local
          // velha que a leitura inicial não corrigiu). Confere a
          // geração no servidor; se divergir e o diff for só de
          // compatibilidades, recarimba e tenta uma vez na hora.
          let healed = false;
          if ((e as { code?: string })?.code === 'permission-denied') {
            try {
              const snap = await getDocFromServer(doc(fs, 'meta', META_COUNTERS_ID));
              const serverEpoch =
                snap.exists() && typeof snap.data().dataEpoch === 'number'
                  ? (snap.data().dataEpoch as number)
                  : 0;
              if (serverEpoch !== (d.dataEpoch ?? 0)) {
                const restamped = restampCompatibilitiesDiff(d, serverEpoch);
                if (restamped) {
                  noteEpoch(serverEpoch);
                  const at = outbox.indexOf(d);
                  if (at >= 0) outbox[at] = restamped;
                  persistOutbox();
                  await applyDiff(restamped);
                  const at2 = outbox.indexOf(restamped);
                  if (at2 >= 0) outbox.splice(at2, 1);
                  persistOutbox();
                  healed = true;
                }
              }
            } catch {
              // Sem cura: o diff fica pendente e o selo mostra o detalhe.
            }
          }
          if (healed) continue;
          writeFailed = true;
          for (const k of keys) blockedKeys.add(k);
          refreshStatus();
        }
      }
      if (outbox.length === 0 && writeFailed) {
        writeFailed = false;
        refreshStatus();
      }
    } finally {
      flushing = false;
    }
    if (outbox.length === 0) outboxAttempt = 0;
    if (outbox.length > 0 && !stopped) {
      // Retry com espera crescente (teto 5 min; modo econômico já no
      // teto): fila presa por cota não martela o banco a cada 10s.
      if (retryTimer) clearTimeout(retryTimer);
      const wait = outboxRetryDelay(outboxAttempt, ecoActive(ecoUntilMs, Date.now()));
      outboxAttempt += 1;
      retryTimer = setTimeout(() => void flushOutbox(), wait);
    }
  }

  function pushDiff(prev: DB, next: DB): void {
    const d = diffDB(prev, next);
    if (diffIsEmpty(d)) return;
    if ((d.dataEpoch ?? 0) < knownEpoch) {
      const restamped = restampCompatibilitiesDiff(d, knownEpoch);
      if (!restamped) return; // geração antiga: descarta
      outbox.push(restamped);
      persistOutbox();
      void flushOutbox();
      return;
    }
    noteEpoch(d.dataEpoch);
    outbox.push(d);
    persistOutbox();
    void flushOutbox();
  }

  async function reserveNumber(kind: 'order' | 'sale' | 'deviceSale', localValue: number, localEpoch = 0): Promise<number | null> {
    if (stopped) return null;
    const field =
      kind === 'order'
        ? 'nextOrderNumber'
        : kind === 'sale'
          ? 'nextSaleNumber'
          : 'nextDeviceSaleNumber';
    const fallback = kind === 'order' ? 1001 : kind === 'sale' ? 5001 : 1;
    try {
      return await runTransaction(fs, async (tx) => {
        const ref = doc(fs, 'meta', META_COUNTERS_ID);
        const snap = await tx.get(ref);
        const cloudEpoch =
          snap.exists() && typeof snap.data().dataEpoch === 'number'
            ? (snap.data().dataEpoch as number)
            : 0;
        if (cloudEpoch !== localEpoch) throw new DataEpochChangedError();
        const cloudValue =
          snap.exists() && typeof snap.data()[field] === 'number'
            ? (snap.data()[field] as number)
            : null;
        // O contador local pode estar à frente (ex.: aparelho criou OS
        // offline antes do doc de contadores existir na nuvem): nunca
        // reservar um número abaixo do que o aparelho já usou.
        const cur = nextCounterValue(cloudValue, localValue, fallback);
        tx.set(ref, { [field]: cur + 1, dataEpoch: cloudEpoch }, { merge: true });
        return cur;
      });
    } catch (e) {
      if (e instanceof DataEpochChangedError) throw e;
      // Offline (transação precisa de rede) ou nuvem indisponível:
      // quem chama usa o contador local como antes.
      return null;
    }
  }

  // Listeners em tempo real (um por coleção + meta). Cada snapshot remonta
  // o DB remoto e avisa o App, que aplica com applyRemoteDB.
  // ATENÇÃO: os listeners só passam a avisar DEPOIS da primeira
  // sincronização (flag `ready`): antes disso o cache local pode estar
  // vazio e um snapshot vazio apagaria os dados locais antes da migração.
  let ready = false;
  const latest: Record<string, Record<string, Record<string, unknown>>> = {};
  let latestSettings: Record<string, unknown> | null = null;
  let latestCounters: Record<string, unknown> | null = null;
  let latestPanelCredits: Record<string, unknown> | null = null;
  // Snapshots chegam coleção por coleção (13 listeners): remontar o DB
  // inteiro e avisar o App a cada um travava a abertura com a base
  // grande. Coalesce: vários snapshots no mesmo instante viram UMA
  // remontagem com o estado mais novo de todas as coleções. O que
  // mudou em outro aparelho continua chegando na hora (microtask).
  let rebuildQueued = false;
  const rebuild = () => {
    if (!ready || stopped || rebuildQueued) return;
    rebuildQueued = true;
    queueMicrotask(() => {
      rebuildQueued = false;
      if (!ready || stopped) return;
      rebuildNow();
    });
  };
  const rebuildNow = () => {
    const docs: CloudDocs = {
      collections: {},
      settings: latestSettings,
      counters: latestCounters,
      panelCredits: latestPanelCredits,
    };
    for (const c of COLLECTIONS) docs.collections[c] = latest[c] || {};
    // Mudança local ainda não confirmada pela nuvem entra por cima do
    // snapshot: sem isto, snapshot de outra coleção apagava o registro
    // recém-salvo da tela e do localStorage (defeito de 27/12/2026).
    opts.onRemote(docsToDb(applyPendingDiffs(docs, outbox, knownEpoch)));
  };
  const unsubs: (() => void)[] = [];
  const listenerTimers: ReturnType<typeof setTimeout>[] = [];
  // Um listener que cai (erro de permissão/rede) NÃO se recupera sozinho
  // no Firestore: sem reinscrever, aquele aparelho para de receber
  // mudanças dos outros até recarregar a página. Aqui cada listener se
  // reinscreve com espera crescente (5s, 15s, 30s, depois 60s) e o
  // estado visível vira 'offline' enquanto isso.
  function subscribe<T>(
    label: string,
    start: (onNext: (snap: T) => void, onError: (e: unknown) => void) => () => void,
    onNext: (snap: T) => void,
  ): void {
    let attempt = 0;
    let broken = false;
    let unsub: (() => void) | null = null;
    const go = () => {
      if (stopped) return;
      unsub = start(
        (snap) => {
          attempt = 0;
          if (broken) {
            broken = false;
            brokenListeners -= 1;
          }
          listenerOk.add(label);
          // Listener voltou: a leitura inicial negada daquela coleção
          // não segura mais o selo em erro.
          if (failedReads.delete(label)) refreshStatus();
          else if (!broken) refreshStatus();
          onNext(snap);
        },
        (e) => {
          const quota = noteQuotaError(e);
          noteSyncError(describeSyncError(e, `leitura de ${label}`));
          if (!broken) {
            broken = true;
            brokenListeners += 1;
          }
          setOnline(false);
          if (stopped) return;
          // Cota estourada: reinscrever só em 5 min (quotaGuard) —
          // 13 listeners tentando a cada 5-60s contra o limite só
          // gastam tentativa; a loja segue no backup local.
          const wait = listenerRetryDelay(attempt, quota);
          attempt += 1;
          listenerTimers.push(setTimeout(go, wait));
        },
      );
    };
    go();
    unsubs.push(() => unsub?.());
  }
  for (const c of COLLECTIONS) {
    latest[c] = {};
    subscribe<QuerySnapshot>(
      c,
      (onNext, onError) => onSnapshot(collection(fs, c), onNext, onError),
      (snap) => {
        setOnline(!snap.metadata.fromCache);
        const map: Record<string, Record<string, unknown>> = {};
        for (const d of snap.docs) map[d.id] = d.data() as Record<string, unknown>;
        latest[c] = map;
        rebuild();
      },
    );
  }
  subscribe<DocumentSnapshot>(
    'meta/settings',
    (onNext, onError) => onSnapshot(doc(fs, 'meta', META_SETTINGS_ID), onNext, onError),
    (snap) => {
      latestSettings = snap.exists()
        ? (snap.data() as Record<string, unknown>)
        : null;
      rebuild();
    },
  );
  subscribe<DocumentSnapshot>(
    'meta/counters',
    (onNext, onError) => onSnapshot(doc(fs, 'meta', META_COUNTERS_ID), onNext, onError),
    (snap) => {
      latestCounters = snap.exists()
        ? (snap.data() as Record<string, unknown>)
        : null;
      noteEpoch(latestCounters?.dataEpoch);
      rebuild();
    },
  );

  subscribe<DocumentSnapshot>(
    'meta/panelCredits',
    (onNext, onError) => onSnapshot(doc(fs, 'meta', META_PANEL_CREDITS_ID), onNext, onError),
    (snap) => {
      latestPanelCredits = snap.exists()
        ? (snap.data() as Record<string, unknown>)
        : null;
      rebuild();
    },
  );

  // Primeira sincronização (leitura autoritativa do servidor):
  // nuvem vazia → envia o local uma vez; nuvem com dados → nuvem vence.
  // Só depois dela os listeners passam a avisar (flag `ready`).
  try {
    const { docs: serverDocs, failed, reasons } = await fetchAllFromServer(fs);
    noteEpoch(serverDocs.counters?.dataEpoch);
    if (failed.length > 0) {
      // Coleção ilegível (regra negando, rede parcial): preserva o que
      // este aparelho já tem dela em vez de tratar como vazia e apagar
      // no primeiro rebuild, e mostra erro no selo.
      const localDocs = dbToDocs(opts.local);
      if (failed.includes('meta/panelCredits')) latestPanelCredits = localDocs.panelCredits;
      for (const c of failed) {
        if (localDocs.collections[c]) latest[c] = { ...localDocs.collections[c] };
        // Se o listener daquela coleção já entregou snapshot, a
        // leitura inicial falhou por rede parcial e já se recuperou:
        // não segurar o selo em erro por ela.
        if (!listenerOk.has(c)) failedReads.add(c);
        if (reasons[c]) noteSyncError(reasons[c]);
      }
      refreshStatus();
    }
    if (!stopped) {
      if (failed.length === 0 && decideMigration(cloudIsEmpty(serverDocs)) === 'upload') {
        const all = dbToDocs(opts.local);
        for (const c of COLLECTIONS) {
          for (const [id, data] of Object.entries(all.collections[c])) {
            try {
              await setDoc(doc(fs, c, id), { ...data, updatedAt: Date.now() });
            } catch {
              // Falha de um documento não trava os outros; o diff da
              // próxima mudança local tenta de novo.
            }
          }
        }
        if (all.settings) {
          try {
            await setDoc(doc(fs, 'meta', META_SETTINGS_ID), { ...all.settings });
          } catch {
            // idem
          }
        }
        if (all.panelCredits) {
          try {
            await setDoc(doc(fs, 'meta', META_PANEL_CREDITS_ID), { ...all.panelCredits });
          } catch {
            // idem
          }
        }
        if (all.counters) {
          try {
            await runTransaction(fs, async (tx) => {
              const ref = doc(fs, 'meta', META_COUNTERS_ID);
              const snap = await tx.get(ref);
              const cur = snap.exists() ? (snap.data() as Record<string, unknown>) : {};
              const next: Record<string, number> = {};
              const cloudEpoch = typeof cur.dataEpoch === 'number' ? cur.dataEpoch : 0;
              const localEpoch = typeof all.counters?.dataEpoch === 'number' ? all.counters.dataEpoch : 0;
              if (cloudEpoch === localEpoch) {
                for (const f of ['nextOrderNumber', 'nextSaleNumber', 'nextDeviceSaleNumber'] as const) {
                  const cloudVal = typeof cur[f] === 'number' ? (cur[f] as number) : 0;
                  const localVal = all.counters?.[f] as number;
                  next[f] = Math.max(cloudVal, localVal);
                }
                next.dataEpoch = cloudEpoch;
                tx.set(ref, next, { merge: true });
              }
            });
          } catch {
            // Sem rede na migração: a reserva de número cria o doc depois.
          }
        }
      } else {
        // Fila persistida (cadastro feito antes de recarregar) entra por
        // cima da leitura do servidor: recarregar não apaga o que ainda
        // não foi confirmado pela nuvem.
        const withPending = applyPendingDiffs(serverDocs, outbox, knownEpoch);
        for (const c of failed) {
          if (latest[c]) withPending.collections[c] = { ...latest[c] };
        }
        opts.onRemote(docsToDb(withPending));
      }
      setOnline(failed.length === 0);
    }
  } catch {
    // Sem rede na primeira leitura: os listeners (cache local) assumem;
    // quando a rede voltar, o servidor sincroniza sozinho.
    setOnline(false);
  } finally {
    ready = true;
    rebuild();
  }
  // Diffs que ficaram na fila persistida (aba recarregada offline, item
  // 2f): tenta enviar agora que a nuvem iniciou.
  void flushOutbox();

  const handle: CloudHandle = {
    pushDiff,
    reserveNumber,
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      for (const t of listenerTimers) clearTimeout(t);
      for (const u of unsubs) u();
      if (activeHandle === handle) activeHandle = null;
    },
  };
  activeHandle = handle;

  const onNetChange = () => {
    if (navigator.onLine) void flushOutbox();
    else setOnline(false);
  };
  window.addEventListener('online', onNetChange);
  window.addEventListener('offline', onNetChange);
  const origStop = handle.stop;
  handle.stop = () => {
    window.removeEventListener('online', onNetChange);
    window.removeEventListener('offline', onNetChange);
    origStop();
  };

  return handle;
}
