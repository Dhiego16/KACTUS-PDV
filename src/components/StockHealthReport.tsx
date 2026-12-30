import { useMemo, useState } from 'react';
import type { DB } from '../types';
import { brl, fmtDate } from '../store';
import { computeStockHealth } from '../stockHealth';

export default function StockHealthReport({ db, update }: { db: DB; update: (fn: (d: DB) => void) => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const target = db.settings.marginTargetPercent ?? 30;
  const [targetInput, setTargetInput] = useState(String(target));
  const health = useMemo(() => computeStockHealth(db, today, target), [db, today, target]);

  return (
    <div className="panel">
      <h2>Peça encalhada e margem baixa</h2>
      {!health.hasProducts ? (
        <p className="muted">
          Nenhum produto cadastrado ainda. Cadastre no Estoque com custo, estoque mínimo e alvo:
          aí este relatório mostra o que está parado há 30/60/90 dias, quanto tem parado em custo
          e o que vende muito com margem baixa. A lista de compras também passa a sugerir reposição.
        </p>
      ) : (
        <>
          <p className="muted small">
            Sem giro = não entrou em OS nem em venda comum no período (item de recebimento não conta).
            Produto nunca movimentado conta desde o cadastro; sem data de cadastro, idade desconhecida.
            Estoque parado em custo: <strong>{brl(health.stockValueKnown)}</strong> com custo conhecido em{' '}
            {health.stockItemsKnown} de {health.stockItemsTotal} itens com estoque
            ({Math.round(health.costCoverage * 100)}% de cobertura).
            Encalhado há 90 dias ou mais não entra na lista de compras.
          </p>
          {([90, 60, 30] as const).map((bucket) => {
            const items = bucket === 90 ? health.buckets.d90 : bucket === 60 ? health.buckets.d60 : health.buckets.d30;
            return (
              <div key={bucket}>
                <h3>Sem giro há {bucket} dias ou mais ({items.length})</h3>
                {items.length === 0 && <p className="muted">Nada parado nesta faixa.</p>}
                {items.slice(0, 30).map((i) => (
                  <div key={i.product.id} className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                    <span>{i.product.name} — estoque {i.product.stock} — {i.daysStale} dias sem giro
                      {i.lastMovement ? ` (último em ${fmtDate(i.lastMovement)})` : ' (nunca movimentado)'}</span>
                    <span>{i.stockValueCost != null ? `${brl(i.stockValueCost)} em custo` : 'sem custo cadastrado'}</span>
                  </div>
                ))}
              </div>
            );
          })}
          <h3>Margem baixa (abaixo da alvo)</h3>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <label>Margem alvo % <input inputMode="decimal" value={targetInput} onChange={(e) => setTargetInput(e.target.value)} style={{ width: 70 }} /></label>
            <button className="btn btn-sm" onClick={() => {
              const v = Number(targetInput.replace(',', '.'));
              if (!(v >= 0 && v <= 95)) { window.alert('Margem alvo deve ficar entre 0 e 95%.'); return; }
              update((d) => { d.settings.marginTargetPercent = v; });
            }}>Salvar alvo</button>
            <span className="muted small">Só item com custo conhecido e giro; preço mínimo sugerido = custo ÷ (1 − margem alvo).</span>
          </div>
          {health.lowMargin.length === 0 && <p className="muted">Nenhum item girando abaixo da margem alvo (ou falta cadastrar custo).</p>}
          {health.lowMargin.slice(0, 30).map((i) => (
            <div key={i.product.id} className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <span>{i.product.name} — vendeu {i.qtySold}x ({brl(i.revenue)}) — margem {i.marginPercent}%</span>
              <span>custo {brl(i.product.cost)} • preço {brl(i.product.price)} • mínimo sugerido {brl(i.suggestedMinPrice)}</span>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
