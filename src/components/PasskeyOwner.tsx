import { useEffect, useState } from 'react';
import { alertPopup, confirmPopup } from '../popupQueue';
import { fmtDateTime } from '../store';
import { SkeletonLinhas } from './Skeleton';
import {
  forgetThisDevice, listPasskeyAttempts, listPasskeys, passkeySupported, registerPasskey,
  revokeOwnerSessions, revokePasskey,
  type PasskeyAttempt, type PasskeyInfo,
} from '../passkey';

export default function PasskeyOwner({ onSessionsRevoked }: { onSessionsRevoked?: () => void }) {
  const [creds, setCreds] = useState<PasskeyInfo[] | null>(null);
  const [attempts, setAttempts] = useState<PasskeyAttempt[]>([]);
  const [showAllAttempts, setShowAllAttempts] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const supported = passkeySupported();

  async function refresh() {
    try { setCreds(await listPasskeys()); } catch { setCreds([]); }
    setAttempts(await listPasskeyAttempts().catch(() => []));
  }
  useEffect(() => { void refresh(); }, []);

  async function cadastrar() {
    setBusy(true);
    try {
      await registerPasskey(name.trim() || 'Aparelho do dono');
      setName('');
      await refresh();
      void alertPopup('Chave de acesso cadastrada neste aparelho. Da próxima vez é só entrar com o PIN: este aparelho já fica lembrado por 30 dias.');
    } catch (err) {
      void alertPopup(err instanceof Error ? err.message : 'Não foi possível cadastrar.');
    } finally { setBusy(false); }
  }

  return (
    <div className="panel">
      <h2>Face ID do Dono (chave de acesso)</h2>
      <p className="muted">
        Proteção do acesso do Dono em segundo plano, sem botão na tela de acesso:
        você entra com o PIN normalmente e, <strong>na primeira vez em cada aparelho</strong>,
        o PDV pede a confirmação do Face ID (iPhone), QR do iPhone ou Windows Hello
        (PC). Confirmou uma vez, o aparelho fica lembrado por 30 dias — mesmo saindo
        ou entrando como técnico/atendente — e o PIN entra direto, renovando o prazo.
        Aparelho novo ou depois de 30 dias sem entrar: PIN + Face ID de novo.
        Sem código autenticador: é só Face ID/chave de acesso + PIN.
        Cadastre no seu iPhone primeiro; no PC, cadastre de novo se quiser usar o
        Windows Hello dele. Revogar a chave não libera o PIN em aparelho novo: sem chave ativa,
        aparelho desconhecido fica bloqueado até recadastrar o Face ID num aparelho já conhecido.
      </p>
      {!supported && <p className="notice">Este navegador não suporta chave de acesso. Abra o PDV no Safari do iPhone ou no Chrome/Edge do PC.</p>}
      <div className="toolbar">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome deste aparelho (ex.: Meu iPhone)" style={{ width: 240 }} />
        <button className="btn" disabled={busy || !supported} onClick={() => void cadastrar()}>
          {busy ? 'Aguardando confirmação…' : 'Cadastrar Face ID neste aparelho'}
        </button>
      </div>
      {creds === null ? <SkeletonLinhas linhas={2} />
        : creds.length === 0 ? <p className="muted small">Nenhuma chave cadastrada ainda.</p>
        : creds.map((c) => (
          <div key={c.id} className="toolbar" style={{ justifyContent: 'space-between' }}>
            <span className="small">
              <strong>{c.name}</strong> · cadastrada em {fmtDateTime(c.createdAt)}
              {c.lastUsedAt ? ` · último uso ${fmtDateTime(c.lastUsedAt)}` : ' · ainda não usada'}
              {c.backedUp ? ' · sincronizada na conta do aparelho' : ''}
            </span>
            <button className="btn ghost" disabled={busy} onClick={async () => {
              if (!await confirmPopup(`Revogar a chave “${c.name}”? Aparelho novo não entra só com PIN; se for a última chave, recadastre neste aparelho conhecido.`, 'Revogar chave')) return;
              try { await revokePasskey(c.id); await refresh(); void alertPopup('Chave revogada. Aparelho novo continua bloqueado só com PIN; recadastre o Face ID aqui se era a última chave.'); }
              catch (err) { void alertPopup(err instanceof Error ? err.message : 'Não foi possível revogar.'); }
            }}>Revogar</button>
          </div>
        ))}
      <div className="toolbar">
        <button className="btn secondary" disabled={busy || !creds?.length} onClick={async () => {
          if (!await confirmPopup('Esquecer este aparelho? A chave continua cadastrada, mas a próxima entrada aqui volta a pedir PIN + Face ID. Para testar o Face ID de verdade, é este botão — não revogue a chave.', 'Esquecer este aparelho')) return;
          try { await forgetThisDevice(); void alertPopup('Aparelho esquecido. Saia e entre de novo: vai pedir o PIN e a confirmação do Face ID.'); }
          catch (err) { void alertPopup(err instanceof Error ? err.message : 'Não foi possível esquecer este aparelho.'); }
        }}>Esquecer este aparelho (pedir Face ID na próxima entrada)</button>
      </div>
      <div className="toolbar">
        <button className="btn secondary" disabled={busy} onClick={async () => {
          if (!await confirmPopup('Encerrar as sessões do Dono em todos os aparelhos, inclusive este? Ao concluir, este aparelho também sai da sessão do Dono. Na volta, cada aparelho entra com PIN + Face ID de novo.', 'Encerrar sessões')) return;
          try {
            await revokeOwnerSessions();
            // Sai deste aparelho também, na hora (limpa a cópia local
            // pelo mesmo caminho do botão Sair).
            if (onSessionsRevoked) onSessionsRevoked();
            else void alertPopup('Sessões do Dono encerradas em todos os aparelhos, inclusive este. Saia e entre de novo com PIN + Face ID.');
          }
          catch (err) { void alertPopup(err instanceof Error ? err.message : 'Não foi possível encerrar.'); }
        }}>Encerrar sessões do Dono em todos os aparelhos</button>
      </div>
      <p className="muted small">Perdeu o aparelho? Revogue a chave dele aqui e troque o PIN na aba Equipe.</p>
      {attempts.length > 0 && (
        <>
          <h3>Tentativas recentes no acesso do Dono</h3>
          {(showAllAttempts ? attempts : attempts.slice(0, 3)).map((a, i) => (
            <p key={i} className="small">
              {fmtDateTime(a.created_at)} · {{
                pin_errado: 'PIN errado',
                pin_ok_aguardando_faceid: 'PIN certo em aparelho novo, aguardando Face ID',
                pin_ok_sem_chave_ativa: 'PIN certo em aparelho novo, bloqueado sem chave ativa',
                faceid_ok: 'Face ID confirmado',
                faceid_falha: 'Face ID recusado/desconhecido',
              }[a.kind] || a.kind}{a.ip ? ` · ${a.ip}` : ''}
            </p>
          ))}
          {attempts.length > 3 && (
            <div className="toolbar">
              <button className="btn ghost" onClick={() => setShowAllAttempts(!showAllAttempts)}>
                {showAllAttempts ? 'Mostrar menos' : `Ver tudo (${attempts.length})`}
              </button>
            </div>
          )}
          <p className="muted small">Viu tentativa que não foi você? Troque o PIN na aba Equipe e encerre as sessões acima.</p>
        </>
      )}
    </div>
  );
}
