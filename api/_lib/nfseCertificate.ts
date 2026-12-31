// Certificado A1 da NFS-e: instalação segura pelo PDV (31/12/2026).
//
// O Dono envia o .pfx/.p12 e a senha num formulário HTTPS dentro do
// PDV (nunca no chat). O servidor valida titular/CNPJ, validade,
// cadeia e chave privada, e guarda arquivo e senha CRIPTOGRAFADOS
// (AES-256-GCM, AAD separado) numa tabela fechada (só service_role).
// A chave de criptografia vive só na variável sensível do servidor
// NFSE_CERT_ENCRYPTION_KEY — fora do banco, do repo e da tela.
// Nada aqui devolve arquivo, senha ou chave para o cliente/log.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import forge from 'node-forge';
import type { CertificateMaterial } from './nfse.js';

export const CERT_KEY_ENV = 'NFSE_CERT_ENCRYPTION_KEY';
const MAX_PFX_BYTES = 256 * 1024;

export interface CertificateInfo {
  subject: string;
  cnpj: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  chainCount: number;
  chainWarning: string;
}

export type CertValidation =
  | { ok: true; info: CertificateInfo; material: CertificateMaterial }
  | { ok: false; error: string };

function encryptionKey(env: Record<string, string | undefined>): Buffer | null {
  const raw = (env[CERT_KEY_ENV] || '').trim();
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

export function certificateEncryptionReady(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return encryptionKey(env) !== null;
}

/** AES-256-GCM: "v1.<iv>.<tag>.<ciphertext>" em base64url. */
export function encryptSecret(
  env: Record<string, string | undefined>,
  aad: string,
  plain: Buffer,
): string | null {
  const key = encryptionKey(env);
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
): Buffer | null {
  const key = encryptionKey(env);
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

export const CERT_PFX_AAD = 'kactus-pdv:nfse-cert:pfx:v1';
export const CERT_PASSWORD_AAD = 'kactus-pdv:nfse-cert:password:v1';

function attrValue(cert: forge.pki.Certificate, name: string): string {
  const attr = cert.subject.getField(name) as { value?: unknown } | null;
  return typeof attr?.value === 'string' ? attr.value : '';
}

function issuerName(cert: forge.pki.Certificate): string {
  const attr = cert.issuer.getField('commonName') as { value?: unknown } | null;
  return typeof attr?.value === 'string' ? attr.value : '';
}

/** CNPJ do titular: CN "EMPRESA:00000000000191", serialNumber ou SAN. */
function cnpjFromCertificate(cert: forge.pki.Certificate): string {
  const texts: string[] = [];
  for (const attr of cert.subject.attributes) {
    if (typeof attr.value === 'string') texts.push(attr.value);
  }
  try {
    const san = cert.getExtension('subjectAltName') as
      | { altNames?: Array<{ type?: number; value?: unknown }> }
      | null;
    for (const alt of san?.altNames || []) {
      if (typeof alt.value === 'string') texts.push(alt.value);
    }
  } catch { /* SAN ilegível não trava: CN/serial costumam bastar */ }
  for (const text of texts) {
    const digits = text.replace(/\D/g, '');
    // CN do e-CNPJ termina com os 14 dígitos; serialNumber é só ele.
    if (digits.length >= 14) {
      const candidate = digits.slice(-14);
      if (!/^(\d)\1{13}$/.test(candidate)) return candidate;
    }
  }
  return '';
}

function sameRsaKey(
  key: forge.pki.rsa.PrivateKey,
  cert: forge.pki.Certificate,
): boolean {
  const pub = cert.publicKey as forge.pki.rsa.PublicKey;
  return Boolean(pub?.n && key?.n && pub.n.equals(key.n) && pub.e.equals(key.e));
}

/**
 * Valida o .pfx enviado: abre com a senha, exige chave privada que
 * casa com o certificado do titular, CNPJ igual ao da loja,
 * validade vigente e cadeia íntegra quando presente no arquivo.
 * Erros em linguagem simples, sem vazar detalhe do arquivo.
 */
export function validateCertificate(
  pfx: Buffer,
  passphrase: string,
  shopCnpjDigits: string,
  now = new Date(),
): CertValidation {
  if (!pfx.length || pfx.length > MAX_PFX_BYTES) {
    return { ok: false, error: 'Arquivo de certificado vazio ou grande demais. Envie o .pfx/.p12 original do certificado A1.' };
  }
  if (!passphrase) {
    return { ok: false, error: 'Informe a senha do certificado.' };
  }
  let pkcs12: forge.pkcs12.Pkcs12Pfx;
  try {
    const asn1 = forge.asn1.fromDer(forge.util.createBuffer(pfx.toString('binary')));
    pkcs12 = forge.pkcs12.pkcs12FromAsn1(asn1, passphrase);
  } catch {
    return { ok: false, error: 'Não consegui abrir o certificado: senha incorreta ou arquivo inválido. Confira e tente de novo.' };
  }
  const keyBags = pkcs12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] || [];
  const plainKeyBags = pkcs12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] || [];
  const certBags = pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || [];
  const key = [...keyBags, ...plainKeyBags].find((b) => b.key)?.key as forge.pki.rsa.PrivateKey | undefined;
  const certs = certBags.map((b) => b.cert).filter(Boolean) as forge.pki.Certificate[];
  if (!key) {
    return { ok: false, error: 'Esse arquivo não tem a chave privada do certificado (parece só o certificado público). Envie o .pfx/.p12 completo do A1.' };
  }
  const leaf = certs.find((c) => sameRsaKey(key, c));
  if (!leaf) {
    return { ok: false, error: 'A chave privada do arquivo não casa com nenhum certificado dele. Envie o .pfx/.p12 original, sem converter.' };
  }
  const cnpj = cnpjFromCertificate(leaf);
  if (!cnpj) {
    return { ok: false, error: 'Não achei o CNPJ do titular nesse certificado. Ele precisa ser o e-CNPJ A1 da loja.' };
  }
  if (shopCnpjDigits.length === 14 && cnpj !== shopCnpjDigits) {
    return { ok: false, error: 'O CNPJ desse certificado é diferente do CNPJ da loja em Dados da loja. Confira se enviou o certificado certo.' };
  }
  const validFrom = leaf.validity.notBefore;
  const validTo = leaf.validity.notAfter;
  if (now < validFrom) {
    return { ok: false, error: `Esse certificado ainda não está vigente (começa em ${validFrom.toLocaleDateString('pt-BR')}).` };
  }
  if (now > validTo) {
    return { ok: false, error: `Esse certificado venceu em ${validTo.toLocaleDateString('pt-BR')}. Renove o A1 e envie o novo.` };
  }
  // Cadeia: se o emissor veio no arquivo, a assinatura tem que fechar.
  const chain = certs.filter((c) => c !== leaf);
  const issuerCert = chain.find((c) => c.subject.hash === leaf.issuer.hash)
    || chain.find((c) => issuerName(leaf) && attrValue(c, 'commonName') === issuerName(leaf));
  let chainWarning = '';
  if (issuerCert) {
    try {
      if (!issuerCert.verify(leaf)) {
        return { ok: false, error: 'A cadeia desse certificado não fecha (assinatura do emissor inválida). Envie o .pfx/.p12 original da certificadora.' };
      }
    } catch {
      return { ok: false, error: 'A cadeia desse certificado não fecha (assinatura do emissor inválida). Envie o .pfx/.p12 original da certificadora.' };
    }
  } else if (chain.length === 0) {
    chainWarning = 'O arquivo veio sem a cadeia da certificadora. Se a Sefin recusar a conexão, baixe o .pfx completo na certificadora e troque aqui.';
  }
  if (leaf.isIssuer(leaf)) {
    return { ok: false, error: 'Esse é um certificado autoassinado, não o e-CNPJ A1 da certificadora. Envie o .pfx/.p12 oficial da loja.' };
  }
  return {
    ok: true,
    info: {
      subject: attrValue(leaf, 'commonName') || 'Titular do certificado',
      cnpj,
      issuer: issuerName(leaf),
      validFrom: validFrom.toISOString(),
      validTo: validTo.toISOString(),
      chainCount: chain.length,
      chainWarning,
    },
    material: {
      pfx,
      passphrase,
      privateKeyPem: forge.pki.privateKeyToPem(key),
      certificatePem: forge.pki.certificateToPem(leaf),
    },
  };
}

/** Linha guardada no banco (só ciphertext + metadado público). */
export interface StoredCertificateRow {
  pfx_ciphertext?: unknown;
  password_ciphertext?: unknown;
  subject?: unknown;
  cnpj?: unknown;
  issuer?: unknown;
  valid_from?: unknown;
  valid_to?: unknown;
  chain_count?: unknown;
  chain_warning?: unknown;
  installed_at?: unknown;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** O que a tela do Dono pode ver: titular, CNPJ mascarado e validade. */
export function publicCertificate(row: StoredCertificateRow | undefined | null) {
  if (!row || !str(row.pfx_ciphertext)) return null;
  const cnpj = str(row.cnpj).replace(/\D/g, '');
  return {
    installed: true,
    subject: str(row.subject),
    cnpjMasked: cnpj.length === 14
      ? `${cnpj.slice(0, 2)}.***.***/${cnpj.slice(8, 12)}-${cnpj.slice(12)}`
      : '',
    issuer: str(row.issuer),
    validFrom: str(row.valid_from),
    validTo: str(row.valid_to),
    chainCount: typeof row.chain_count === 'number' ? row.chain_count : 0,
    chainWarning: str(row.chain_warning),
    installedAt: str(row.installed_at),
  };
}

/** Descriptografa e revalida para uso na emissão; null se algo falhar. */
export function certificateFromStored(
  env: Record<string, string | undefined>,
  row: StoredCertificateRow | undefined | null,
  shopCnpjDigits: string,
): CertificateMaterial | null {
  if (!row) return null;
  const pfx = decryptSecret(env, CERT_PFX_AAD, str(row.pfx_ciphertext));
  const password = decryptSecret(env, CERT_PASSWORD_AAD, str(row.password_ciphertext));
  if (!pfx || !password) return null;
  const validated = validateCertificate(pfx, password.toString('utf8'), shopCnpjDigits);
  return validated.ok ? validated.material : null;
}
