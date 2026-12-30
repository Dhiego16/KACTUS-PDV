// Erro de infraestrutura do banco vira 503 honesto, nunca erro de
// credencial (lição de 29/12/2026: cota estourou e o login respondia
// "senha incorreta"). O detalhe técnico fica no servidor.
export const DB_UNAVAILABLE_ERROR =
  'Banco de dados indisponível no momento. Aguarde um instante e tente novamente — sua senha não foi alterada.';

export function dbErrorMessage(_err?: unknown): string {
  return DB_UNAVAILABLE_ERROR;
}
