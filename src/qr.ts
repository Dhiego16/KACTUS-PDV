import qrcode from 'qrcode-generator';

/** URL que o QR da etiqueta abre: o PDV pede login e só então abre a
 * OS (?os=). Sem login, nenhum dado do cliente aparece. */
export function orderQrUrl(origin: string, orderId: string): string {
  return `${origin.replace(/\/$/, '')}/?os=${encodeURIComponent(orderId)}`;
}

/** Matriz do QR (true = módulo preto), correção M. Tipo 0 = tamanho
 * automático conforme o texto. */
export function qrModules(text: string): boolean[][] {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const rows: boolean[][] = [];
  for (let r = 0; r < count; r += 1) {
    const row: boolean[] = [];
    for (let c = 0; c < count; c += 1) row.push(qr.isDark(r, c));
    rows.push(row);
  }
  return rows;
}

/** SVG do QR com margem branca (quiet zone) de 2 módulos. */
export function qrSvg(text: string, sizeMm = 34): string {
  const modules = qrModules(text);
  const n = modules.length;
  const total = n + 4;
  let rects = '';
  modules.forEach((row, r) => row.forEach((dark, c) => {
    if (dark) rects += `<rect x="${c + 2}" y="${r + 2}" width="1" height="1"/>`;
  }));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizeMm}mm" height="${sizeMm}mm" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}
