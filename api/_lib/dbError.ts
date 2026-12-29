// Erro de cota/indisponibilidade do Firestore (29/12/2026: cota gratuita
// de leituras estourou e o login respondia "senha incorreta").
// Qualquer falha de banco vira 503 honesto, nunca erro de credencial.
export const QUOTA_ERROR =
  'Limite de uso do banco de dados atingido por hoje. Aguarde e tente mais tarde — sua senha não foi alterada.';
export const DB_UNAVAILABLE_ERROR =
  'Banco de dados indisponível no momento. Aguarde um instante e tente novamente.';

export function isQuotaError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code : '';
  const message = typeof e?.message === 'string' ? e.message : '';
  return (
    code.includes('RESOURCE_EXHAUSTED') ||
    code === 'resource-exhausted' ||
    /RESOURCE_EXHAUSTED|Quota exceeded/i.test(message)
  );
}

export function dbErrorMessage(err: unknown): string {
  return isQuotaError(err) ? QUOTA_ERROR : DB_UNAVAILABLE_ERROR;
}
