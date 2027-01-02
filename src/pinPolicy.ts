// Política de senha (PIN) da equipe — auditoria 30/12/2026.
//
// Senha fraca/óbvia NÃO pode ser definida na troca (change-pin) e quem
// ainda entra com uma (ex.: a senha inicial antiga dos acessos
// seedados) é obrigado a trocar no próximo login (mustChangePin).
// Quem já tem senha própria e não óbvia continua entrando normal —
// nada aqui troca a senha de ninguém nem trava a loja.
//
// Esta lógica existe em duas cópias idênticas (api/_lib/pinPolicy.ts
// no servidor, que manda, e src/pinPolicy.ts na tela, para avisar
// antes de enviar). Mudou uma, muda a outra; tests/auditoriaApp.mjs
// confere as duas com a mesma lista.

export const PIN_MIN_LENGTH = 6;
export const WEAK_PIN_ERROR =
  'Essa senha é muito fácil de adivinhar (sequência, repetida ou óbvia). Escolha outra, diferente.';
export const SHORT_PIN_ERROR = 'A nova senha precisa ter pelo menos 6 dígitos.';
export const NON_NUMERIC_PIN_ERROR = 'A senha só pode ter números.';

/** Só números inteiros (02/01/2027): letra/símbolo nem entra no
 * campo, digitando ou colando. */
export function onlyPinDigits(value: string): string {
  return (value || '').replace(/\D/g, '');
}

const COMMON = new Set([
  '1234', '4321', '12345', '54321', '123456', '654321', '1234567',
  '7654321', '12345678', '87654321', '123456789', '987654321',
  '1212', '2121', '1122', '2211', '1020', '2020', '2024', '2025',
  '2026', '2580', '0852', '1357', '2468', '112233', '123321',
  '111222', '123123', '11223344', '159753', '147258', '963852',
  '741852', '123654', '102030', 'qwerty', 'qwert', 'asdf', 'asdfgh',
  'zxcv', 'zxcvbn', 'senha', 'senha123', 'kactus', 'admin',
  '123qwe', 'abc123', '1q2w3e', 'password', 'abcd', 'dcba',
]);

const KEYBOARD_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function isSequence(s: string): boolean {
  if (s.length < 4) return false;
  const codes = [...s].map((c) => c.charCodeAt(0));
  const diffs = codes.slice(1).map((c, i) => c - codes[i]);
  if (diffs.every((d) => d === 1) || diffs.every((d) => d === -1)) return true;
  // Dígitos com volta (8901, 9012, 1098): sequência módulo 10.
  if (/^\d+$/.test(s)) {
    const d = [...s].map(Number);
    const md = d.slice(1).map((n, i) => (n - d[i] + 10) % 10);
    if (md.every((x) => x === 1) || md.every((x) => x === 9)) return true;
  }
  return false;
}

function isRepeatedPattern(s: string): boolean {
  for (let period = 1; period * 2 <= s.length; period++) {
    const unit = s.slice(0, period);
    if (unit.repeat(Math.ceil(s.length / period)).slice(0, s.length) === s) {
      return true;
    }
  }
  return false;
}

function isKeyboardWalk(s: string): boolean {
  if (s.length < 4) return false;
  return KEYBOARD_ROWS.some(
    (row) => row.includes(s) || [...row].reverse().join('').includes(s),
  );
}

/** true = senha fraca/óbvia (não pode ser definida; força troca). */
export function isWeakPin(pin: string): boolean {
  const s = (pin || '').trim().toLowerCase();
  if (s.length < PIN_MIN_LENGTH) return true;
  if (COMMON.has(s)) return true;
  if (isRepeatedPattern(s)) return true; // 1111, 1212, 123123…
  if (isSequence(s)) return true; // 1234, 4321, 8901, abcd…
  if (isKeyboardWalk(s)) return true; // qwer, asdf…
  return false;
}

/** Erro para mostrar ao definir uma senha nova, ou null se está ok. */
export function newPinError(pin: string): string | null {
  const s = (pin || '').trim();
  if (s.length < PIN_MIN_LENGTH) return SHORT_PIN_ERROR;
  if (!/^\d+$/.test(s)) return NON_NUMERIC_PIN_ERROR;
  if (isWeakPin(s)) return WEAK_PIN_ERROR;
  return null;
}
