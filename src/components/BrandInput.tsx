import { useMemo, useState } from 'react';
import { suggestBrands } from '../brandSuggestions';

// Campo de marca com sugestões enquanto digita (02/01/2027):
// "SA" mostra Samsung embaixo, tocar/clicar completa. No PC,
// setas navegam, Enter completa e Esc fecha só a lista (sem
// fechar o modal). O campo continua livre para marca fora da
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
    if (suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => (h + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => (h <= 0 ? suggestions.length - 1 : h - 1));
    } else if (e.key === 'Enter' && highlight >= 0) {
      e.preventDefault();
      pick(suggestions[highlight]);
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
              aria-selected={i === highlight}
              className={`customer-option${i === highlight ? ' brand-option-active' : ''}`}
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
