import { useMemo, useState } from 'react';
import type { DB } from '../types';
import { brl, fmtDate, uid } from '../store';
import { computeCommission } from '../commission';

export default function CommissionReport({ db, update }: { db: DB; update: (fn: (d: DB) => void) => void }) {
  const now = new Date();
  const [month, setMonth] = useState(now.toISOString().slice(0, 7));
  const [techId, setTechId] = useState('');
  const [servicePct, setServicePct] = useState('10');
  const [partPct, setPartPct] = useState('0');
  const [effective, setEffective] = useState(now.toISOString().slice(0, 10));
  const period = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const end = new Date(y, m, 0).toISOString().slice(0, 10);
    return { start: `${month}-01`, end };
  }, [month]);
  const rows = useMemo(() => computeCommission(db, period), [db, period]);
  const technicians = db.users.filter((u) => u.role === 'tecnico' || u.role === 'admin');

  function addRule() {
    const tech = technicians.find((u) => u.id === techId);
    if (!tech) { window.alert('Selecione o técnico.'); return; }
    const sp = Number(servicePct.replace(',', '.')); const pp = Number(partPct.replace(',', '.'));
    if (!(sp >= 0 && sp <= 100) || !(pp >= 0 && pp <= 100)) { window.alert('Percentual deve ficar entre 0 e 100.'); return; }
    update((d) => {
      d.commissionRules.unshift({
        id: `com-${uid()}`, technicianId: tech.id, technicianName: tech.name,
        servicePercent: sp, partPercent: pp, effectiveFrom: effective,
        createdAt: new Date().toISOString(),
      });
    });
  }

  return (
    <div className="panel">
      <h2>Comissão e retrabalho por técnico</h2>
      <p className="muted small">
        Comissão só sobre OS entregue e paga, pela data de entrega (sem data de entrega, pela entrada).
        Serviço = mão de obra + item avulso; peça = item do estoque; desconto entra proporcional.
        Retrabalho = OS de garantia aberta no mês, atribuída ao técnico da OS original.
        OS sem técnico fica em “Sem técnico” — histórica não inventa responsável. Só o dono vê estes valores.
      </p>
      <div className="toolbar">
        <label>Mês <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></label>
      </div>
      {rows.length === 0 && <p className="muted">Nenhuma OS entregue e paga neste mês.</p>}
      {rows.length > 0 && (
        <table className="data">
          <thead><tr><th>Técnico</th><th className="num">OS entregues/pagas</th><th className="num">Produzido</th><th className="num">Base serviço</th><th className="num">Base peça</th><th className="num">Comissão</th><th className="num">Retrabalho</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.technicianId || 'sem'}>
                <td data-label="Técnico">{r.technicianName}{r.withoutRule > 0 ? ` (${r.withoutRule} sem regra)` : ''}</td>
                <td data-label="OS" className="num">{r.delivered}</td>
                <td data-label="Produzido" className="num">{brl(r.produced)}</td>
                <td data-label="Serviço" className="num">{brl(r.serviceBase)}</td>
                <td data-label="Peça" className="num">{brl(r.partBase)}</td>
                <td data-label="Comissão" className="num"><strong>{brl(r.commission)}</strong></td>
                <td data-label="Retrabalho" className="num">{r.rework}{r.delivered > 0 ? ` (${Math.round(r.reworkRate * 100)}%)` : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {rows.some((r) => r.reworkOrders.length > 0) && (
        <div>
          <h3>Retornos em garantia no mês</h3>
          {rows.flatMap((r) => r.reworkOrders.map((o) => (
            <div key={o.id} className="muted">OS #{o.number} (garantia da OS {o.originalNumber ? `#${o.originalNumber}` : 'original não encontrada'}) — {r.technicianName} — aberta em {fmtDate(o.createdAt)}</div>
          )))}
        </div>
      )}
      <h3>Regra de comissão</h3>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <select value={techId} onChange={(e) => setTechId(e.target.value)}>
          <option value="">Técnico…</option>
          {technicians.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
        <label>% serviço <input inputMode="decimal" value={servicePct} onChange={(e) => setServicePct(e.target.value)} style={{ width: 70 }} /></label>
        <label>% peça <input inputMode="decimal" value={partPct} onChange={(e) => setPartPct(e.target.value)} style={{ width: 70 }} /></label>
        <label>Vale desde <input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} /></label>
        <button className="btn" onClick={addRule}>Salvar regra</button>
      </div>
      {db.commissionRules.length === 0 && <p className="muted">Nenhuma regra cadastrada — sem regra, comissão sai R$ 0,00 e a OS aparece como “sem regra”.</p>}
      {db.commissionRules.map((r) => (
        <div key={r.id} className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <span>{r.technicianName}: {r.servicePercent}% serviço, {r.partPercent}% peça, desde {r.effectiveFrom ? fmtDate(r.effectiveFrom) : 'sempre'}</span>
          <button className="btn btn-sm btn-ghost" onClick={() => update((d) => { d.commissionRules = d.commissionRules.filter((x) => x.id !== r.id); })}>Apagar regra</button>
        </div>
      ))}
      <p className="muted small">Para contar retrabalho, abra a OS de garantia e ligue em “Retorno em garantia da OS” no detalhe dela.</p>
    </div>
  );
}
