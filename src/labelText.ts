/** Telefone do cliente para a etiqueta: formatado quando é BR válido
 * (DDD + 8/9 dígitos, com ou sem 55); outro cadastro sai como está,
 * sem inventar dígito. Vazio vira "Sem telefone". */
export function formatLabelPhone(phone: string | null | undefined): string {
  const raw = (phone || '').trim();
  if (!raw) return 'Sem telefone';
  let digits = raw.replace(/\D/g, '');
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    digits = digits.slice(2);
  }
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return raw;
}

/** Quebra texto da etiqueta em linhas curtas sem perder nada: palavra
 * maior que a linha é partida, nunca cortada com reticências. */
export function wrapLabelText(text: string | null | undefined, maxChars = 32): string[] {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const lines: string[] = [];
  let line = '';
  for (const word of clean.split(' ')) {
    let rest = word;
    while (rest.length > maxChars) {
      if (line) { lines.push(line); line = ''; }
      lines.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    if (!line) line = rest;
    else if (line.length + 1 + rest.length <= maxChars) line += ` ${rest}`;
    else { lines.push(line); line = rest; }
  }
  if (line) lines.push(line);
  return lines;
}
