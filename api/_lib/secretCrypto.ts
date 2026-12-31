import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
function encryptionKey(env: Record<string, string | undefined>, keyEnv = 'NFSE_CERT_ENCRYPTION_KEY'): Buffer | null {
  const raw = (env[keyEnv] || '').trim();
  if (!raw) return null;
  const candidates = [
    () => Buffer.from(raw, 'base64'),
    () => Buffer.from(raw, 'hex'),
  ];
  for (const make of candidates) {
    try {
      const key = make();
      if (key.length === 32) return key;
    } catch { /* tenta o próximo formato */ }
  }
  return null;
}

export function secretEncryptionReady(
  env: Record<string, string | undefined> = process.env,
  keyEnv = 'NFSE_CERT_ENCRYPTION_KEY',
): boolean {
  return encryptionKey(env, keyEnv) !== null;
}

/** AES-256-GCM: "v1.<iv>.<tag>.<ciphertext>" em base64url. */
export function encryptSecret(
  env: Record<string, string | undefined>,
  aad: string,
  plain: Buffer,
  keyEnv = 'NFSE_CERT_ENCRYPTION_KEY',
): string | null {
  const key = encryptionKey(env, keyEnv);
  if (!key) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join('.');
}

export function decryptSecret(
  env: Record<string, string | undefined>,
  aad: string,
  stored: string,
  keyEnv = 'NFSE_CERT_ENCRYPTION_KEY',
): Buffer | null {
  const key = encryptionKey(env, keyEnv);
  if (!key || !stored) return null;
  try {
    const [version, ivB64, tagB64, dataB64] = stored.split('.');
    if (version !== 'v1' || !ivB64 || !tagB64 || !dataB64) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64url')),
      decipher.final(),
    ]);
  } catch {
    return null;
  }
}

