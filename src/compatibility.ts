// Compatibilidade de capinha e película (pedido do Dhiego em 27/12/2026):
// cliente chega com um modelo, não tem a capa/película exata na loja e a
// atendente precisa saber quais outros modelos servem.
//
// Dois tipos separados, porque a compatibilidade difere:
// - capa: exige mesmo corpo, botões e recorte de câmera;
// - película: depende do tamanho da tela e do furo de câmera/sensor.
//
// A base inicial (BASE_COMPATIBILITIES) é dado de referência do sistema,
// pesquisado em fontes públicas de compatibilidade (ver relatório da
// entrega). Equivalência duvidosa nunca entra como certa: nível de
// confiança e observação prática acompanham cada grupo. O que a loja
// confirmar no balcão entra como cadastro manual (coleção
// `compatibilities` do DB, sincronizada) e aparece marcado como
// "Confirmado na loja".
import type { Compatibility, Product } from './types';

export type CompatKind = 'capa' | 'pelicula';

export const COMPAT_KIND_LABEL: Record<CompatKind, string> = {
  capa: 'Capinha',
  pelicula: 'Película',
};

export const CONFIDENCE_LABEL: Record<Compatibility['confidence'], string> = {
  alta: 'Serve igual',
  media: 'Serve com ressalva',
};

/** Normaliza nome de modelo para busca: minúsculas, sem acento, espaços
 * únicos. "Galaxy A15", "galaxy  a15" e "GALAXY A15" viram o mesmo. */
export function normalizeModel(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Apelidos comuns no balcão: o cliente fala "A15", a base guarda
 * "Galaxy A15". A busca casa por trecho normalizado, então apelido só
 * entra onde o trecho não resolve (ex.: "iphone xr" x "iPhone XR"). */
export function modelMatches(model: string, query: string): boolean {
  const m = normalizeModel(model);
  const q = normalizeModel(query);
  if (!q) return false;
  if (m.includes(q)) return true;
  // Todas as palavras da busca presentes no modelo, em qualquer ordem
  // ("a15 galaxy" acha "Galaxy A15").
  return q.split(' ').every((w) => m.includes(w));
}

/** Todos os modelos conhecidos (base + cadastro da loja), sem repetir,
 * para as sugestões enquanto digita. */
export function knownModels(entries: Compatibility[]): string[] {
  const seen = new Map<string, string>();
  for (const e of entries) {
    for (const model of e.models) {
      const key = normalizeModel(model);
      if (key && !seen.has(key)) seen.set(key, model);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export function suggestModels(entries: Compatibility[], query: string, limit = 8): string[] {
  const q = query.trim();
  if (!q) return [];
  return knownModels(entries)
    .filter((m) => modelMatches(m, q))
    .slice(0, limit);
}

export interface CompatResult {
  entry: Compatibility;
  /** Modelos do grupo diferentes do buscado — os que podem servir. */
  equivalents: string[];
}

/** Equivalências de um tipo para o modelo buscado. Casa o modelo exato
 * (normalizado) dentro do grupo; trecho parcial não afirma equivalência. */
export function findCompatibilities(
  entries: Compatibility[],
  kind: CompatKind,
  model: string,
): CompatResult[] {
  const q = normalizeModel(model);
  if (!q) return [];
  const out: CompatResult[] = [];
  for (const entry of entries) {
    if (entry.kind !== kind) continue;
    if (!entry.models.some((m) => normalizeModel(m) === q)) continue;
    out.push({
      entry,
      equivalents: entry.models.filter((m) => normalizeModel(m) !== q),
    });
  }
  // Confirmado na loja primeiro, depois confiança alta.
  return out.sort((a, b) => {
    const loja = Number(b.entry.source === 'loja') - Number(a.entry.source === 'loja');
    if (loja !== 0) return loja;
    return Number(b.entry.confidence === 'alta') - Number(a.entry.confidence === 'alta');
  });
}

export function modelKnown(entries: Compatibility[], model: string): boolean {
  const q = normalizeModel(model);
  return !!q && entries.some((e) => e.models.some((m) => normalizeModel(m) === q));
}

/** Produto do estoque que parece ser a capa/película de um modelo
 * equivalente: nome do produto contém o modelo (normalizado) e a palavra
 * do tipo (capa/capinha ou película). Sem certeza de nome, não destaca. */
export function stockMatch(
  products: Product[],
  kind: CompatKind,
  model: string,
): Product | undefined {
  const m = normalizeModel(model);
  if (!m) return undefined;
  const words = kind === 'capa' ? ['capa', 'capinha'] : ['pelicula'];
  // Sufixo que muda o aparelho: "iPhone 13" não pode casar produto
  // "iPhone 13 Pro Max", nem "Galaxy A03" casar "Galaxy A03s".
  const suffixes = ['pro', 'max', 'plus', 'ultra', 'fe', 's', '5g', '4g', 'x', 'lite', 'neo'];
  const modelTokens = m.split(' ');
  return products.find((p) => {
    if (p.stock <= 0) return false;
    const name = normalizeModel(p.name);
    if (!words.some((w) => name.split(' ').includes(w))) return false;
    const tokens = name.split(' ');
    for (let i = 0; i + modelTokens.length <= tokens.length; i++) {
      if (!modelTokens.every((t, j) => tokens[i + j] === t)) continue;
      const next = tokens[i + modelTokens.length];
      if (next && suffixes.includes(next)) continue;
      return true;
    }
    return false;
  });
}

/** Base inicial de referência. Preenchida a partir da pesquisa em fontes
 * públicas; cada grupo tem confiança e observação quando há diferença. */
export const BASE_COMPATIBILITIES: Compatibility[] = [
  { id: 'base-1', kind: 'capa', models: ['Galaxy A15', 'Galaxy A15 5G'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-2', kind: 'capa', models: ['Galaxy A15', 'Galaxy A25'], confidence: 'media', note: 'A25 é levemente maior; em capa rígida pode apertar. Preferir flexível e provar botões e digital lateral.', source: 'base', createdAt: '' },
  { id: 'base-3', kind: 'capa', models: ['Galaxy A16', 'Galaxy A17', 'Galaxy A26'], confidence: 'media', note: 'Conferir módulo de câmera e botão lateral antes de vender.', source: 'base', createdAt: '' },
  { id: 'base-4', kind: 'capa', models: ['Galaxy S24 FE', 'Galaxy S25 FE'], confidence: 'media', note: 'Conferir furo de câmera e botões; gerações FE mudam detalhe de moldura.', source: 'base', createdAt: '' },
  { id: 'base-5', kind: 'capa', models: ['Moto G04', 'Moto G04s', 'Moto E14', 'Moto G24'], confidence: 'alta', note: 'Não incluir Moto G24 Power na capa: é mais grosso.', source: 'base', createdAt: '' },
  { id: 'base-6', kind: 'capa', models: ['Moto G54', 'Moto G64'], confidence: 'alta', note: 'Não serve em Moto G52, G53 ou G84.', source: 'base', createdAt: '' },
  { id: 'base-7', kind: 'capa', models: ['Moto G05', 'Moto E15'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-8', kind: 'capa', models: ['Moto Edge 50 Fusion', 'Moto G85'], confidence: 'alta', note: 'Mesmo aparelho com dois nomes.', source: 'base', createdAt: '' },
  { id: 'base-9', kind: 'capa', models: ['Moto G22', 'Moto E32', 'Moto E32s'], confidence: 'media', note: 'Conferir furo de câmera e digital lateral.', source: 'base', createdAt: '' },
  { id: 'base-10', kind: 'capa', models: ['Moto G13', 'Moto G23', 'Moto G53'], confidence: 'media', note: 'Conferir módulo de câmera antes de vender.', source: 'base', createdAt: '' },
  { id: 'base-11', kind: 'capa', models: ['Moto G34', 'Moto G45'], confidence: 'media', note: 'Conferir câmera e botões antes de vender.', source: 'base', createdAt: '' },
  { id: 'base-12', kind: 'capa', models: ['Redmi 13C', 'Poco C65'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-13', kind: 'capa', models: ['Redmi 14C', 'Poco C75'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-14', kind: 'capa', models: ['Redmi Note 13 Pro 4G', 'Poco M6 Pro 4G'], confidence: 'alta', note: 'Não confundir com Poco M6 Pro 5G, que é outro aparelho.', source: 'base', createdAt: '' },
  { id: 'base-15', kind: 'capa', models: ['Redmi Note 13 Pro 5G', 'Poco X6'], confidence: 'alta', note: 'É o Poco X6 normal, não o X6 Pro.', source: 'base', createdAt: '' },
  { id: 'base-16', kind: 'capa', models: ['Redmi 13', 'Poco M6'], confidence: 'media', note: 'Conferir se é Redmi 13 sem Note e sem C.', source: 'base', createdAt: '' },
  { id: 'base-17', kind: 'capa', models: ['Redmi Note 14 Pro 4G', 'Redmi Note 14 Pro 5G', 'Redmi Note 14 Pro+', 'Poco X7'], confidence: 'media', note: 'Preferir capa com furo de câmera aberto e provar botões.', source: 'base', createdAt: '' },
  { id: 'base-18', kind: 'capa', models: ['Redmi Note 11', 'Redmi Note 11S', 'Redmi Note 12S'], confidence: 'media', note: 'Conferir furo de câmera e flash.', source: 'base', createdAt: '' },
  { id: 'base-19', kind: 'capa', models: ['Redmi Note 12 5G', 'Poco X5'], confidence: 'media', note: 'Redmi Note 12 4G é outro corpo e não entra na capa.', source: 'base', createdAt: '' },
  { id: 'base-20', kind: 'capa', models: ['Redmi Note 12 Pro 5G', 'Poco X5 Pro'], confidence: 'media', note: 'Conferir módulo de câmera.', source: 'base', createdAt: '' },
  { id: 'base-21', kind: 'capa', models: ['Redmi 12C', 'Redmi 11A', 'Poco C55'], confidence: 'media', note: 'Conferir furo de câmera antes de vender.', source: 'base', createdAt: '' },
  { id: 'base-22', kind: 'capa', models: ['Poco X3', 'Poco X3 Pro', 'Poco X3 NFC'], confidence: 'media', note: 'Conferir furo de câmera.', source: 'base', createdAt: '' },
  { id: 'base-23', kind: 'capa', models: ['Redmi A3', 'Redmi A3x'], confidence: 'media', note: 'Conferir câmera e botões antes de vender.', source: 'base', createdAt: '' },
  { id: 'base-24', kind: 'capa', models: ['iPhone 12', 'iPhone 12 Pro'], confidence: 'media', note: 'Câmera do Pro é maior; preferir capa com furo de câmera aberto.', source: 'base', createdAt: '' },
  { id: 'base-25', kind: 'capa', models: ['Realme Note 50', 'Realme C51', 'Realme C53'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-26', kind: 'capa', models: ['Realme C61', 'Realme C63'], confidence: 'alta', note: 'Só o C63 4G; o C63 5G é outro aparelho.', source: 'base', createdAt: '' },
  { id: 'base-27', kind: 'capa', models: ['Infinix Smart 8', 'Infinix Hot 40i'], confidence: 'media', note: 'Conferir câmera e digital lateral.', source: 'base', createdAt: '' },
  { id: 'base-28', kind: 'capa', models: ['Infinix Smart 9', 'Infinix Hot 50i'], confidence: 'media', note: 'Conferir câmera e botões antes de vender.', source: 'base', createdAt: '' },
  { id: 'base-29', kind: 'capa', models: ['Infinix Hot 40', 'Infinix Hot 40 Pro'], confidence: 'media', note: 'Conferir módulo de câmera.', source: 'base', createdAt: '' },
  { id: 'base-30', kind: 'pelicula', models: ['Galaxy A03', 'Galaxy A03s', 'Galaxy A03 Core', 'Galaxy A04e', 'Galaxy A04', 'Galaxy A04 Core'], confidence: 'alta', note: 'Conferir recorte de sensor em película 3D com borda preta.', source: 'base', createdAt: '' },
  { id: 'base-31', kind: 'pelicula', models: ['Galaxy A15', 'Galaxy M15', 'Galaxy A24', 'Galaxy A25'], confidence: 'media', note: 'Vale para película 3D/cerâmica genérica; recorte exato de hidrogel pode não cruzar. Testar digital na tela.', source: 'base', createdAt: '' },
  { id: 'base-32', kind: 'pelicula', models: ['Galaxy A52', 'Galaxy A52 5G', 'Galaxy A52s'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-33', kind: 'pelicula', models: ['Galaxy A22', 'Galaxy M32'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-34', kind: 'pelicula', models: ['Galaxy A20', 'Galaxy A30', 'Galaxy A30s', 'Galaxy A50', 'Galaxy A50s'], confidence: 'media', note: 'Conferir notch em gota antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-35', kind: 'pelicula', models: ['Moto E14', 'Moto E32', 'Moto E22s', 'Moto G04', 'Moto G04s', 'Moto G22', 'Moto G24', 'Moto G24 Power'], confidence: 'media', note: 'Conferir posição do furo de câmera. Na película o G24 Power entra; na capa, não.', source: 'base', createdAt: '' },
  { id: 'base-36', kind: 'pelicula', models: ['Moto G14', 'Moto G32', 'Moto G52', 'Moto G54', 'Moto G55', 'Moto G62', 'Moto G64', 'Moto G72', 'Moto G73', 'Moto G82', 'Moto G84'], confidence: 'media', note: 'Película de privacidade pode atrapalhar digital sob a tela. Conferir furo e borda.', source: 'base', createdAt: '' },
  { id: 'base-37', kind: 'pelicula', models: ['Moto G10', 'Moto G20', 'Moto G30', 'Moto G50', 'Moto E7 Plus'], confidence: 'media', note: 'Conferir furo de câmera antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-38', kind: 'pelicula', models: ['Moto G41', 'Moto G42'], confidence: 'media', note: 'Conferir furo de câmera antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-39', kind: 'pelicula', models: ['Redmi 12', 'Redmi 13', 'Redmi Note 12R', 'Redmi Note 13R', 'Poco M6', 'Poco M6 Pro 5G'], confidence: 'media', note: 'Não confundir Poco M6 Pro 5G com o 4G, que é outra tela.', source: 'base', createdAt: '' },
  { id: 'base-40', kind: 'pelicula', models: ['Redmi Note 12', 'Redmi Note 12 5G', 'Poco X5'], confidence: 'media', note: 'Mesmo tamanho de película; na capa, Note 12 4G é diferente.', source: 'base', createdAt: '' },
  { id: 'base-41', kind: 'pelicula', models: ['Redmi Note 12 Pro 5G', 'Poco X5 Pro'], confidence: 'media', note: 'Conferir furo de câmera antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-42', kind: 'pelicula', models: ['Redmi 10C', 'Redmi 12C'], confidence: 'media', note: 'Conferir furo de câmera antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-43', kind: 'pelicula', models: ['Redmi Note 10', 'Redmi Note 10S'], confidence: 'media', note: 'Conferir furo de câmera antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-44', kind: 'pelicula', models: ['Redmi Note 9S', 'Redmi Note 9 Pro'], confidence: 'media', note: 'Conferir furo de câmera antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-45', kind: 'pelicula', models: ['Redmi 13C', 'Poco C65'], confidence: 'media', note: 'Mesma tela do mesmo corpo; conferir furo de câmera.', source: 'base', createdAt: '' },
  { id: 'base-46', kind: 'pelicula', models: ['iPhone 13', 'iPhone 13 Pro', 'iPhone 14', 'iPhone 16e'], confidence: 'alta', note: 'Não estender para iPhone 12 em película 3D com borda.', source: 'base', createdAt: '' },
  { id: 'base-47', kind: 'pelicula', models: ['iPhone 12', 'iPhone 12 Pro'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-48', kind: 'pelicula', models: ['iPhone XR', 'iPhone 11'], confidence: 'alta', note: 'Mesmo vidro; na capa são diferentes.', source: 'base', createdAt: '' },
  { id: 'base-49', kind: 'pelicula', models: ['iPhone X', 'iPhone XS', 'iPhone 11 Pro'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-50', kind: 'pelicula', models: ['iPhone XS Max', 'iPhone 11 Pro Max'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-51', kind: 'pelicula', models: ['iPhone 7', 'iPhone 8', 'iPhone SE 2020', 'iPhone SE 2022'], confidence: 'alta', note: 'iPhone SE 2016 é menor e não entra.', source: 'base', createdAt: '' },
  { id: 'base-52', kind: 'pelicula', models: ['iPhone 13 Pro Max', 'iPhone 14 Plus'], confidence: 'media', note: 'Conferir notch e bordas antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-53', kind: 'pelicula', models: ['iPhone 14 Pro Max', 'iPhone 15 Plus', 'iPhone 16 Plus'], confidence: 'media', note: 'Conferir borda preta 3D antes de aplicar.', source: 'base', createdAt: '' },
  { id: 'base-54', kind: 'pelicula', models: ['Realme C51', 'Realme C53', 'Realme Note 50'], confidence: 'alta', note: '', source: 'base', createdAt: '' },
  { id: 'base-55', kind: 'pelicula', models: ['Infinix Hot 50i', 'Infinix Smart 9', 'Infinix Smart 8', 'Infinix Hot 40i'], confidence: 'media', note: 'Conferir furo de câmera e sensor antes de aplicar.', source: 'base', createdAt: '' },
];
