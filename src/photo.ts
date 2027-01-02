// Foto do aparelho na entrada da OS (27/12/2026).
//
// Onde guardar: dentro do próprio documento da OS, comprimida no
// aparelho. A coleção `orders` já é só da equipe logada nas regras do
// Firestore e não há consulta pública de status (retirada em
// 02/01/2027) — a foto nunca sai da equipe nem no WhatsApp automático. Guardar
// no Firebase Storage exigiria ativar o serviço e publicar regras
// novas; o teto rígido abaixo mantém cada OS bem abaixo do limite de
// 1 MiB por documento do Firestore e do armazenamento gratuito.
import type { OrderPhoto } from './types';

export const MAX_PHOTOS_PER_ORDER = 4;
/** Teto do data URL de cada foto já comprimida (~110 KB de texto). */
export const MAX_PHOTO_CHARS = 150_000;
const MAX_SIDE = 1280;

export function isValidOrderPhoto(p: unknown): p is OrderPhoto {
  if (!p || typeof p !== 'object') return false;
  const x = p as Partial<OrderPhoto>;
  return (
    typeof x.id === 'string' && x.id.length > 0 &&
    typeof x.dataUrl === 'string' &&
    x.dataUrl.startsWith('data:image/jpeg;base64,') &&
    x.dataUrl.length <= MAX_PHOTO_CHARS &&
    typeof x.createdAt === 'string'
  );
}

export function normalizePhotos(raw: unknown): OrderPhoto[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isValidOrderPhoto).slice(0, MAX_PHOTOS_PER_ORDER);
}

/** Comprime a foto no aparelho: lado maior até 1280px, JPEG com
 * qualidade descendo até caber no teto. Rejeita com mensagem clara. */
export async function compressPhoto(file: File): Promise<OrderPhoto> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Escolha uma foto do aparelho (imagem).');
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error('Não foi possível abrir essa foto neste aparelho.');
  let side = MAX_SIDE;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Não foi possível preparar a foto neste aparelho.');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.72, 0.55, 0.4]) {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (dataUrl.length <= MAX_PHOTO_CHARS) {
        bitmap.close();
        return { id: `foto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, dataUrl, createdAt: new Date().toISOString() };
      }
    }
    side = Math.round(side * 0.7);
  }
  bitmap.close();
  throw new Error('Essa foto ficou grande demais mesmo comprimida. Tire outra foto e tente de novo.');
}
