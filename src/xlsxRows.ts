// Leitura mínima de .xlsx no navegador, sem biblioteca nova: abre o
// ZIP (DecompressionStream), lê sharedStrings e a aba com mais linhas.
// Usado só pelo importador de assinaturas (Dono). Também aceita CSV
// (; ou ,) para exportações futuras em texto.
export async function readSpreadsheetRows(file: File): Promise<string[][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    const text = await file.text();
    const sep = text.split('\n')[0]?.includes(';') ? ';' : ',';
    return text
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => l.split(sep).map((c) => c.replace(/^"|"$/g, '').trim()));
  }
  const buf = new Uint8Array(await file.arrayBuffer());
  const entries = unzipEntries(buf);
  const decoder = new TextDecoder();
  const read = async (path: string) => {
    const e = entries.get(path);
    if (!e) return '';
    const data =
      e.method === 0
        ? e.data
        : new Uint8Array(
            await new Response(
              new Blob([e.data as BlobPart])
                .stream()
                .pipeThrough(new DecompressionStream('deflate-raw')),
            ).arrayBuffer(),
          );
    return decoder.decode(data);
  };
  const shared: string[] = [];
  const ssXml = await read('xl/sharedStrings.xml');
  if (ssXml) {
    const doc = new DOMParser().parseFromString(ssXml, 'text/xml');
    doc.querySelectorAll('si').forEach((si) => {
      shared.push(Array.from(si.querySelectorAll('t')).map((t) => t.textContent || '').join(''));
    });
  }
  let best: string[][] = [];
  for (const path of entries.keys()) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(path)) continue;
    const xml = await read(path);
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    const rows: string[][] = [];
    doc.querySelectorAll('row').forEach((row) => {
      const cells: string[] = [];
      row.querySelectorAll('c').forEach((c) => {
        const ref = c.getAttribute('r') || '';
        const colLetters = ref.replace(/[0-9]/g, '');
        let idx = 0;
        for (const ch of colLetters) idx = idx * 26 + (ch.charCodeAt(0) - 64);
        idx -= 1;
        const v = c.querySelector('v')?.textContent || '';
        const inline = c.querySelector('is t')?.textContent || '';
        cells[idx] = c.getAttribute('t') === 's' && v !== '' ? shared[Number(v)] || '' : inline || v;
      });
      rows.push(cells.map((c) => c ?? ''));
    });
    if (rows.length > best.length) best = rows;
  }
  return best;
}

function unzipEntries(buf: Uint8Array): Map<string, { method: number; data: Uint8Array }> {
  // Pelo diretório central do ZIP: exportações com data descriptor
  // (flag bit 3) trazem tamanho 0 no cabeçalho local.
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out = new Map<string, { method: number; data: Uint8Array }>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return out;
  const count = view.getUint16(eocd + 10, true);
  let off = view.getUint32(eocd + 16, true);
  for (let n = 0; n < count && off + 46 <= buf.length; n += 1) {
    if (view.getUint32(off, true) !== 0x02014b50) break;
    const method = view.getUint16(off + 10, true);
    const size = view.getUint32(off + 20, true);
    const nameLen = view.getUint16(off + 28, true);
    const extraLen = view.getUint16(off + 30, true);
    const commentLen = view.getUint16(off + 32, true);
    const localOff = view.getUint32(off + 42, true);
    const name = new TextDecoder().decode(buf.slice(off + 46, off + 46 + nameLen));
    const localNameLen = view.getUint16(localOff + 26, true);
    const localExtraLen = view.getUint16(localOff + 28, true);
    const start = localOff + 30 + localNameLen + localExtraLen;
    out.set(name, { method, data: buf.slice(start, start + size) });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}
