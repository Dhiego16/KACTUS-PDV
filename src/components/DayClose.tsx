import { useMemo, useState } from 'react';
import type { DB } from '../types';
import { brl, todayISO } from '../store';
import { computeDayClose, dayCloseText } from '../dayClose';
import { alertPopup } from '../popupQueue';

/** Fechamento do dia em um toque: resumo do dia (ou de dia anterior)
 * a partir das vendas, OS entregues e despesas já registradas. */
export default function DayClose({ db }: { db: DB }) {
  const [date, setDate] = useState(todayISO());
  const close = useMemo(() => computeDayClose(db, date), [db, date]);
  const text = dayCloseText(close, db.settings.shopName);

  async function share() {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Fechamento do dia', text });
        return;
      } catch {
        // Cancelado pela pessoa: não é erro.
        return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      await alertPopup('Resumo do fechamento copiado. Cole onde quiser enviar.');
    } catch {
      await alertPopup(text);
    }
  }

  function print() {
    const w = window.open('', '_blank');
    if (!w) {
      void alertPopup('O navegador bloqueou a janela de impressão. Use Compartilhar resumo.');
      return;
    }
    const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    w.document.write(`<html><head><title>Fechamento do dia</title></head><body><pre style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6">${esc}</pre></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  return (
    <div className="panel">
      <h2>Fechamento do dia</h2>
      <div className="toolbar">
        <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value || todayISO())} aria-label="Dia do fechamento" />
        <span className="spacer" />
        <button className="btn secondary" onClick={() => void share()}>Compartilhar resumo</button>
        <button className="btn secondary" onClick={print}>Imprimir resumo</button>
      </div>
      <div className="cards">
        <div className="card"><div className="label">Vendas do dia</div><div className="value">{brl(close.salesTotal)}</div><div className="detail">{close.salesCount} venda(s){close.importedPaidCount ? ` + ${close.importedPaidCount} OS importada(s) paga(s)` : ''}</div></div>
        <div className="card"><div className="label">OS entregues</div><div className="value">{close.deliveredCount}</div><div className="detail">Recebido de OS: {brl(close.osReceived)} ({close.osReceivedCount} OS)</div></div>
        <div className="card"><div className="label">Despesas do dia</div><div className="value">{brl(close.expensesTotal)}</div><div className="detail">Sangrias {brl(close.sangriaTotal)} • Suprimentos {brl(close.suprimentoTotal)}</div></div>
        <div className="card"><div className="label">Dinheiro esperado na gaveta</div><div className="value">{brl(close.expectedCash)}</div><div className="detail">Fundo {brl(close.openingBalance)}{close.hasSession ? '' : ' (sem caixa aberto no dia)'} + dinheiro − despesas − sangrias</div></div>
      </div>
      {close.byMethod.length === 0 ? (
        <p className="muted">Nenhuma venda nem OS importada paga neste dia. Os valores acima estão zerados porque não há registro, não por erro.</p>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Forma de pagamento</th><th className="num">Vendas</th><th className="num">Total</th></tr></thead>
            <tbody>
              {close.byMethod.map((x) => (
                <tr key={x.method}><td data-label="Forma de pagamento">{x.method}</td><td data-label="Vendas" className="num">{x.count}</td><td data-label="Total" className="num">{brl(x.total)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
