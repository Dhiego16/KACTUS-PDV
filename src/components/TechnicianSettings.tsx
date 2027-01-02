import { useState } from 'react';
import type { User } from '../types';
import { getIdToken } from '../cloud';
import { newPinError, onlyPinDigits } from '../pinPolicy';
import { alertPopup } from '../popupQueue';
import { roleLabel } from '../store';

/**
 * Configurações básicas do Técnico (31/12/2026) e da Atendente
 * (02/01/2027): só trocar a própria senha. Sem avisos, mensagens
 * automáticas, dados da loja ou equipe — isso é só do Dono. O
 * servidor só aceita troca da própria senha com a atual
 * (api/change-pin) e barra gravar configuração/dados da loja e
 * editar/descartar aviso com esses logins; aqui é a tela mínima.
 */
export default function TechnicianSettings({ user }: { user: User }) {
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newPin2, setNewPin2] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const err = newPinError(newPin);
    if (err) { setError(err); return; }
    if (newPin !== newPin2) {
      setError('As duas senhas novas não conferem. Digite de novo.');
      return;
    }
    if (newPin === currentPin) {
      setError('A senha nova precisa ser diferente da atual.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const token = await getIdToken();
      if (!token) {
        setError('Sessão expirada. Saia e entre novamente.');
        return;
      }
      const res = await fetch('/api/change-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId: user.id,
          currentPin,
          newPin,
          backend: 'supabase',
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(data.error || 'Não foi possível trocar a senha. Tente de novo.');
        return;
      }
      // Trocar a senha derruba as sessões no servidor: volta ao acesso
      // para entrar com a senha nova (mesmo caminho da troca obrigatória).
      await alertPopup('Senha trocada. Entre de novo com a senha nova.');
      try { localStorage.removeItem('kactus-pdv-session-v1'); } catch { /* ok */ }
      window.location.reload();
    } catch {
      setError('Não foi possível falar com o servidor. Verifique a internet e tente novamente.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <h1>Configurações</h1>
      <p className="subtitle">{user.name} • {roleLabel(user.role)}</p>
      <div className="panel" style={{ maxWidth: 520 }}>
        <h2>Trocar minha senha</h2>
        <form onSubmit={submit}>
          <div className="field">
            <label>Senha atual</label>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="current-password"
              value={currentPin}
              onChange={(e) => setCurrentPin(onlyPinDigits(e.target.value))}
              required
            />
          </div>
          <div className="field">
            <label>Senha nova (mínimo 6 dígitos)</label>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              value={newPin}
              onChange={(e) => setNewPin(onlyPinDigits(e.target.value))}
              required
            />
          </div>
          <div className="field">
            <label>Repita a senha nova</label>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="new-password"
              value={newPin2}
              onChange={(e) => setNewPin2(onlyPinDigits(e.target.value))}
              required
            />
          </div>
          {error && <p className="error" style={{ margin: '6px 0' }}>{error}</p>}
          <button className="btn" type="submit" disabled={saving}>
            {saving ? 'Trocando…' : 'Trocar senha'}
          </button>
          <p className="muted small">
            Ao trocar, você sai do sistema e entra de novo com a senha nova.
          </p>
        </form>
      </div>
    </div>
  );
}
