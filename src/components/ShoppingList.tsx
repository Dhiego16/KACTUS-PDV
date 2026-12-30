import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DB, Product, User } from '../types';
import { brl, fmtDate, todayISO } from '../store';
import {
  buildShoppingList, shoppingText, shoppingTotal,
  type ShoppingItem, type ShoppingWindow,
} from '../shopping';
import { PRINT_PAGE_CSS } from '../printFormat';
import { LOGO_DATA_URI } from '../logo';
import { alertPopup } from '../popupQueue';

/** Lista de compras do estoque (30/12/2026): zerados e abaixo/igual ao
 * mínimo, sugestão até o estoque alvo considerando o giro do período.
 * Só prepara o texto — nunca envia WhatsApp sozinho. */
export default function ShoppingList({
  db, update, user, products,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
  products: Product[];
}) {
  const today = todayISO();
  const saved = db.settings.shoppingList;
  const [open, setOpen] = useState(false);
  const [windowDays, setWindowDays] = useState<ShoppingWindow>(saved?.windowDays || 30);
  const [items, setItems] = useState<ShoppingItem[]>([]);
  const [manualName, setManualName] = useState('');
  const [manualQty, setManualQty] = useState(1);
  const [manualCost, setManualCost] = useState(0);
  const [printing, setPrinting] = useState(false);
  const [copied, setCopied] = useState(false);

  const total = useMemo(() => shoppingTotal(items), [items]);
  const text = useMemo(
    () => shoppingText(db.settings.shopName, items, windowDays, today),
    [db.settings.shopName, items, windowDays, today],
  );

  function prepare() {
    setItems(buildShoppingList(db, products, windowDays, today));
    setOpen(true);
    setCopied(false);
  }
  function loadSaved() {
    if (!saved) return;
    setWindowDays(saved.windowDays);
    setItems(saved.items.map((i) => ({ ...i })));
    setOpen(true);
  }
  function regenerate(days: ShoppingWindow) {
    setWindowDays(days);
    setItems(buildShoppingList(db, products, days, today));
  }
  function save() {
    update((d) => {
      d.settings.shoppingList = {
        items: items.map((i) => ({ ...i })),
        windowDays,
        savedAt: new Date().toISOString(),
        savedBy: user.name,
      };
    });
    void alertPopup('Lista de compras salva. Ela fica guardada para abrir depois em qualquer aparelho.');
  }
  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      await alertPopup('Não consegui copiar automaticamente. Selecione o texto da lista e copie na mão.');
    }
  }
  function printA4() {
    setPrinting(true);
    setTimeout(() => { window.print(); setPrinting(false); }, 60);
  }

  return (
    <div className="panel">
      <h2>Lista de compras</h2>
      <p className="muted small">
        Itens zerados ou abaixo do estoque mínimo, com quantidade sugerida para repor até o estoque alvo,
        considerando o giro do período. É sugestão: ajuste a quantidade antes de comprar.
      </p>
      <div className="toolbar">
        <button className="btn" onClick={prepare}>Preparar lista de compras</button>
        {saved && saved.items.length > 0 && (
          <button className="btn secondary" onClick={loadSaved}>
            Abrir lista salva ({saved.items.length} item(ns){saved.savedAt ? `, ${fmtDate(saved.savedAt)}` : ''})
          </button>
        )}
      </div>
      {products.length === 0 && (
        <p className="muted">
          Ainda não há produto cadastrado neste estoque. Cadastre os produtos primeiro — já deixe o estoque
          mínimo e o estoque alvo certos no cadastro, que a lista passa a se montar sozinha.
        </p>
      )}
      {open && (
        <>
          <div className="toolbar">
            <span>Compra:</span>
            {([15, 30, 90] as ShoppingWindow[]).map((d) => (
              <button key={d} className={`btn ${windowDays === d ? '' : 'secondary'}`} onClick={() => regenerate(d)}>
                {d === 15 ? 'Quinzenal' : d === 30 ? 'Mensal' : 'Trimestral'}
              </button>
            ))}
            <span className="spacer" />
            <strong>Total estimado: {brl(total.total)}{total.semCusto ? ` (${total.semCusto} sem custo)` : ''}</strong>
          </div>
          {items.length === 0 && <p className="muted">Nenhum item zerado ou abaixo do mínimo agora. Estoque em dia.</p>}
          {items.map((item, idx) => (
            <div key={`${item.productId || item.name}-${idx}`} className="cart-line">
              <span>
                <strong>{item.name}</strong>
                {item.productId
                  ? ` • estoque ${item.stock} • mínimo ${item.minStock} • alvo ${item.targetStock} • giro ${item.consumption} em ${windowDays} dias (sugestão ${item.suggestedQty})`
                  : ' • item manual'}
                {item.supplier ? ` • ${item.supplier}` : ''}
                {item.unitCost > 0 ? ` • custo ${brl(item.unitCost)}` : ' • sem custo cadastrado'}
              </span>
              <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="number" min={1} value={item.qty} style={{ width: 76 }}
                  onChange={(e) => setItems(items.map((x, i) => i === idx ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x))}
                />
                <strong>{item.unitCost > 0 ? brl(item.unitCost * item.qty) : '—'}</strong>
                <button className="link-btn" onClick={() => setItems(items.filter((_, i) => i !== idx))}>Remover</button>
              </span>
            </div>
          ))}
          <div className="toolbar" style={{ marginTop: 10 }}>
            <input value={manualName} onChange={(e) => setManualName(e.target.value)} placeholder="Adicionar item manual…" style={{ flex: 1 }} />
            <input type="number" min={1} value={manualQty} onChange={(e) => setManualQty(Math.max(1, Number(e.target.value) || 1))} style={{ width: 80 }} />
            <input type="number" min={0} step="0.01" value={manualCost || ''} onChange={(e) => setManualCost(Number(e.target.value))} placeholder="Custo (opcional)" style={{ width: 140 }} />
            <button className="btn secondary" onClick={() => {
              if (!manualName.trim()) return;
              setItems([...items, {
                productId: '', name: manualName.trim(), category: 'manual', supplier: '',
                stock: 0, minStock: 0, targetStock: 0, consumption: 0,
                suggestedQty: manualQty, qty: manualQty, unitCost: manualCost > 0 ? manualCost : 0,
              }]);
              setManualName(''); setManualQty(1); setManualCost(0);
            }}>Adicionar</button>
          </div>
          <div className="field">
            <label>Texto para WhatsApp (só preparar — enviar é com você)</label>
            <textarea rows={8} readOnly value={text} />
          </div>
          <div className="toolbar">
            <button className="btn" onClick={save}>Salvar lista</button>
            <button className="btn secondary" onClick={() => void copyText()}>{copied ? 'Texto copiado' : 'Copiar texto'}</button>
            <button className="btn secondary" onClick={printA4}>Imprimir A4</button>
          </div>
        </>
      )}
      {printing && createPortal(
        <>
          <style>{PRINT_PAGE_CSS.a4}</style>
          <div className="print-area a4" id="print-area">
            <div className="p-center">
              <img className="p-logo" src={LOGO_DATA_URI} alt={db.settings.shopName} style={{ maxHeight: 90 }} />
              <div className="p-shop"><strong>{db.settings.shopName}</strong></div>
              <div>Lista de compras — {fmtDate(today)} (giro de {windowDays} dias)</div>
            </div>
            <hr />
            <table>
              <tbody>
                {items.map((i, idx) => (
                  <tr key={idx}>
                    <td>{i.qty}x {i.name}{i.supplier ? ` (${i.supplier})` : ''}</td>
                    <td style={{ textAlign: 'right' }}>{i.unitCost > 0 ? brl(i.unitCost * i.qty) : 'sem custo'}</td>
                  </tr>
                ))}
                <tr><td><strong>Total estimado</strong></td><td style={{ textAlign: 'right' }}><strong>{brl(total.total)}</strong></td></tr>
              </tbody>
            </table>
          </div>
        </>,
        (() => {
          let el = document.getElementById('print-root');
          if (!el) { el = document.createElement('div'); el.id = 'print-root'; document.body.appendChild(el); }
          return el;
        })(),
      )}
    </div>
  );
}
