import { useMemo, useState } from 'react';
import { brandEnterPick, suggestBrands } from '../brandSuggestions';

// Campo de marca com sugestões enquanto digita (02/01/2027):
// "SA" mostra Samsung embaixo, tocar/clicar completa. Enter
// logo depois de digitar o começo já completa com a primeira
// sugestão (ajuste de 02/01/2027), sem precisar descer com a
// seta; navegando com as setas, Enter completa a destacada.
// Esc fecha só a lista (sem fechar o modal) e Enter nunca
// salva o formulário. O campo continua livre para marca fora da
// lista. Mesmo campo na Venda de aparelho e na Nova OS.
export function BrandInput({
  value,
  onChange,
  usedBrands,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Marcas já usadas nos aparelhos/OS cadastrados. */
  usedBrands: string[];
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const suggestions = useMemo(
    () => (open ? suggestBrands(value, usedBrands) : []),
    [open, value, usedBrands],
  );

  const activeIndex = highlight >= 0 ? highlight : value.trim() ? 0 : -1;

  function pick(brand: string) {
    onChange(brand);
    setOpen(false);
    setHighlight(-1);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape' && open && suggestions.length > 0) {
      // Fecha só a lista; o Esc do modal não dispara junto.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setHighlight(-1);
      return;
    }
    if (e.key === 'Enter') {
      // Enter neste campo só completa a marca; nunca salva o
      // formulário sem querer, mesmo sem sugestão na lista.
      // Vale também para o Enter do teclado do celular.
      e.preventDefault();
      const chosen = brandEnterPick(value, suggestions, highlight);
      if (chosen) pick(chosen);
      return;
    }
    if (suggestions.length === 0) return;
    // Com texto digitado, a primeira sugestão já é a que o
    // Enter completa, então ela aparece destacada e as setas
    // partem dela.
    const current = highlight >= 0 ? highlight : value.trim() ? 0 : -1;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((current + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight(current <= 0 ? suggestions.length - 1 : current - 1);
    }
  }

  return (
    <>
      <input
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true); setHighlight(-1); }}
        onFocus={() => setOpen(true)}
        onBlur={() => { setOpen(false); setHighlight(-1); }}
        onKeyDown={onKeyDown}
        placeholder="Samsung, Apple…"
        autoComplete="off"
      />
      {open && suggestions.length > 0 && (
        <div className="customer-options" role="listbox" aria-label="Sugestões de marca">
          {suggestions.map((brand, i) => (
            <button
              key={brand}
              type="button"
              role="option"
              aria-selected={i === activeIndex}
              className={`customer-option${i === activeIndex ? ' brand-option-active' : ''}`}
              // mousedown antes do blur do campo, para o toque valer.
              onMouseDown={(e) => { e.preventDefault(); pick(brand); }}
              onMouseEnter={() => setHighlight(i)}
            >
              {brand}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
