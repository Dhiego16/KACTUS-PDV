import { useEffect, useRef, useState } from 'react';
import { getIdToken } from '../cloud';
import { fmtDate } from '../store';
import { alertPopup, confirmPopup } from '../popupQueue';
import { confirmOwnerPasskey } from '../passkey';
import { SkeletonLinhas } from './Skeleton';

/**
 * Instalação segura do certificado A1 (31/12/2026), só do Dono.
 * O arquivo .pfx/.p12 e a senha vão direto deste formulário HTTPS
 * para o servidor, que valida e guarda criptografado. Nada fica
 * salvo neste aparelho, no cadastro da loja ou na sincronização —
 * e nunca deve ir pelo chat.
 */
interface CertificateStatus {
  installed: true;
  subject: string;
  cnpjMasked: string;
  holderKind?: string;
  relationship?: string;
  relationshipWarning?: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  chainCount: number;
  chainWarning: string;
  installedAt: string;
}

async function callCert(body: Record<string, unknown>): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const idToken = await getIdToken();
  if (!idToken) return { ok: false, status: 401, data: { error: 'Sessão expirada. Saia e entre novamente.' } };
  try {
    const res = await fetch('/api/nfse', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'Não foi possível falar com o servidor. Confira a internet e tente de novo.' } };
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read'));
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.readAsDataURL(file);
  });
}

export default function NfseCertificate() {
  const [cert, setCert] = useState<CertificateStatus | null>(null);
  const [encryptionReady, setEncryptionReady] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState('');
  const [password, setPassword] = useState('');
  const [relationship, setRelationship] = useState('proprio');
  const [confirmRelationship, setConfirmRelationship] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileDataRef = useRef<File | null>(null);

  async function refresh() {
    setLoading(true);
    const r = await callCert({ action: 'certState' });
    setLoading(false);
    if (r.ok) {
      setCert((r.data.certificate as CertificateStatus | null) || null);
      setEncryptionReady(r.data.encryptionReady === true);
    }
  }

  useEffect(() => { void refresh(); }, []);

  function clearForm() {
    setPassword('');
    setFileName('');
    fileDataRef.current = null;
    if (fileRef.current) fileRef.current.value = '';
  }

  async function install() {
    const file = fileDataRef.current;
    if (!file) { void alertPopup('Escolha o arquivo .pfx ou .p12 do certificado A1 da loja.'); return; }
    if (!/\.p(12|fx)$/i.test(file.name)) {
      void alertPopup('Esse arquivo não parece um certificado A1. Envie o arquivo .pfx ou .p12 original da certificadora.');
      return;
    }
    if (!password) { void alertPopup('Digite a senha do certificado. Ela vai só para o servidor, criptografada, e não fica salva neste aparelho.'); return; }
    if (relationship !== 'proprio' && !confirmRelationship) {
      void alertPopup('Marque a confirmação do vínculo: certificado de representante só emite se o vínculo estiver vigente (responsável legal no cadastro do CNPJ, procuração eletrônica da NFS-e na Receita ou mesma raiz).');
      return;
    }
    if (cert) {
      const ok = await confirmPopup(
        `Já existe um certificado instalado (${cert.subject}, válido até ${fmtDate(cert.validTo)}). Trocar pelo novo? O antigo sai e só o novo passa a valer.`,
        'Trocar certificado',
      );
      if (!ok) return;
    }
    if (await confirmOwnerPasskey() === 'cancelled') {
      void alertPopup('Confirmação do Dono não concluída. Nada foi instalado.');
      return;
    }
    setBusy(true);
    try {
      const pfxBase64 = await fileToBase64(file);
      const r = await callCert({
        action: 'certInstall',
        pfxBase64,
        password,
        confirmReplace: Boolean(cert),
        relationship,
        confirmRelationship,
      });
      if (r.ok) {
        const installed = r.data.certificate as CertificateStatus;
        setCert(installed);
        clearForm();
        void alertPopup(
          `Certificado instalado: ${installed.subject}, ${installed.holderKind === 'cpf' ? 'CPF' : 'CNPJ'} ${installed.cnpjMasked}, válido até ${fmtDate(installed.validTo)}.${installed.relationshipWarning ? ` ${installed.relationshipWarning}` : ''}${installed.chainWarning ? ` Atenção: ${installed.chainWarning}` : ''} Agora é conferir a configuração, marcar a sua conferência e fazer a primeira nota em homologação.`,
        );
      } else {
        void alertPopup(String(r.data.error || 'O servidor recusou o certificado. Confira arquivo e senha e tente de novo.'));
      }
    } catch {
      void alertPopup('Não consegui ler o arquivo neste aparelho. Tente de novo.');
    } finally {
      setBusy(false);
      setPassword('');
    }
  }

  async function remove() {
    if (!cert) return;
    const ok = await confirmPopup(
      `Remover o certificado instalado (${cert.subject})? Sem ele, o PDV não emite nota até instalar outro.`,
      'Remover certificado',
    );
    if (!ok) return;
    if (await confirmOwnerPasskey() === 'cancelled') {
      void alertPopup('Confirmação do Dono não concluída. Certificado mantido.');
      return;
    }
    setBusy(true);
    const r = await callCert({ action: 'certRemove', confirm: true });
    setBusy(false);
    if (r.ok) {
      setCert(null);
      clearForm();
      void alertPopup('Certificado removido do servidor.');
    } else {
      void alertPopup(String(r.data.error || 'Não consegui remover o certificado.'));
    }
  }

  const daysLeft = cert
    ? Math.ceil((Date.parse(cert.validTo) - Date.now()) / 86400000)
    : null;

  return (
    <div style={{ border: '1px solid var(--border, #334155)', borderRadius: 12, padding: 12, marginBottom: 12 }}>
      <h3 style={{ marginTop: 0 }}>Certificado digital A1 da loja</h3>
      {loading ? (
        <SkeletonLinhas linhas={3} />
      ) : cert ? (
        <p className="muted small">
          <strong>Instalado:</strong> {cert.subject} · {cert.holderKind === 'cpf' ? 'CPF' : 'CNPJ'} {cert.cnpjMasked}
          {cert.relationship && cert.relationship !== 'proprio' ? <> · vínculo: {cert.relationship === 'responsavel_legal' ? 'responsável legal' : cert.relationship === 'procurador' ? 'procurador' : 'mesma raiz (matriz/filial)'}</> : null}
          {cert.issuer ? <> · emissor {cert.issuer}</> : null}
          <br />
          Válido de {fmtDate(cert.validFrom)} até <strong>{fmtDate(cert.validTo)}</strong>
          {daysLeft !== null && daysLeft <= 30 ? <> — <strong>vence em {daysLeft} dia(s), renove logo</strong></> : null}
          {cert.installedAt ? <> · instalado em {fmtDate(cert.installedAt)}</> : null}
          {cert.chainWarning ? <><br />{cert.chainWarning}</> : null}
        </p>
      ) : (
        <p className="muted small">
          Nenhum certificado instalado ainda. Envie aqui o arquivo <strong>.pfx/.p12</strong> do
          certificado A1 da loja e a senha dele. Vai direto para o servidor, guardado criptografado —
          não fica neste aparelho e <strong>nunca deve ser mandado pelo chat</strong>.
        </p>
      )}
      {encryptionReady === false && (
        <p className="muted small">
          <strong>Instalação ainda travada no servidor:</strong> falta ligar a chave de criptografia
          do servidor. Nada é salvo até isso estar pronto; avise o suporte e tente depois.
        </p>
      )}
      <div className="grid-2">
        <div className="field">
          <label>{cert ? 'Arquivo do novo certificado (.pfx/.p12)' : 'Arquivo do certificado (.pfx/.p12)'}</label>
          <input
            ref={fileRef}
            type="file"
            accept=".pfx,.p12,application/x-pkcs12"
            onChange={(e) => {
              const file = e.target.files?.[0] || null;
              fileDataRef.current = file;
              setFileName(file ? file.name : '');
            }}
          />
          {fileName && <p className="muted small">{fileName}</p>}
        </div>
        <div className="field">
          <label>Senha do certificado</label>
          <input
            type="password"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Só vai para o servidor, criptografada"
          />
        </div>
      </div>
      <div className="field">
        <label>Esse certificado é de quem?</label>
        <select value={relationship} onChange={(e) => { setRelationship(e.target.value); setConfirmRelationship(false); }}>
          <option value="proprio">Da própria loja (e-CNPJ com o CNPJ da loja)</option>
          <option value="responsavel_legal">e-CPF do responsável legal da loja</option>
          <option value="procurador">De procurador com procuração eletrônica da NFS-e na Receita</option>
          <option value="mesma_raiz">De outra empresa da mesma raiz (matriz/filial)</option>
        </select>
      </div>
      {relationship !== 'proprio' && (
        <label className="muted small" style={{ display: 'block', marginBottom: 8 }}>
          <input type="checkbox" checked={confirmRelationship} onChange={(e) => setConfirmRelationship(e.target.checked)} />{' '}
          Confirmo que esse vínculo está vigente. Sei que, sem vínculo válido, a Sefin rejeita a nota (erro E0718).
        </label>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn" onClick={() => void install()} disabled={busy || loading}>
          {busy ? 'Enviando…' : cert ? 'Trocar certificado' : 'Instalar certificado'}
        </button>
        {cert && (
          <button className="btn" onClick={() => void remove()} disabled={busy}>
            Remover certificado
          </button>
        )}
      </div>
      <p className="muted small">
        O servidor confere o titular do certificado, a validade e a chave privada. O normal é o
        e-CNPJ da própria loja; e-CPF do responsável legal, procurador com procuração eletrônica
        vigente ou empresa da mesma raiz também podem assinar, escolhendo a opção acima. Senha
        errada ou certificado vencido são recusados sem guardar nada.
      </p>
    </div>
  );
}
