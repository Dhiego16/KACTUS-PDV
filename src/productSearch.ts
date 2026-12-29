// Grade de produtos do PDV limpa por padrão (29/12/2026): pedido do
// Dhiego depois da importação do SHOficina — a tela abria despejando
// os 124 produtos de uma vez ("muito poluída... deveria ser só pra
// quando clicar ou pesquisar que aparecesse"), igual era com os
// clientes da Nova OS. Agora: sem digitar e sem clicar em
// "Ver produtos", nenhum produto aparece; digitando, só os parecidos;
// clicando, a grade abre em levas. Testável em Node
// (tests/posGrid.mjs).
import { normalizeName } from './customerSearch';
import { findProductByBarcode } from './store';
import type { Product } from './types';

/** Cartões desenhados por leva na grade/busca do PDV. */
export const POS_PAGE_SIZE = 24;

export type PosGridMode = 'clean' | 'search' | 'all';

export interface PosGridView {
  mode: PosGridMode;
  /** Produtos desenhados agora (fatia da leva). */
  items: Product[];
  /** Total de produtos que o perfil pode ver. */
  total: number;
  /** Quantos combinam com o texto (no modo busca) ou o total. */
  matched: number;
  /** Ainda há produto fora da leva desenhada? */
  hasMore: boolean;
}

/**
 * Produtos parecidos com o texto: nome sem acento/caixa, todas as
 * palavras digitadas; ou código de barras contendo o texto. Sem
 * texto, nenhum — a grade não se despeja sozinha.
 */
export function searchProducts(products: Product[], query: string): Product[] {
  const q = normalizeName(query);
  if (!q) return [];
  const tokens = q.split(' ').filter(Boolean);
  return products.filter((p) => {
    const name = normalizeName(p.name);
    if (tokens.every((t) => name.includes(t))) return true;
    return (p.barcode || '').toLowerCase().includes(q);
  });
}

/**
 * O que a área de produtos desenha:
 * - digitando: só os parecidos, em levas;
 * - sem digitar e sem clicar: nada (tela limpa);
 * - clicou em "Ver produtos": grade inteira, em levas.
 */
export function posGridView(
  products: Product[],
  query: string,
  showAll: boolean,
  shown: number,
): PosGridView {
  const total = products.length;
  const q = query.trim();
  if (q) {
    const matched = searchProducts(products, q);
    const items = matched.slice(0, Math.max(0, shown));
    return { mode: 'search', items, total, matched: matched.length, hasMore: items.length < matched.length };
  }
  if (!showAll) {
    return { mode: 'clean', items: [], total, matched: total, hasMore: false };
  }
  const items = products.slice(0, Math.max(0, shown));
  return { mode: 'all', items, total, matched: total, hasMore: items.length < total };
}

/**
 * Enter na busca (bipador ou teclado): código de barras exato ganha;
 * senão, se a busca por nome achou um único produto, ele entra.
 * Qualquer outro caso não adiciona nada.
 */
export function resolvePosEnter(products: Product[], query: string): Product | undefined {
  const code = query.trim();
  if (!code) return undefined;
  const byBarcode = findProductByBarcode(products, code);
  if (byBarcode) return byBarcode;
  const matched = searchProducts(products, code);
  return matched.length === 1 ? matched[0] : undefined;
}
