// Sugestões de marca enquanto digita (pedido do Dhiego em
// 02/01/2027): "SA" já mostra Samsung embaixo para tocar e
// completar, "A" mostra Apple. Vale na Venda de aparelho e na
// Nova OS, que usam o mesmo campo. O campo continua livre:
// marca fora da lista pode ser digitada e salva normalmente.

/** Marcas conhecidas na loja, da mais comum para a menos comum. */
export const KNOWN_BRANDS = [
  'Samsung', 'Apple', 'Motorola', 'Xiaomi', 'LG', 'Realme',
  'Infinix', 'Tecno', 'Asus', 'Nokia', 'Sony', 'Huawei', 'Honor',
  'Oppo', 'Vivo', 'OnePlus', 'Google', 'Positivo', 'Multilaser',
  'Alcatel', 'ZTE', 'TCL', 'Itel', 'Philco', 'Quantum', 'BLU',
];

/** Compara sem caixa nem acento: "SÁ" acha Samsung, "lg" acha LG. */
export function normalizeBrand(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * Junta marcas conhecidas com as já usadas nos aparelhos/OS
 * cadastrados, sem duplicar e sem bagunçar maiúsculas: uso
 * gravado "samsung" ou "SAMSUNG" vira "Samsung"; marca fora da
 * lista mantém a grafia mais usada. Devolve também quantas
 * vezes cada uma foi usada, para as mais usadas virem primeiro.
 */
export function collectBrands(used: string[]): { brand: string; uses: number }[] {
  const known = new Map(KNOWN_BRANDS.map((b) => [normalizeBrand(b), b]));
  const byKey = new Map<string, { brand: string; uses: number; spellings: Map<string, number> }>();
  for (const raw of used) {
    const trimmed = (raw || '').trim();
    if (!trimmed) continue;
    const key = normalizeBrand(trimmed);
    let entry = byKey.get(key);
    if (!entry) {
      entry = { brand: known.get(key) || trimmed, uses: 0, spellings: new Map() };
      byKey.set(key, entry);
    }
    entry.uses += 1;
    entry.spellings.set(trimmed, (entry.spellings.get(trimmed) || 0) + 1);
    if (!known.has(key)) {
      // Fora da lista: fica a grafia que a loja mais usou.
      entry.brand = [...entry.spellings.entries()].sort((a, b) => b[1] - a[1])[0][0];
    }
  }
  for (const brand of KNOWN_BRANDS) {
    const key = normalizeBrand(brand);
    if (!byKey.has(key)) byKey.set(key, { brand, uses: 0, spellings: new Map() });
  }
  return [...byKey.values()].map(({ brand, uses }) => ({ brand, uses }));
}

/**
 * Sugestões para o texto digitado: primeiro as que começam com
 * ele (mais usadas antes; empate, ordem da lista conhecida),
 * depois as que contêm. Sem texto, mostra as mais usadas da
 * loja (o "recentemente digitado" que ele cogitou). Marca já
 * completa e igual à digitada não volta como sugestão.
 */
export function suggestBrands(query: string, used: string[], limit = 6): string[] {
  const all = collectBrands(used);
  const knownOrder = new Map(KNOWN_BRANDS.map((b, i) => [normalizeBrand(b), i]));
  const rank = (a: { brand: string; uses: number }, b: { brand: string; uses: number }) =>
    b.uses - a.uses ||
    (knownOrder.get(normalizeBrand(a.brand)) ?? 999) -
      (knownOrder.get(normalizeBrand(b.brand)) ?? 999) ||
    a.brand.localeCompare(b.brand, 'pt-BR');

  const q = normalizeBrand(query);
  if (!q) {
    return all.filter((x) => x.uses > 0).sort(rank).slice(0, limit).map((x) => x.brand);
  }
  const starts = all
    .filter((x) => normalizeBrand(x.brand).startsWith(q) && normalizeBrand(x.brand) !== q)
    .sort(rank);
  const contains = all
    .filter(
      (x) =>
        !normalizeBrand(x.brand).startsWith(q) && normalizeBrand(x.brand).includes(q),
    )
    .sort(rank);
  return [...starts, ...contains].slice(0, limit).map((x) => x.brand);
}

/**
 * O que o Enter completa (ajuste do Dhiego em 02/01/2027):
 * digitou só o começo ("SA", "A") e apertou Enter, completa
 * com a primeira sugestão, sem precisar descer com a seta.
 * Se navegou com as setas, completa a destacada. Sem
 * sugestão, ou campo vazio sem destaque, não completa nada.
 */
export function brandEnterPick(
  value: string,
  suggestions: string[],
  highlight: number,
): string | null {
  if (suggestions.length === 0) return null;
  if (highlight >= 0) return suggestions[Math.min(highlight, suggestions.length - 1)];
  if (!value.trim()) return null;
  return suggestions[0];
}
