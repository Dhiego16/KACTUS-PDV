import { useEffect, useState } from 'react';
import { alertPopup, confirmPopup } from '../popupQueue';
import { fmtDateTime } from '../store';
import {
  listPasskeys, passkeySupported, registerPasskey, revokeOwnerSessions, revokePasskey,
  type PasskeyInfo,
} from '../passkey';

export default function PasskeyOwner() {
  const [creds, setCreds] = useState<PasskeyInfo[] | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const supported = passkeySupported();

  async function refresh() {
    try { setCreds(await listPasskeys()); } catch { setCreds([]); }
  }
  useEffect(() => { void refresh(); }, []);

  async function cadastrar() {
    setBusy(true);
    try {
      await registerPasskey(name.trim() || 'Aparelho do dono');
      setName('');
      await refresh();
      void alertPopup('Chave de acesso cadastrada neste aparelho. Na tela de acesso, toque em “Entrar como Dono com Face ID”. O PIN continua valendo como reserva.');
    } catch (err) {
      void alertPopup(err instanceof Error ? err.message : 'Não foi possível cadastrar.');
    } finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <h2>Face ID do Dono (chave de acesso)</h2>
      <p className="muted">
        Entre como Dono confirmando no aparelho, sem digitar o PIN: Face ID no iPhone,
        QR do iPhone ou Windows Hello no PC da loja. O PIN continua como reserva e
        atendente/técnico não mudam. Cadastre no seu iPhone primeiro; no PC, cadastre
        de novo se quiser usar o Windows Hello dele.
      </p>
      {!supported && <p className="notice">Este navegador não suporta chave de acesso. Abra o PDV no Safari do iPhone ou no Chrome/Edge do PC.</p>}
      <div className="toolbar">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome deste aparelho (ex.: Meu iPhone)" style={{ width: 240 }} />
        <button className="btn" disabled={busy || !supported} onClick={() => void cadastrar()}>
          {busy ? 'Aguardando confirmação…' : 'Cadastrar Face ID neste aparelho'}
        </button>
      </div>
      {creds === null ? <p className="muted small">Carregando chaves…</p>
        : creds.length === 0 ? <p className="muted small">Nenhuma chave cadastrada ainda.</p>
        : creds.map((c) => (
          <div key={c.id} className="toolbar" style={{ justifyContent: 'space-between' }}>
            <span className="small">
              <strong>{c.name}</strong> · cadastrada em {fmtDateTime(c.createdAt)}
              {c.lastUsedAt ? ` · último uso ${fmtDateTime(c.lastUsedAt)}` : ' · ainda não usada'}
              {c.backedUp ? ' · sincronizada na conta do aparelho' : ''}
            </span>
            <button className="btn ghost" disabled={busy} onClick={async () => {
              if (!await confirmPopup(`Revogar a chave “${c.name}”? Esse aparelho volta a entrar só com PIN.`, 'Revogar chave')) return;
              try { await revokePasskey(c.id); await refresh(); void alertPopup('Chave revogada.'); }
              catch (err) { void alertPopup(err instanceof Error ? err.message : 'Não foi possível revogar.'); }
            }}>Revogar</button>
          </div>
        ))}
      <div className="toolbar">
        <button className="btn secondary" disabled={busy} onClick={async () => {
          if (!await confirmPopup('Encerrar as sessões do Dono em todos os aparelhos? Quem estiver logado como Dono vai precisar entrar de novo.', 'Encerrar sessões')) return;
          try { await revokeOwnerSessions(); void alertPopup('Sessões do Dono encerradas nos outros aparelhos.'); }
          catch (err) { void alertPopup(err instanceof Error ? err.message : 'Não foi possível encerrar.'); }
        }}>Encerrar sessões do Dono em todos os aparelhos</button>
      </div>
      <p className="muted small">Perdeu o aparelho? Revogue a chave dele aqui e troque o PIN na aba Equipe.</p>
    </div>
  );
}
