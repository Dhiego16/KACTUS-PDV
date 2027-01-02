// Lógica pura da sincronização com o Firestore — sem importar o SDK do
// Firebase, para poder ser testada no Node (tests/cloudSync.mjs).
//
// Modelo de dados (um documento por entidade, nunca o JSON inteiro num só
// documento): dois computadores editando entidades diferentes nunca se
// sobrescrevem. Edições simultâneas NA MESMA entidade resolvem por
// último-a-escrever POR CAMPO (o diff manda só os campos alterados —
// `patches`), exceto o estoque, que vai como incremento atômico
// (`stockDeltas`). Editar o MESMO campo em dois PCs ao mesmo tempo
// continua last-write-wins — documentado no README.
import type { DB } from './types';
import { defaultSettings, normalizeDB, seedDB } from './store';

export type PdvBackend = 'supabase';

/** Chave pública do Supabase íntegra: publishable nova
 * (`sb_publishable_` + sufixo) ou anon legada (JWT de 3 partes).
 * Prefixo sozinho/truncado (build de 01/01/2027 subiu só
 * "sb_publishable_" e a nuvem respondeu "Invalid API key") falha
 * fechado aqui, com erro de configuração, em vez de fingir que é
 * problema de conexão no aparelho. */
export function isValidSupabasePublicKey(key: string | undefined): boolean {
  const k = (key ?? '').trim();
  if (/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(k)) return true;
  const parts = k.split('.');
  return parts.length === 3 && parts.every((p) => /^[A-Za-z0-9_-]{10,}$/.test(p));
}

/** Backend único: Supabase (Firestore fechado em 30/12/2026, caminho
 * removido do código). VITE_PDV_BACKEND antigo é ignorado, salvo se
 * apontar para outro banco — aí falha fechado com erro explícito em
 * vez de fingir que sincroniza. Sem as variáveis do Supabase, idem. */
export function pdvBackendFromEnv(
  env: Record<string, string | undefined>,
): { backend: PdvBackend } | { error: string } {
  const raw = (env.VITE_PDV_BACKEND ?? '').trim().toLowerCase();
  if (raw && raw !== 'supabase') {
    return { error: `Backend de dados desconhecido (VITE_PDV_BACKEND="${raw}") — sincronização desligada por segurança.` };
  }
  if (!env.VITE_SUPABASE_URL || !isValidSupabasePublicKey(env.VITE_SUPABASE_ANON_KEY || env.VITE_SUPABASE_PUBLISHABLE_KEY)) {
    return { error: 'Supabase não configurado neste aparelho (faltam VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY).' };
  }
  return { backend: 'supabase' };
}

/** Coleções de entidades (um documento por entidade, id = id da entidade). */
export const COLLECTIONS = [
  'users',
  'customers',
  'products',
  'orders',
  'sales',
  'expenses',
  'cashSessions',
  'notifications',
  'compatibilities',
  'subscriptions',
  'deviceSales',
  'receivables',
  'commissionRules',
] as const;

export type CollectionName = (typeof COLLECTIONS)[number];

/** Estado visível da nuvem (selo na tela). Mesmo contrato nos dois
 * backends: fila pendente = 'syncing', escrita/leitura recusada ou
 * canal caído nunca vira 'online'. */
export type CloudStatus = 'off' | 'connecting' | 'syncing' | 'online' | 'offline' | 'error';

/** Contrato que o App conhece da camada de nuvem (Firestore ou Supabase). */
export interface CloudHandle {
  /** Empurra o diff de uma mudança local (não bloqueia; retenta sozinho). */
  pushDiff(prev: DB, next: DB): void;
  /** Reserva um número de OS/venda/venda de aparelho na nuvem (atômica).
   * `localValue` é o contador atual do aparelho (nunca reserva abaixo dele). */
  reserveNumber(kind: 'order' | 'sale' | 'deviceSale', localValue: number, localEpoch: number): Promise<number | null>;
  stop(): void;
}


export const META_SETTINGS_ID = 'settings';
export const META_COUNTERS_ID = 'counters';
/** Créditos do painel UniTV (lançamento manual, escrita da equipe). */
export const META_PANEL_CREDITS_ID = 'panelCredits';

/** Documentos da nuvem, já sem os campos internos do Firestore. */
export interface CloudDocs {
  collections: Record<string, Record<string, Record<string, unknown>>>;
  settings: Record<string, unknown> | null;
  counters: Record<string, unknown> | null;
  panelCredits: Record<string, unknown> | null;
}

export function emptyCloudDocs(): CloudDocs {
  const collections: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const c of COLLECTIONS) collections[c] = {};
  return { collections, settings: null, counters: null, panelCredits: null };
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Remove campos `undefined` (recursivo) antes de enviar ao Firestore:
 * o SDK rejeita documento com undefined (invalid-argument) e um diff
 * assim travaria a fila inteira para sempre, bloqueando todas as
 * sincronizações seguintes atrás dele.
 */
export function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => stripUndefined(v)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = stripUndefined(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Detalhe legível de um erro de sincronização, para o banner mostrar
 * ONDE falhou (coleção/operação + código do Firestore). Sem isto, o
 * selo só dizia "erro de sincronização" e não dava para distinguir
 * regra negando uma coleção de fila travada ou rede caindo.
 */
export function describeSyncError(err: unknown, context: string): string {
  const code = (err as { code?: unknown })?.code;
  const msg = (err as { message?: unknown })?.message;
  const status = (err as { status?: unknown })?.status;
  if (
    (typeof code === 'string' && code.includes('resource-exhausted')) ||
    (typeof msg === 'string' && /RESOURCE_EXHAUSTED|Quota exceeded/i.test(msg))
  ) {
    return 'Limite de uso do banco de dados atingido por hoje — salvando neste aparelho, sincroniza quando o limite resetar.';
  }
  // Supabase/PostgREST (migração 30/12/2026): mesmos cuidados do ramo
  // Firestore — erro de infra nunca vira "senha incorreta" e o selo
  // nomeia a causa sem vazar detalhe interno.
  if (typeof msg === 'string' && msg.includes('data_epoch_mismatch')) {
    return 'Os dados da loja foram limpos em outro aparelho — recarregando a base nova antes de enviar.';
  }
  if (
    code === '23505' &&
    typeof msg === 'string' &&
    /device_sales_imei|imei/i.test(msg)
  ) {
    return 'Este IMEI já tem uma venda de aparelho registrada — a venda duplicada não subiu para a nuvem. Confira o IMEI ou apague a venda repetida neste aparelho.';
  }
  if (code === '42501' || (typeof msg === 'string' && /row-level security/i.test(msg))) {
    return `${context}: escrita recusada pela permissão do banco (RLS) — salvando neste aparelho.`;
  }
  if (
    status === 401 ||
    code === 'PGRST301' ||
    (typeof msg === 'string' && /JWT (expired|invalid)|invalid JWT/i.test(msg))
  ) {
    return 'Sessão expirada — saia e entre novamente para sincronizar. Nada foi perdido neste aparelho.';
  }
  if (status === 429 || (typeof msg === 'string' && /too many requests/i.test(msg))) {
    return 'Banco de dados temporariamente limitado — salvando neste aparelho, sincroniza sozinho em seguida.';
  }
  const message = (err as { message?: unknown })?.message;
  const detail =
    typeof code === 'string' && code
      ? code
      : typeof message === 'string' && message
        ? message.slice(0, 120)
        : 'erro desconhecido';
  return `${context}: ${detail}`;
}

/** Converte o DB local no formato de documentos da nuvem. */
export function dbToDocs(db: DB): CloudDocs {
  const docs = emptyCloudDocs();
  for (const c of COLLECTIONS) {
    const arr = (db as unknown as Record<string, { id: string }[]>)[c] || [];
    for (const item of arr) {
      // O PIN NUNCA sobe para a nuvem: mesmo que um backup antigo ainda
      // traga o campo, ele é retirado aqui antes do upload.
      if (c === 'users') {
        const { pin: _pin, ...rest } = item as { pin?: string } & Record<string, unknown>;
        docs.collections[c][item.id] = stripUndefined({ ...rest });
      } else {
        // Geração dos dados: escrita de aparelho com geração antiga é
        // recusada pelas regras após a limpeza total (ver firestore.rules).
        docs.collections[c][item.id] = stripUndefined({
          ...item,
          dataEpoch: db.dataEpoch ?? 0,
        });
      }
    }
  }
  docs.settings = stripUndefined({ ...db.settings });
  docs.counters = {
    nextOrderNumber: db.nextOrderNumber,
    nextSaleNumber: db.nextSaleNumber,
    nextDeviceSaleNumber: db.nextDeviceSaleNumber ?? 1,
    dataEpoch: db.dataEpoch ?? 0,
  };
  docs.panelCredits = {
    credits: Math.max(0, Math.floor(db.panelCredits ?? 0)),
    dataEpoch: db.dataEpoch ?? 0,
  };
  return docs;
}

/** Converte os documentos da nuvem de volta para o DB local, normalizando
 * (campos antigos que faltam são completados, como no loadDB). */
export function docsToDb(docs: CloudDocs): DB {
  const partial: Record<string, unknown> = {};
  for (const c of COLLECTIONS) {
    partial[c] = Object.entries(docs.collections[c] || {})
      // Documento de sinal de vida do enviador do WhatsApp: mora na
      // coleção notifications, mas não é aviso e nunca entra na lista.
      .filter(([id]) => !(c === 'notifications' && id === '__whatsapp_enviador__'))
      .map(([, doc]) => {
      const { dataEpoch: _epoch, ...rest } = doc as Record<string, unknown>;
      return rest;
    });
  }
  if (docs.settings) partial.settings = docs.settings;
  if (docs.counters) {
    if (typeof docs.counters.nextOrderNumber === 'number') {
      partial.nextOrderNumber = docs.counters.nextOrderNumber;
    }
    if (typeof docs.counters.nextSaleNumber === 'number') {
      partial.nextSaleNumber = docs.counters.nextSaleNumber;
    }
    if (typeof docs.counters.nextDeviceSaleNumber === 'number') {
      partial.nextDeviceSaleNumber = docs.counters.nextDeviceSaleNumber;
    }
    if (typeof docs.counters.dataEpoch === 'number') {
      partial.dataEpoch = docs.counters.dataEpoch;
    }
  }
  if (docs.panelCredits && typeof docs.panelCredits.credits === 'number') {
    partial.panelCredits = docs.panelCredits.credits;
  }
  return normalizeDB(partial);
}

export interface DocChange {
  collection: string;
  id: string;
  data: Record<string, unknown>;
}

/** Baixa de estoque como delta (Fase 2, item 2e): aplicado na nuvem com
 * FieldValue.increment(), para dois PCs baixando o mesmo produto ao mesmo
 * tempo não perderem um decremento. */
export interface StockDelta {
  id: string;
  /** next.stock − prev.stock (negativo na baixa, positivo na devolução). */
  delta: number;
}

/** Id único de um diff (idempotência da fila offline, 30/12/2026):
 * reenvio após timeout/reload carrega o MESMO id, para o servidor
 * reconhecer o que já aplicou (delta de estoque não baixa em dobro). */
export function newDiffId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `diff-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface Diff {
  /** Idempotência: nasce com o diff e sobrevive na fila persistida.
   * Opcional só para fila antiga (sem id) continuar legível — o
   * parseOutbox atribui um na carga. */
  id?: string;
  /** Geração dos dados em que a mudança nasceu. Diff de geração antiga
   * (fila offline de antes da limpeza total) é descartado, nunca enviado. */
  dataEpoch: number;
  /** Documentos novos (vão inteiros, com setDoc). */
  upserts: DocChange[];
  /** Documentos que já existiam: só os campos que mudaram (updateDoc).
   * Antes todo doc alterado ia inteiro com setDoc, então duas edições
   * simultâneas em campos diferentes da mesma entidade se sobrescreviam. */
  patches: DocChange[];
  /** Estoque: só o delta (incremento atômico, não o doc inteiro). */
  stockDeltas: StockDelta[];
  /** Documentos removidos no local e que devem ser apagados na nuvem. */
  deletes: { collection: string; id: string }[];
  /** Configurações da loja alteradas (null = sem mudança). */
  settings: Record<string, unknown> | null;
  /** Créditos do painel alterados (null = sem mudança). */
  panelCredits: number | null;
}

/**
 * Diferença entre o DB anterior e o novo, por entidade.
 * Os contadores (nextOrderNumber/nextSaleNumber/nextDeviceSaleNumber)
 * NÃO entram no diff: eles
 * são gerenciados só pela transação de reserva (cloud.ts), para dois
 * computadores nunca criarem duas OS com o mesmo número.
 *
 * Desenho Fase 2 (2e) — o diff distingue três casos para um doc que já
 * existia:
 * - só o estoque do produto mudou → `stockDeltas` (incremento atômico);
 * - outros campos mudaram → `patches` (só os campos alterados);
 * - doc novo → `upserts` (documento inteiro, como antes).
 */
export function diffDB(prev: DB, next: DB): Diff {
  const prevDocs = dbToDocs(prev);
  const nextDocs = dbToDocs(next);
  const upserts: DocChange[] = [];
  const patches: DocChange[] = [];
  const stockDeltas: StockDelta[] = [];
  const deletes: { collection: string; id: string }[] = [];
  for (const c of COLLECTIONS) {
    const p = prevDocs.collections[c];
    const n = nextDocs.collections[c];
    for (const id of Object.keys(n)) {
      if (!(id in p)) {
        upserts.push({ collection: c, id, data: n[id] });
        continue;
      }
      if (deepEqual(p[id], n[id])) continue;
      if (c === 'products') {
        const delta = stockOnlyDelta(p[id], n[id]);
        if (delta !== null) {
          stockDeltas.push({ id, delta });
          continue;
        }
      }
      patches.push({ collection: c, id, data: changedFields(p[id], n[id]) });
    }
    for (const id of Object.keys(p)) {
      if (!(id in n)) deletes.push({ collection: c, id });
    }
  }
  const settings = deepEqual(prev.settings, next.settings)
    ? null
    : { ...next.settings };
  const panelCredits =
    (prev.panelCredits ?? 0) === (next.panelCredits ?? 0)
      ? null
      : Math.max(0, Math.floor(next.panelCredits ?? 0));
  return { id: newDiffId(), dataEpoch: next.dataEpoch ?? 0, upserts, patches, stockDeltas, deletes, settings, panelCredits };
}

/** Campos que mudaram entre duas versões do mesmo documento. */
export function changedFields(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(next)) {
    if (!deepEqual(prev[k], next[k])) out[k] = next[k];
  }
  return out;
}

/**
 * Delta de estoque quando SÓ o estoque mudou: retorna
 * next.stock − prev.stock; null quando outro campo também mudou (aí a
 * mudança vai como patch, com o estoque junto — last-write-wins nesse
 * caso, documentado no README).
 */
export function stockOnlyDelta(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): number | null {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const k of keys) {
    if (k === 'stock') continue;
    if (!deepEqual(prev[k], next[k])) return null;
  }
  if (typeof prev.stock !== 'number' || typeof next.stock !== 'number') {
    return null;
  }
  return next.stock - prev.stock;
}

/** Plano de escritas do Firestore para um diff (lógica pura, testável):
 * - upsert (doc novo) → set do documento inteiro;
 * - patch (doc existente) → update só dos campos alterados;
 * - stockDelta → update com FieldValue.increment(delta) no estoque;
 * - delete → delete do documento.
 * O `settings` do diff continua sendo tratado à parte (cloud.ts). */
export type DiffWrite =
  | { kind: 'set'; collection: string; id: string; data: Record<string, unknown> }
  | { kind: 'update'; collection: string; id: string; data: Record<string, unknown> }
  | { kind: 'increment'; collection: string; id: string; field: 'stock'; delta: number; dataEpoch: number }
  | { kind: 'delete'; collection: string; id: string };

export function diffToWrites(d: Diff): DiffWrite[] {
  const writes: DiffWrite[] = [];
  for (const u of d.upserts) {
    writes.push({ kind: 'set', collection: u.collection, id: u.id, data: u.data });
  }
  for (const p of d.patches) {
    // Patch carrega a geração do diff: sem ela, a regra epochOk depende
    // do dataEpoch que já está no doc da nuvem — doc legado sem época,
    // ou recriado pelo fallback merge, seria recusado para sempre com
    // a geração atual > 0 e travaria a fila inteira atrás dele.
    writes.push({
      kind: 'update',
      collection: p.collection,
      id: p.id,
      data: { ...p.data, dataEpoch: d.dataEpoch ?? 0 },
    });
  }
  for (const s of d.stockDeltas) {
    writes.push({ kind: 'increment', collection: 'products', id: s.id, field: 'stock', delta: s.delta, dataEpoch: d.dataEpoch ?? 0 });
  }
  for (const del of d.deletes) {
    writes.push({ kind: 'delete', collection: del.collection, id: del.id });
  }
  return writes;
}

/**
 * Escritas em lotes para o WriteBatch do Firestore (máx. 500 por lote;
 * 400 dá folga). Defeito de 29/12/2026: a importação do SHOficina gerou
 * um diff de 11.325 escritas e o envio era um-a-um com await — minutos
 * de envio com o selo dizendo "sincronizado". A aba da importação fechou
 * no meio e a nuvem ficou com exatamente os primeiros 5.000 clientes,
 * 0 produtos e 0 OS (clientes vêm primeiro no diff). Em lotes, a mesma
 * importação sobe em segundos.
 */
export const WRITE_BATCH_SIZE = 400;

export function chunkWrites<T>(writes: T[], size: number = WRITE_BATCH_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < writes.length; i += size) {
    chunks.push(writes.slice(i, i + size));
  }
  return chunks;
}

/** Quantos registros ainda faltam subir (para o selo "enviando X…"). */
export function pendingWriteCount(diffs: Diff[]): number {
  let total = 0;
  for (const d of diffs) {
    total += d.upserts.length + d.patches.length + d.stockDeltas.length + d.deletes.length;
    if (d.settings !== null) total += 1;
    if (typeof d.panelCredits === 'number') total += 1;
  }
  return total;
}

/**
 * O cache persistente deste aparelho está completo para a coleção?
 * Cache parcial (ex.: 5.000 de 6.814 clientes) NÃO pode ser servido como
 * se fosse a base inteira: a abertura confere a contagem no servidor
 * (agregação barata) e só usa o cache se os números fecharem.
 */
export function cacheIsComplete(cacheSize: number, serverCount: number): boolean {
  return cacheSize > 0 && cacheSize === serverCount;
}

/** Chave versionada da fila offline persistida (Fase 2, item 2f). */
export const OUTBOX_STORAGE_KEY = 'kactus-pdv-outbox-v1';

/** Fila offline é POR BACKEND (migração Supabase, 30/12/2026): diff
 * pendente do Firestore nunca é despejado no Supabase nem o contrário
 * (rollback não mistura bases). Firestore mantém a chave histórica. */
export function outboxStorageKey(_backend: 'supabase' = 'supabase'): string {
  return `${OUTBOX_STORAGE_KEY}:supabase`;
}

/** Lançado quando a nuvem já está numa geração nova (limpeza total feita
 * em outro aparelho): criar OS/venda com o contador antigo reusaria
 * número e ressuscitaria dado apagado. Quem chama avisa e aborta.
 * Mora aqui (lógica pura) para os dois backends lançarem a MESMA classe
 * e o `instanceof` das telas valer nos dois. */
export class DataEpochChangedError extends Error {
  constructor() {
    super('Os dados da loja foram limpos em outro aparelho. Aguarde a sincronização e tente de novo.');
    this.name = 'DataEpochChangedError';
  }
}

/** Serializa a fila para o localStorage (JSON com versão). */
export function serializeOutbox(outbox: Diff[]): string {
  return JSON.stringify({ v: 1, diffs: outbox });
}

/**
 * Lê a fila persistida: qualquer conteúdo inválido (JSON quebrado, versão
 * diferente, forma errada) volta como fila vazia — nunca trava a abertura
 * do app por causa de um localStorage corrompido. Diffs sem os campos
 * novos (patches/stockDeltas) ganham os padrões vazios.
 */
export function parseOutbox(raw: string | null): Diff[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { v?: unknown; diffs?: unknown };
    if (parsed.v !== 1 || !Array.isArray(parsed.diffs)) return [];
    return parsed.diffs
      .filter(
        (d): d is Diff =>
          !!d &&
          typeof d === 'object' &&
          Array.isArray((d as Diff).upserts) &&
          Array.isArray((d as Diff).deletes),
      )
      .map((d) => ({
        // Fila antiga sem id ganha um na carga (e ele persiste no
        // próximo serialize): reenvio passa a ser reconhecível.
        id: typeof (d as Diff).id === 'string' && (d as Diff).id ? (d as Diff).id : newDiffId(),
        dataEpoch:
          typeof (d as Diff).dataEpoch === 'number' ? (d as Diff).dataEpoch : 0,
        upserts: d.upserts,
        patches: Array.isArray(d.patches) ? d.patches : [],
        stockDeltas: Array.isArray(d.stockDeltas) ? d.stockDeltas : [],
        deletes: d.deletes,
        settings: d.settings ?? null,
        panelCredits: typeof d.panelCredits === 'number' ? d.panelCredits : null,
      }));
  } catch {
    return [];
  }
}

/**
 * Aplica os diffs ainda pendentes na fila (outbox) por cima dos
 * documentos vindos da nuvem, ANTES de montar o DB local.
 *
 * Sem isto, um snapshot remoto que chega enquanto a escrita local ainda
 * não foi confirmada (fila atrás de um diff que falhou, escrita negada
 * pelas regras, aparelho offline) remontava o DB sem o registro recém-
 * salvo e apagava ele da tela e do localStorage — foi o defeito do
 * cadastro manual de compatibilidade em 27/12/2026: salvava, mostrava
 * "sincronizado", mas a busca já não achava e recarregar não trazia.
 * O registro pendente continua visível até a nuvem confirmar (aí o
 * snapshot já traz o documento e o diff sai da fila) ou até a geração
 * mudar (diff de outra geração é ignorado aqui e descartado na fila).
 */
export function applyPendingDiffs(
  docs: CloudDocs,
  diffs: Diff[],
  epoch?: number,
): CloudDocs {
  const pending = diffs.filter(
    (d) => epoch === undefined || (d.dataEpoch ?? 0) === epoch,
  );
  if (pending.length === 0) return docs;
  const collections: CloudDocs['collections'] = {};
  for (const c of COLLECTIONS) {
    collections[c] = { ...(docs.collections[c] || {}) };
  }
  let settings = docs.settings;
  let panelCredits = docs.panelCredits;
  for (const d of pending) {
    for (const u of d.upserts) {
      if (!collections[u.collection]) collections[u.collection] = {};
      collections[u.collection][u.id] = { ...u.data };
    }
    for (const p of d.patches) {
      if (!collections[p.collection]) collections[p.collection] = {};
      collections[p.collection][p.id] = {
        ...(collections[p.collection][p.id] || {}),
        ...p.data,
      };
    }
    for (const s of d.stockDeltas) {
      const prod = collections['products']?.[s.id];
      if (prod && typeof prod.stock === 'number') {
        collections['products'][s.id] = { ...prod, stock: prod.stock + s.delta };
      }
    }
    for (const del of d.deletes) {
      if (collections[del.collection]) delete collections[del.collection][del.id];
    }
    if (d.settings !== null) settings = { ...d.settings };
    if (typeof d.panelCredits === 'number') {
      panelCredits = { credits: d.panelCredits, dataEpoch: d.dataEpoch ?? 0 };
    }
  }
  return { collections, settings, counters: docs.counters, panelCredits };
}

/** Registros que um diff toca (coleção/id; settings vira meta/settings).
 * Usado para não enviar um diff posterior do MESMO registro enquanto um
 * anterior está recusado na fila — create preso + delete enviado +
 * create retentado depois ressuscitaria o registro apagado. */
export function diffTouchedKeys(d: Diff): string[] {
  const keys = new Set<string>();
  for (const u of d.upserts) keys.add(`${u.collection}/${u.id}`);
  for (const p of d.patches) keys.add(`${p.collection}/${p.id}`);
  for (const s of d.stockDeltas) keys.add(`products/${s.id}`);
  for (const del of d.deletes) keys.add(`${del.collection}/${del.id}`);
  if (d.settings !== null) keys.add('meta/settings');
  if (typeof d.panelCredits === 'number') keys.add('meta/panelCredits');
  return [...keys];
}

/**
 * Recarimba um diff SÓ de compatibilidades para a geração atual.
 *
 * Compatibilidade confirmada na loja é conhecimento do balcão: a
 * limpeza total preserva os documentos e o servidor recarimba a
 * geração deles (api/reset-data). Um cadastro preso na fila com época
 * antiga (aparelho que ainda não tinha lido meta/counters, fila de
 * antes da limpeza) seria recusado para sempre por epochOk — recarimbar
 * é seguro e é o mesmo tratamento que o servidor dá aos preservados.
 * Diff que toca qualquer outra coleção ou settings NÃO é recarimbado
 * (retorna null): dado de loja de geração antiga continua descartado,
 * para nunca ressuscitar registro apagado na limpeza.
 */
export function restampCompatibilitiesDiff(d: Diff, epoch: number): Diff | null {
  if (d.settings !== null || typeof d.panelCredits === 'number' || d.stockDeltas.length > 0) return null;
  const onlyCompat = (c: string) => c === 'compatibilities';
  if (!d.upserts.every((u) => onlyCompat(u.collection))) return null;
  if (!d.patches.every((p) => onlyCompat(p.collection))) return null;
  if (!d.deletes.every((del) => onlyCompat(del.collection))) return null;
  if (d.upserts.length + d.patches.length + d.deletes.length === 0) return null;
  return {
    ...d,
    dataEpoch: epoch,
    upserts: d.upserts.map((u) => ({ ...u, data: { ...u.data, dataEpoch: epoch } })),
    patches: d.patches.map((p) => ({ ...p, data: { ...p.data, dataEpoch: epoch } })),
  };
}

export function diffIsEmpty(d: Diff): boolean {
  return (
    d.upserts.length === 0 &&
    d.patches.length === 0 &&
    d.stockDeltas.length === 0 &&
    d.deletes.length === 0 &&
    d.settings === null &&
    typeof d.panelCredits !== 'number'
  );
}

/** Verdadeiro quando o DB tem dados além do seed (OS, vendas, clientes...),
 * ou contadores/settings diferentes do padrão. */
export function localHasData(db: DB): boolean {
  const seed = seedDB();
  for (const c of COLLECTIONS) {
    const arr = (db as unknown as Record<string, unknown[]>)[c] || [];
    if (arr.length !== (seed as unknown as Record<string, unknown[]>)[c].length) return true;
    if (arr.length > 0) {
      const seedArr = (seed as unknown as Record<string, { id: string }[]>)[c];
      if (!deepEqual(arr, seedArr)) return true;
    }
  }
  if (
    db.nextOrderNumber !== seed.nextOrderNumber ||
    db.nextSaleNumber !== seed.nextSaleNumber ||
    (db.nextDeviceSaleNumber ?? 1) !== seed.nextDeviceSaleNumber ||
    (db.panelCredits ?? 0) !== 0
  ) {
    return true;
  }
  return !deepEqual(db.settings, defaultSettings());
}

/** A nuvem está vazia quando não há nenhum documento em nenhuma coleção
 * nem nos documentos de meta. */
export function cloudIsEmpty(docs: CloudDocs): boolean {
  if (docs.settings !== null || docs.counters !== null || docs.panelCredits !== null) return false;
  for (const c of COLLECTIONS) {
    if (Object.keys(docs.collections[c] || {}).length > 0) return false;
  }
  return true;
}

/**
 * Decisão da primeira sincronização:
 * - nuvem vazia → 'upload' (envia o local uma vez; vale também para o
 *   seed, que inicializa a nuvem para os outros aparelhos);
 * - nuvem com dados → 'download' (a nuvem prevalece, o local vira cache).
 */
export function decideMigration(cloudEmpty: boolean): 'upload' | 'download' {
  return cloudEmpty ? 'upload' : 'download';
}

/**
 * Próximo número a reservar (OS ou venda): o maior entre o valor da nuvem,
 * o contador local do aparelho e o inicial. O local nunca fica abaixo do
 * que o aparelho já usou — sem isso, um aparelho que criou OS offline
 * poderia reservar um número que ele mesmo já usou.
 */
export function nextCounterValue(
  cloudValue: number | null,
  localValue: number,
  fallback: number,
): number {
  return Math.max(cloudValue ?? fallback, localValue, fallback);
}

/**
 * Aplica o DB remoto sobre o local. A nuvem é a fonte da verdade para as
 * entidades e as configurações; os contadores ficam com o MAIOR valor entre
 * local e nuvem, para um aparelho que criou OS offline não voltar o
 * contador para trás quando a nuvem sincronizar.
 */
/** Próximo número de OS manual: sequência única com o SHOficina.
 * Importou/sincronizou OS 10543, a próxima manual é 10544 — o contador
 * nunca fica atrás do maior número existente (pedido do Dhiego em
 * 02/01/2027, depois de a manual de teste sair 1003). */
export function nextOrderNumberAfter(
  orders: ReadonlyArray<{ number: number }>,
  counter: number,
): number {
  let maior = 1000;
  for (const o of orders) if (o.number > maior) maior = o.number;
  return Math.max(counter || 1001, maior + 1, 1001);
}

export function applyRemoteDB(local: DB, remote: DB): DB {
  const localEpoch = local.dataEpoch ?? 0;
  const remoteEpoch = remote.dataEpoch ?? 0;
  // Limpeza total em outro aparelho: a geração nova manda inteira —
  // entidades vazias e contadores zerados, sem o máximo ressuscitar
  // 1009/5006. Snapshot de geração antiga (cache atrasado) é ignorado.
  if (remoteEpoch > localEpoch) return { ...remote };
  if (remoteEpoch < localEpoch) return local;
  return {
    ...remote,
    nextOrderNumber: nextOrderNumberAfter(
      remote.orders,
      Math.max(local.nextOrderNumber, remote.nextOrderNumber),
    ),
    nextSaleNumber: Math.max(local.nextSaleNumber, remote.nextSaleNumber),
    nextDeviceSaleNumber: Math.max(
      local.nextDeviceSaleNumber ?? 1,
      remote.nextDeviceSaleNumber ?? 1,
    ),
  };
}

/** DB local após a limpeza total: apaga os dados da loja e zera a
 * numeração, preservando equipe, configurações e as compatibilidades
 * confirmadas na loja (conhecimento do balcão, não registro de venda). */
export function clearedDB(db: DB, dataEpoch: number): DB {
  return {
    ...db,
    subscriptions: [],
    deviceSales: [],
    panelCredits: 0,
    customers: [],
    products: [],
    orders: [],
    sales: [],
    expenses: [],
    cashSessions: [],
    notifications: [],
    nextOrderNumber: 1001,
    nextSaleNumber: 5001,
    nextDeviceSaleNumber: 1,
    dataEpoch,
  };
}
