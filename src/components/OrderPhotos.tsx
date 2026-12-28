import { useRef, useState } from 'react';
import type { OrderPhoto } from '../types';
import { fmtDateTime } from '../store';
import { compressPhoto, MAX_PHOTOS_PER_ORDER } from '../photo';
import { alertPopup, confirmPopup } from '../popupQueue';

/** Fotos do aparelho na entrada da OS. No celular, o botão principal
 * abre a câmera direto (capture); o outro abre a galeria. */
export default function OrderPhotos({
  photos,
  onChange,
}: {
  photos: OrderPhoto[];
  onChange: (photos: OrderPhoto[]) => void;
}) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const removingRef = useRef(false);
  const full = photos.length >= MAX_PHOTOS_PER_ORDER;

  async function add(files: FileList | null) {
    if (!files || files.length === 0) return;
    const room = MAX_PHOTOS_PER_ORDER - photos.length;
    if (room <= 0) {
      await alertPopup(`Limite de ${MAX_PHOTOS_PER_ORDER} fotos por OS. Remova uma foto para adicionar outra.`);
      return;
    }
    setBusy(true);
    try {
      const next = [...photos];
      for (const file of [...files].slice(0, room)) {
        try { next.push(await compressPhoto(file)); }
        catch (e) { await alertPopup(e instanceof Error ? e.message : 'Não foi possível adicionar uma das fotos.'); }
      }
      if (files.length > room) {
        await alertPopup(`Só couberam ${room} foto(s): o limite é ${MAX_PHOTOS_PER_ORDER} por OS.`);
      }
      onChange(next);
    } catch (e) {
      await alertPopup(e instanceof Error ? e.message : 'Não foi possível adicionar a foto.');
    } finally {
      setBusy(false);
      if (cameraRef.current) cameraRef.current.value = '';
      if (galleryRef.current) galleryRef.current.value = '';
    }
  }

  async function remove(photo: OrderPhoto) {
    // Toque repetido não enfileira outra confirmação da mesma foto.
    if (removingRef.current) return;
    removingRef.current = true;
    try {
      if (!(await confirmPopup('Remover esta foto do aparelho desta OS?', 'Remover foto'))) return;
      onChange(photos.filter((p) => p.id !== photo.id));
    } finally {
      removingRef.current = false;
    }
  }

  return (
    <div className="field">
      <label>Fotos do aparelho na entrada ({photos.length}/{MAX_PHOTOS_PER_ORDER})</label>
      {photos.length > 0 && (
        <div className="photo-grid">
          {photos.map((p) => (
            <figure key={p.id} className="photo-item">
              <img src={p.dataUrl} alt="Foto do aparelho na entrada da OS" />
              <figcaption>{fmtDateTime(p.createdAt)}</figcaption>
              <button type="button" className="link-btn" onClick={() => void remove(p)}>Remover foto</button>
            </figure>
          ))}
        </div>
      )}
      <div className="toolbar" style={{ marginTop: 8 }}>
        <button type="button" className="btn" disabled={busy || full} onClick={() => cameraRef.current?.click()}>
          {busy ? 'Preparando foto…' : 'Tirar foto do aparelho'}
        </button>
        <button type="button" className="btn secondary" disabled={busy || full} onClick={() => galleryRef.current?.click()}>
          Escolher da galeria
        </button>
      </div>
      <p className="muted small">A foto é comprimida no aparelho antes de subir e fica só para a equipe logada. Não aparece na consulta do cliente nem no WhatsApp.</p>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void add(e.target.files)} />
      <input ref={galleryRef} type="file" accept="image/*" multiple hidden onChange={(e) => void add(e.target.files)} />
    </div>
  );
}
