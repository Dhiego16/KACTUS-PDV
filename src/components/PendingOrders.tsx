import { useMemo, useState } from 'react';
import type { DB, ServiceOrder, User } from '../types';
import { brl, orderTotal, todayISO } from '../store';
import { validWhatsappPhone } from '../unitvNotices';
import {
  buildPendingReminder, pendingOrders, pendingReminderState,
} from '../pendingOrders';
import { alertPopup } from '../popupQueue';

/** Painel de OS paradas (dono/atendente): aprovação >2 dias, pronta
 * há 3/7 dias e reparo com previsão vencida, por urgência. O botão
 * só enfileira o lembrete na fila existente: sai pelo enviador
 * oficial em horário comercial, um por OS+motivo+dia. */
export default function PendingOrders({
  db, update, user, onOpen, compact = false,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
  onOpen: (order: ServiceOrder) => void;
  compact?: boolean;
}) {
  const today = todayISO();
  const items = useMemo(() => pendingOrders(db, today), [db, today]);
  const [showAll, setShowAll] = useState(false);
  // Ocultar as OS paradas deixando só o título (pedido do Dhiego em
  // 02/01/2027); a escolha fica lembrada neste aparelho.
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem('kactus-os-paradas-ocultas') === '1'; } catch { return false; }
  });
  function toggleHidden() {
    setHidden((v) => {
      try { localStorage.setItem('kactus-os-paradas-ocultas', v ? '0' : '1'); } catch { /* sem memória neste aparelho */ }
      return !v;
    });
  }
  const visible = showAll || compact ? items.slice(0, compact ? 8 : items.length) : items.slice(0, 8);

  function remind(item: (typeof items)[number]) {
    const notice = buildPendingReminder(db, item, user, today);
    if (!notice) {
      void alertPopup('Cliente sem telefone válido cadastrado. Corrija o cadastro para enfileirar o lembrete.');
      return;
    }
    if (db.notifications.some((n) => n.id === notice.id)) {
      void alertPopup('Já existe lembrete deste motivo para esta OS hoje. Não duplica.');
      return;
    }
    update((d) => {
      if (!d.notifications.some((n) => n.id === notice.id)) d.notifications.unshift(notice);
    });
    void alertPopup('Lembrete enfileirado. Ele sai pelo WhatsApp da loja em horário comercial (seg–sáb, 8h–19h), pelo enviador oficial.');
  }

  return (
    <div className="panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h2 style={{ margin: 0, flex: 1 }}>OS paradas{items.length ? ` (${items.length})` : ''}</h2>
        <button
          type="button"
          className="btn secondary"
          onClick={toggleHidden}
          aria-expanded={!hidden}
          title={hidden ? 'Mostrar as OS paradas' : 'Ocultar as OS paradas'}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ transform: hidden ? 'rotate(-90deg)' : undefined }}>
            <path d="M6 9l6 6 6-6" />
          </svg>
          {hidden ? 'Mostrar' : 'Ocultar'}
        </button>
      </div>
      {!hidden && (<>
      <p className="muted small">
        Aguardando aprovação há mais de 2 dias, pronta há 3 dias ou mais (urgente aos 7)
        e em reparo com previsão vencida, ordenadas por urgência. OS antiga do SHOficina
        só entra se a entrada for dos últimos 90 dias, para o histórico não inundar a tela.
      </p>
      {items.length === 0 && <p className="muted">Nenhuma OS parada nestes critérios. Fila limpa.</p>}
      {visible.map((item) => {
        const state = pendingReminderState(db.notifications, item, today);
        const phoneOk = validWhatsappPhone(item.customer?.phone || '');
        return (
          <div key={`${item.order.id}-${item.kind}`} className="cart-line" style={{ alignItems: 'flex-start', gap: 12 }}>
            <span style={{ flex: 1 }}>
              <button type="button" className="link-btn" onClick={() => onOpen(item.order)}>
                <strong>OS #{item.order.number}</strong>
              </button>{' '}
              — {item.customer?.name || 'cliente'} • {item.order.deviceBrand} {item.order.deviceModel}
              <br />
              <strong>{item.reason}</strong> <span className="muted small">({item.basis})</span>
              <br />
              <span className="muted small">
                {item.order.status} • {brl(orderTotal(item.order))}{item.order.paid ? ' • paga' : ' • a receber'}
                {state ? ` • lembrete de hoje: ${state.status}${state.sentAt ? ' pelo WhatsApp da loja' : ''}` : ''}
                {!phoneOk ? ' • sem telefone válido' : ''}
              </span>
            </span>
            <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button type="button" className="btn secondary" onClick={() => onOpen(item.order)}>Abrir OS</button>
              <button
                type="button"
                className="btn"
                disabled={!phoneOk || !!state}
                onClick={() => remind(item)}
                title={state ? 'Já há lembrete deste motivo hoje' : 'Enfileirar lembrete no WhatsApp da loja'}
              >
                {state ? 'Lembrete enfileirado' : 'Lembrar no WhatsApp'}
              </button>
            </span>
          </div>
        );
      })}
      {!compact && items.length > 8 && (
        <button type="button" className="btn secondary" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Mostrar menos' : `Mostrar todas (${items.length})`}
        </button>
      )}
      </>)}
    </div>
  );
}
