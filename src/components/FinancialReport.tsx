import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { DB } from '../types';
import { brl, fmtDate, todayISO } from '../store';
import { computeFinancialReport, monthPeriod, reportCsv, type ReportPeriod } from '../report';
import { PRINT_PAGE_CSS } from '../printFormat';
import { LOGO_DATA_URI } from '../logo';

/** Relatório financeiro do Dono (30/12/2026): só aparece no Painel do
 * dono (aba admin). OS pela data de entrada, recebido pela data da
 * venda no caixa, histórica do SHOficina separada, lucro só com custo
 * conhecido + cobertura. */
export default function FinancialReport({ db }: { db: DB }) {
  const today = todayISO();
  const [mode, setMode] = useState<'hoje' | 'mes' | 'custom'>('hoje');
  const [customStart, setCustomStart] = useState(today);
  const [customEnd, setCustomEnd] = useState(today);
  const [rankBy, setRankBy] = useState<'qty' | 'revenue'>('qty');
  const [printing, setPrinting] = useState(false);

  const period: ReportPeriod = mode === 'hoje'
    ? { start: today, end: today }
    : mode === 'mes'
      ? monthPeriod(today)
      : { start: customStart <= customEnd ? customStart : customEnd, end: customStart <= customEnd ? customEnd : customStart };
  const rep = useMemo(() => computeFinancialReport(db, period), [db, period.start, period.end]);
  const parts = (rankBy === 'qty' ? rep.partsByQty : rep.partsByRevenue).slice(0, 15);
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const delta = (cur: number, prev: number) => {
    if (!prev) return cur ? 'sem base no período anterior' : 'igual ao período anterior';
    const d = Math.round(((cur - prev) / Math.abs(prev)) * 100);
    return `${d >= 0 ? '+' : ''}${d}% vs. período anterior (${brl(prev)})`;
  };

  function exportCsv() {
    const blob = new Blob([reportCsv(rep)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kactus-relatorio-financeiro-${period.start}-${period.end}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function printA4() {
    setPrinting(true);
    setTimeout(() => { window.print(); setPrinting(false); }, 60);
  }

  const summary = (
    <>
      <div className="cards">
        <div className="card"><div className="label">OS no período (entrada)</div><div className="value">{brl(rep.os.faturado)}</div><div className="detail">{rep.os.count} OS • ticket médio {brl(rep.os.ticket)}<br />{delta(rep.os.faturado, rep.previous.osFaturado)}</div></div>
        <div className="card"><div className="label">Recebido de OS no caixa</div><div className="value">{brl(rep.os.recebidoCaixa)}</div><div className="detail">{rep.os.recebidoCount} venda(s) de OS no período</div></div>
        <div className="card"><div className="label">Lucro conhecido de OS</div><div className="value">{brl(rep.os.profitKnown)}</div><div className="detail">cobertura de custo {pct(rep.os.profitCoverage)} • {rep.os.itemsSemCusto} de {rep.os.itemsTotal} item(ns) sem custo</div></div>
        <div className="card"><div className="label">A receber (OS do período)</div><div className="value">{brl(rep.os.aReceber)}</div><div className="detail">{rep.os.aReceberCount} OS não paga(s) • pagas {rep.os.pagas} ({brl(rep.os.pagasValor)})</div></div>
      </div>
      <div className="cards">
        <div className="card"><div className="label">Aparelho no caixa</div><div className="value">{brl(rep.aparelho.total)}</div><div className="detail">{rep.aparelho.count} venda(s) • histórico SHOficina sem caixa: {rep.aparelho.historico.count} ({brl(rep.aparelho.historico.total)})</div></div>
        <div className="card"><div className="label">Venda comum</div><div className="value">{brl(rep.vendaComum.total)}</div><div className="detail">{rep.vendaComum.count} venda(s) • lucro conhecido {brl(rep.vendaComum.profitKnown)} ({pct(rep.vendaComum.profitCoverage)})</div></div>
        <div className="card"><div className="label">Assinaturas UniTV</div><div className="value">{brl(rep.unitv.total)}</div><div className="detail">{rep.unitv.count} renovação(ões) pelo PDV</div></div>
        <div className="card"><div className="label">Contas a receber (fiado/parcelas)</div><div className="value">{brl(rep.contasReceber.aberto)}</div><div className="detail">atrasado {brl(rep.contasReceber.atrasado)} • recebido no período {brl(rep.contasReceber.recebidoPeriodo)} (já está no caixa)</div></div>
        <div className="card"><div className="label">Total recebido no caixa</div><div className="value">{brl(rep.totalGeralCaixa)}</div><div className="detail">{delta(rep.totalGeralCaixa, rep.previous.recebidoCaixa)}</div></div>
      </div>
      <p className="muted small">
        OS histórica do SHOficina: {rep.os.legacy.count} OS, {brl(rep.os.legacy.total)} (pagas {brl(rep.os.legacy.pagasValor)}, sem caixa) •
        OS lançada no PDV: {rep.os.pdv.count} OS, {brl(rep.os.pdv.total)} •
        Despesas {brl(rep.despesas.despesa)} • Sangria {brl(rep.despesas.sangria)} • Suprimento {brl(rep.despesas.suprimento)} •
        Resultado do caixa {brl(rep.despesas.resultadoCaixa)} •
        Lucro conhecido total (OS + venda comum) {brl(rep.lucroConhecidoTotal)} ({delta(rep.lucroConhecidoTotal, rep.previous.lucroConhecido)})
      </p>
    </>
  );

  return (
    <div className="panel">
      <h2>Relatório financeiro</h2>
      <p className="muted small">
        OS conta pela data de entrada; dinheiro recebido conta pela data da venda no caixa.
        Lucro só onde há custo conhecido (custo lançado na peça ou custo atual do produto), com a cobertura do lado — sem custo, sem inventar.
        A mão de obra já vem no preço da peça/serviço.
      </p>
      <div className="toolbar">
        <button className={`btn ${mode === 'hoje' ? '' : 'secondary'}`} onClick={() => setMode('hoje')}>Hoje</button>
        <button className={`btn ${mode === 'mes' ? '' : 'secondary'}`} onClick={() => setMode('mes')}>Este mês</button>
        <button className={`btn ${mode === 'custom' ? '' : 'secondary'}`} onClick={() => setMode('custom')}>Personalizado</button>
        {mode === 'custom' && (
          <>
            <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} />
            <span>até</span>
            <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} />
          </>
        )}
        <span className="spacer" />
        <button className="btn secondary" onClick={exportCsv}>Exportar CSV</button>
        <button className="btn secondary" onClick={printA4}>Imprimir A4</button>
      </div>
      <p className="small"><strong>{fmtDate(period.start)} a {fmtDate(period.end)}</strong></p>
      {summary}
      <div className="grid-2">
        <div>
          <h3>OS por status (entrada no período)</h3>
          {rep.os.byStatus.length === 0 && <p className="muted">Nenhuma OS no período.</p>}
          {rep.os.byStatus.map((s) => (
            <div key={s.status} className="cart-line"><span>{s.status} • {s.count} OS</span><strong>{brl(s.total)}</strong></div>
          ))}
          <h3>Recebido de OS por forma de pagamento</h3>
          {rep.os.byPayment.length === 0 && <p className="muted">Nenhum recebimento de OS no caixa no período.</p>}
          {rep.os.byPayment.map((p) => (
            <div key={p.method} className="cart-line"><span>{p.method}</span><strong>{brl(p.total)}</strong></div>
          ))}
          <h3>Caixa por forma de pagamento</h3>
          {rep.caixa.byPayment.map((p) => (
            <div key={p.method} className="cart-line"><span>{p.method}</span><strong>{brl(p.total)}</strong></div>
          ))}
        </div>
        <div>
          <h3>Peças/serviços mais vendidos nas OS</h3>
          <div className="toolbar">
            <button className={`btn ${rankBy === 'qty' ? '' : 'secondary'}`} onClick={() => setRankBy('qty')}>Por quantidade</button>
            <button className={`btn ${rankBy === 'revenue' ? '' : 'secondary'}`} onClick={() => setRankBy('revenue')}>Por valor</button>
          </div>
          {parts.length === 0 && <p className="muted">Nenhuma peça/serviço nas OS do período.</p>}
          {parts.map((p) => (
            <div key={p.name} className="cart-line">
              <span>{p.name} • {p.qty}x • lucro conhecido {brl(p.profitKnown)} ({pct(p.coverage)})</span>
              <strong>{brl(p.revenue)}</strong>
            </div>
          ))}
        </div>
      </div>
      {printing && createPortal(
        <>
          <style>{PRINT_PAGE_CSS.a4}</style>
          <div className="print-area a4" id="print-area">
            <div className="p-center">
              <img className="p-logo" src={LOGO_DATA_URI} alt={db.settings.shopName} style={{ maxHeight: 90 }} />
              <div className="p-shop"><strong>{db.settings.shopName}</strong></div>
              <div>Relatório financeiro — {fmtDate(period.start)} a {fmtDate(period.end)}</div>
              <div>OS pela data de entrada; recebido pela data da venda no caixa. Lucro só com custo conhecido.</div>
            </div>
            <hr />
            <table>
              <tbody>
                <tr><td>OS no período ({rep.os.count}, ticket {brl(rep.os.ticket)})</td><td style={{ textAlign: 'right' }}>{brl(rep.os.faturado)}</td></tr>
                <tr><td>OS histórica SHOficina ({rep.os.legacy.count}, sem caixa)</td><td style={{ textAlign: 'right' }}>{brl(rep.os.legacy.total)}</td></tr>
                <tr><td>OS lançada no PDV ({rep.os.pdv.count})</td><td style={{ textAlign: 'right' }}>{brl(rep.os.pdv.total)}</td></tr>
                <tr><td>Recebido de OS no caixa</td><td style={{ textAlign: 'right' }}>{brl(rep.os.recebidoCaixa)}</td></tr>
                <tr><td>A receber das OS do período ({rep.os.aReceberCount})</td><td style={{ textAlign: 'right' }}>{brl(rep.os.aReceber)}</td></tr>
                <tr><td>Lucro conhecido de OS (cobertura {pct(rep.os.profitCoverage)})</td><td style={{ textAlign: 'right' }}>{brl(rep.os.profitKnown)}</td></tr>
                <tr><td>Aparelho no caixa ({rep.aparelho.count})</td><td style={{ textAlign: 'right' }}>{brl(rep.aparelho.total)}</td></tr>
                <tr><td>Venda comum ({rep.vendaComum.count})</td><td style={{ textAlign: 'right' }}>{brl(rep.vendaComum.total)}</td></tr>
                <tr><td>Assinaturas UniTV ({rep.unitv.count})</td><td style={{ textAlign: 'right' }}>{brl(rep.unitv.total)}</td></tr>
                <tr><td><strong>Total recebido no caixa</strong></td><td style={{ textAlign: 'right' }}><strong>{brl(rep.totalGeralCaixa)}</strong></td></tr>
                <tr><td>Despesas / sangria / suprimento</td><td style={{ textAlign: 'right' }}>{brl(rep.despesas.despesa)} / {brl(rep.despesas.sangria)} / {brl(rep.despesas.suprimento)}</td></tr>
                <tr><td>Resultado do caixa</td><td style={{ textAlign: 'right' }}>{brl(rep.despesas.resultadoCaixa)}</td></tr>
              </tbody>
            </table>
            <hr />
            <div><strong>Peças/serviços mais vendidos nas OS</strong></div>
            <table>
              <tbody>
                {parts.map((p) => (
                  <tr key={p.name}><td>{p.qty}x {p.name}</td><td style={{ textAlign: 'right' }}>{brl(p.revenue)}</td></tr>
                ))}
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
