import { useMemo, useState } from 'react';
import type { DB } from '../types';
import { brl, todayISO } from '../store';
import { computeDaySummary, daySummaryText } from '../daySummary';
import { alertPopup } from '../popupQueue';

/** Resumo do dia do Dono (02/01/2027, amostra aprovada): contagem
 * por forma — Pix, cartão e dinheiro — sem abrir/fechar caixa e sem
 * gaveta. Só aparece no login do Dono (quem chama é o CashRegister). */
export default function DaySummary({ db }: { db: DB }) {
  const [date, setDate] = useState(todayISO());
  const s = useMemo(() => computeDaySummary(db, date), [db, date]);
  const text = daySummaryText(s, db.settings.shopName);
  const [y, m, d] = date.split('-');
  const weekday = new Date(`${date}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long' });

  function print() {
    const w = window.open('', '_blank');
    if (!w) {
      void alertPopup('O navegador bloqueou a janela de impressão. Libere a janela e tente de novo.');
      return;
    }
    const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    w.document.write(`<html><head><title>Resumo do dia</title><style>@page{size:A4;margin:15mm}body{background:#fff;color:#111}</style></head><body><pre style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6">${esc}</pre></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  const row = (label: string, value: string, strong = false) => (
    <div className="resumo-dia-row" key={label}>
      <span>{label}</span>
      <strong className={strong ? 'resumo-dia-strong' : undefined}>{value}</strong>
    </div>
  );

  return (
    <div className="panel resumo-dia">
      <div className="toolbar" style={{ alignItems: 'flex-start' }}>
        <div>
          <h2 style={{ marginBottom: 2 }}>Resumo do dia</h2>
          <p className="muted small" style={{ margin: 0, textTransform: 'capitalize' }}>{weekday}, {d}/{m}/{y}</p>
        </div>
        <span className="spacer" />
        <label className="small muted">
          Ver outro dia{' '}
          <input type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value || todayISO())} aria-label="Dia do resumo" />
        </label>
      </div>

      <div className="resumo-dia-cards">
        <div className="card resumo-dia-pix">
          <div className="label">Entrou no Pix</div>
          <div className="value">{brl(s.pix.total)}</div>
          <div className="detail">{s.pix.count} recebimento(s)</div>
        </div>
        <div className="card resumo-dia-cartao">
          <div className="label">Entrou no cartão</div>
          <div className="value">{brl(s.cartao.total)}</div>
          <div className="detail">débito {brl(s.cartaoDebito)} • crédito {brl(s.cartaoCredito)}{s.cartaoSemTipo ? ` • sem tipo ${brl(s.cartaoSemTipo)}` : ''}</div>
        </div>
        <div className="card resumo-dia-dinheiro">
          <div className="label">Entrou em dinheiro</div>
          <div className="value">{brl(s.dinheiro.total)}</div>
          <div className="detail">{s.dinheiro.count} recebimento(s)</div>
        </div>
      </div>

      {(s.dividido.count > 0 || s.naoInformado.count > 0 || s.outras.length > 0) && (
        <div className="resumo-dia-outras">
          {s.dividido.count > 0 && row(`Dividido (${s.dividido.count} recebimento(s))`, brl(s.dividido.total))}
          {s.naoInformado.count > 0 && row(`Forma não informada (${s.naoInformado.count} recebimento(s))`, brl(s.naoInformado.total))}
          {s.outras.map((o) => row(`${o.method} (${o.count} recebimento(s))`, brl(o.total)))}
        </div>
      )}

      <div className="grid-2">
        <div className="resumo-dia-box">
          <h3>De onde veio</h3>
          {row(`${s.osEntregues.count} OS entregue(s)`, brl(s.osEntregues.total))}
          {row('Vendas', brl(s.vendas.total))}
          {row('Assinaturas', brl(s.assinaturas.total))}
          <div className="resumo-dia-total">{row('Total que entrou', brl(s.totalEntrou), true)}</div>
        </div>
        <div className="resumo-dia-box">
          <h3>Despesas do dia</h3>
          {s.despesas.length === 0
            ? row('Nenhuma despesa lançada', brl(0))
            : s.despesas.map((e, i) => (
              <div className="resumo-dia-row" key={`${e.description}-${i}`}>
                <span>{e.description}</span><strong>{brl(e.amount)}</strong>
              </div>
            ))}
          <div className="resumo-dia-total">{row('Total de despesas', brl(s.despesasTotal), true)}</div>
        </div>
      </div>

      <div className="resumo-dia-sobrou">
        <div>
          <div className="label">Sobrou no dia</div>
          <div className="value">{brl(s.sobrou)}</div>
        </div>
        <div className="resumo-dia-sobrou-conta">
          <div>entrou {brl(s.totalEntrou)} − despesas {brl(s.despesasTotal)}</div>
          <div className="muted small">Pix e cartão conferem com o banco.</div>
        </div>
      </div>

      {s.recebimentos === 0 && (
        <p className="muted">Nenhum recebimento neste dia. Os valores estão zerados porque não há registro, não por erro.</p>
      )}
      <div className="toolbar" style={{ marginTop: 14 }}>
        <button className="btn" onClick={print}>Imprimir resumo</button>
      </div>
    </div>
  );
}
