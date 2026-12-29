// Paginação só da TELA (29/12/2026): depois da importação do
// SHOficina a base passou de 6.800 clientes e 4.300 OS. Desenhar a
// lista inteira de uma vez trava o PC da loja (relato: "parou nos
// 5 mil clientes") — não havia limite de 5.000 no código nem na
// nuvem, era a tela engasgando com milhares de linhas.
//
// A busca continua sobre a base local INTEIRA já sincronizada (achar
// cliente antigo além dos primeiros continua funcionando); só o
// desenho é em levas, com botão "Mostrar mais" e a contagem total
// sempre visível. Testável em Node (tests/bigBase.mjs).

/** Linhas desenhadas por leva nas listas grandes. */
export const LIST_PAGE_SIZE = 100;

/** Fatia visível da lista já filtrada/ordenada. */
export function pageOf<T>(items: T[], shown: number): T[] {
  return items.slice(0, Math.max(0, shown));
}

/** Próxima leva ao tocar "Mostrar mais" (nunca passa do total). */
export function nextShown(shown: number, total: number, pageSize = LIST_PAGE_SIZE): number {
  return Math.min(total, Math.max(0, shown) + pageSize);
}
