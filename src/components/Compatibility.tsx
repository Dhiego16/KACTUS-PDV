import { useMemo, useRef, useState } from 'react';
import type { Compatibility as CompatEntry, DB, User } from '../types';
import { brl, canSeeProduct, uid } from '../store';
import { confirmPopup } from '../popupQueue';
import { getIdToken } from '../cloud';
import { SkeletonPainel } from './Skeleton';
import {
  BASE_COMPATIBILITIES,
  COMPAT_KIND_LABEL,
  CONFIDENCE_LABEL,
  findCompatibilities,
  modelKnown,
  normalizeModel,
  stockMatch,
  suggestModels,
  type CompatKind,
} from '../compatibility';

interface Candidate {
  model: string;
  source: string;
  url: string;
  excerpt: string;
}

interface AiCandidate {
  model: string;
  kind: CompatKind;
  confidence: 'alta' | 'media' | 'baixa';
  note: string;
}

const AI_CONFIDENCE_LABEL: Record<AiCandidate['confidence'], string> = {
  alta: 'IA: provável serve igual',
  media: 'IA: provável com ressalva',
  baixa: 'IA: incerto, conferir',
};

/** Pesquisa com Gemini pelo servidor do PDV (chave só no servidor).
 * Devolve null quando a IA não está disponível (sem chave, cota, erro
 * ou demora) — aí a tela cai para a pesquisa pública atual. */
async function researchWithAi(
  model: string,
): Promise<{ candidates: AiCandidate[]; reason?: string } | null> {
  const idToken = await getIdToken().catch(() => null);
  if (!idToken) return { candidates: [], reason: 'sessao' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch('/api/compatibility-ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
      body: JSON.stringify({ model, kind: 'ambos' }),
      signal: controller.signal,
    });
    if (!res.ok) return { candidates: [], reason: res.status === 401 ? 'sessao' : 'erro' };
    const data = (await res.json().catch(() => null)) as {
      available?: boolean;
      candidates?: AiCandidate[];
      reason?: string;
    } | null;
    if (!data?.available || !Array.isArray(data.candidates)) {
      return { candidates: [], reason: data?.reason || 'erro' };
    }
    return {
      candidates: data.candidates.filter(
        (c) => c && typeof c.model === 'string' && (c.kind === 'capa' || c.kind === 'pelicula'),
      ),
    };
  } catch {
    return { candidates: [], reason: 'erro' };
  } finally {
    clearTimeout(timer);
  }
}

/** Pesquisa automática gratuita em fonte pública (DuckDuckGo/Wikipedia,
 * sem chave): procura versões renomeadas do mesmo aparelho ("rebranded
 * versions" / "also known as"). O resultado é CANDIDATO para confirmar
 * na loja, nunca compatibilidade afirmada. IA de verdade exigiria chave
 * paga — ver relatório da entrega. */
async function researchCandidates(model: string): Promise<Candidate[]> {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(model + ' smartphone')}&format=json&no_html=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error('fonte indisponível');
  const data = (await res.json()) as {
    Abstract?: string;
    AbstractSource?: string;
    AbstractURL?: string;
    Heading?: string;
  };
  const abstract = data.Abstract || '';
  if (!abstract) return [];
  const out: Candidate[] = [];
  const patterns = [
    /rebranded versions? (?:of the device|were|was)[:\s]+([^.]+)\./i,
    /also (?:sold|marketed|released) as ([^.]+)\./i,
    /also known as ([^.]+)\./i,
  ];
  for (const re of patterns) {
    const m = abstract.match(re);
    if (!m) continue;
    const names = m[1]
      .split(/,| and /)
      .map((s) => s.replace(/^the\s+/i, '').trim())
      .filter((s) => s.length >= 3 && normalizeModel(s) !== normalizeModel(model));
    for (const name of names) {
      if (!out.some((c) => normalizeModel(c.model) === normalizeModel(name))) {
        out.push({
          model: name,
          source: data.AbstractSource || 'Wikipedia',
          url: data.AbstractURL || '',
          excerpt: abstract.slice(0, 280),
        });
      }
    }
  }
  return out;
}

export default function Compatibility({
  db,
  update,
  user,
}: {
  db: DB;
  update: (fn: (d: DB) => void) => void;
  user: User;
}) {
  const entries = useMemo(
    () => [...db.compatibilities, ...BASE_COMPATIBILITIES],
    [db.compatibilities],
  );
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [formKind, setFormKind] = useState<CompatKind>('capa');
  const [formModels, setFormModels] = useState('');
  const [formConfidence, setFormConfidence] = useState<'alta' | 'media'>('alta');
  const [formNote, setFormNote] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [aiCandidates, setAiCandidates] = useState<AiCandidate[] | null>(null);
  const [researching, setResearching] = useState(false);
  const [researchError, setResearchError] = useState('');
  const [aiNotice, setAiNotice] = useState('');
  const researchSeq = useRef(0);

  const suggestions = suggestModels(entries, query).filter(
    (m) => normalizeModel(m) !== normalizeModel(selected),
  );
  // Digitar o modelo exato já mostra o resultado, sem precisar clicar
  // na sugestão.
  const effectiveSelected =
    selected || (query.trim() && modelKnown(entries, query) ? query.trim() : '');
  const known = effectiveSelected ? modelKnown(entries, effectiveSelected) : false;

  function pick(model: string) {
    setSelected(model);
    setQuery(model);
    setCandidates(null);
    setAiCandidates(null);
    setResearchError('');
    setAiNotice('');
  }

  async function research() {
    const model = (selected || query).trim();
    if (!model || researching) return;
    const seq = ++researchSeq.current;
    setResearching(true);
    setResearchError('');
    setAiNotice('');
    setCandidates(null);
    setAiCandidates(null);
    try {
      // Primeiro a IA (Gemini pelo servidor); sem chave/cota/erro,
      // cai automaticamente para a pesquisa pública atual.
      const ai = await researchWithAi(model);
      if (researchSeq.current !== seq) return;
      if (ai && ai.candidates.length > 0) {
        setAiCandidates(ai.candidates);
        setCandidates([]);
        return;
      }
      // IA fora/vazia: avisa honesto na tela (antes caía em silêncio
      // na fonte pública e parecia que a IA "não achou nada").
      setAiNotice(
        ai?.reason === 'cota' || ai?.reason === 'limite'
          ? 'A IA atingiu o limite gratuito de pesquisas por agora. A base conhecida acima continua valendo; tente de novo mais tarde e confirme na loja.'
          : ai?.reason === 'sessao'
            ? 'A IA não reconheceu seu login. Saia e entre de novo no PDV e rode a pesquisa outra vez.'
            : 'A IA não respondeu agora. A base conhecida acima continua valendo; abaixo vai a fonte pública, para confirmar na loja.',
      );
      const found = await researchCandidates(model);
      if (researchSeq.current === seq) setCandidates(found);
    } catch {
      if (researchSeq.current === seq) {
        setResearchError('A pesquisa automática não respondeu agora. Use os botões de busca abaixo ou cadastre o que confirmar na loja.');
      }
    } finally {
      if (researchSeq.current === seq) setResearching(false);
    }
  }

  function openForm(kind: CompatKind, models: string, note = '', confidence: 'alta' | 'media' = 'alta') {
    setFormKind(kind);
    setFormModels(models);
    setFormConfidence(confidence);
    setFormNote(note);
    setEditingId(null);
    setShowForm(true);
  }

  function editEntry(entry: CompatEntry) {
    setFormKind(entry.kind);
    setFormModels(entry.models.join(', '));
    setFormConfidence(entry.confidence);
    setFormNote(entry.note);
    setEditingId(entry.id);
    setShowForm(true);
  }

  function saveForm(e: React.FormEvent) {
    e.preventDefault();
    const seen = new Set<string>();
    const models = formModels
      .split(',')
      .map((s) => s.trim())
      .filter((s) => {
        const k = normalizeModel(s);
        if (!s || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    if (models.length < 2) return;
    if (formConfidence === 'media' && !formNote.trim()) return;
    update((d) => {
      if (editingId) {
        const x = d.compatibilities.find((c) => c.id === editingId);
        if (x) {
          x.kind = formKind;
          x.models = models;
          x.confidence = formConfidence;
          x.note = formNote.trim();
        }
      } else {
        d.compatibilities.push({
          id: uid(),
          kind: formKind,
          models,
          confidence: formConfidence,
          note: formNote.trim(),
          source: 'loja',
          createdAt: new Date().toISOString(),
        });
      }
    });
    setShowForm(false);
    setEditingId(null);
    if (models[0]) pick(models[0]);
  }

  const searchModel = (effectiveSelected || query).trim();

  return (
    <div>
      <h1>Compatibilidade</h1>
      <p className="subtitle">
        Não tem a capinha ou película do modelo certo? Busque o modelo do cliente e veja quais outros servem.
        Capinha e película são listas separadas, porque a compatibilidade é diferente.
      </p>

      <div className="panel">
        <div className="toolbar">
          <input
            type="search"
            placeholder="Modelo do cliente… ex.: Galaxy A15, Moto G84, iPhone 13"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelected(''); setCandidates(null); setAiCandidates(null); setResearchError(''); setAiNotice(''); researchSeq.current += 1; setResearching(false); }}
            style={{ flex: 1, minWidth: 240 }}
            autoFocus
          />
          <button className="btn" onClick={research} disabled={!searchModel || researching}>
            {researching ? 'Pesquisando…' : 'Pesquisa automática'}
          </button>
          <button className="btn secondary" onClick={() => openForm('capa', searchModel ? `${searchModel}, ` : '')}>
            + Cadastrar compatibilidade
          </button>
        </div>
        {suggestions.length > 0 && (
          <div className="toolbar" style={{ marginTop: 10 }}>
            {suggestions.map((m) => (
              <button key={m} className="btn ghost" onClick={() => pick(m)}>{m}</button>
            ))}
          </div>
        )}
        {searchModel && !selected && suggestions.length === 0 && (
          <p className="muted" style={{ marginTop: 10 }}>
            “{searchModel}” não está na base ainda. Rode a pesquisa automática ou cadastre o que você confirmar na loja.
          </p>
        )}
      </div>

      {researching && <SkeletonPainel linhas={4} />}

      {effectiveSelected && !known && (
        <div className="notice" style={{ marginBottom: 12 }}>
          <strong>{effectiveSelected}</strong> não está na base de compatibilidade. Rode a pesquisa automática ou cadastre o que confirmar na loja.
        </div>
      )}

      {effectiveSelected && known && (
        <div className="grid-2">
          {(['capa', 'pelicula'] as CompatKind[]).map((kind) => {
            const results = findCompatibilities(entries, kind, effectiveSelected);
            return (
              <div className="panel" key={kind}>
                <h2>{COMPAT_KIND_LABEL[kind]} de {effectiveSelected}</h2>
                {results.length === 0 && (
                  <p className="muted">
                    Nenhuma equivalência de {COMPAT_KIND_LABEL[kind].toLowerCase()} conhecida para este modelo.
                    Não force outra sem testar no aparelho.
                  </p>
                )}
                {results.map(({ entry, equivalents }) => (
                  <div key={entry.id} style={{ marginBottom: 14 }}>
                    <p style={{ margin: '0 0 6px' }}>
                      <span className={entry.confidence === 'alta' ? 'pill green' : 'pill amber'}>
                        {CONFIDENCE_LABEL[entry.confidence]}
                      </span>{' '}
                      <span className="muted small">
                        {entry.source === 'loja' ? 'Confirmado na loja' : 'Base do sistema'}
                      </span>
                    </p>
                    <ul style={{ margin: '0 0 6px', paddingLeft: 18 }}>
                      {equivalents.map((m) => {
                        const prod = stockMatch(db.products.filter((p) => canSeeProduct(p, user.role)), kind, m);
                        return (
                          <li key={m}>
                            <strong>{m}</strong>
                            {prod && (
                              <span className="pill green" style={{ marginLeft: 8 }}>
                                Tem no estoque: {prod.name} ({prod.stock} un., {brl(prod.price)})
                              </span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    {entry.note && <p className="muted small" style={{ margin: 0 }}>{entry.note}</p>}
                    {entry.source === 'loja' && (
                      <p style={{ margin: '6px 0 0' }}>
                        <button className="link-btn" onClick={() => editEntry(entry)}>Editar</button>{' '}
                        <button
                          className="link-btn"
                          onClick={async () => {
                            if (await confirmPopup(`Remover esta compatibilidade de ${COMPAT_KIND_LABEL[kind].toLowerCase()} (${entry.models.join(', ')})?`, 'Remover compatibilidade')) {
                              update((d) => { d.compatibilities = d.compatibilities.filter((c) => c.id !== entry.id); });
                            }
                          }}
                        >
                          Remover
                        </button>
                      </p>
                    )}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      {(candidates !== null || aiCandidates !== null || researchError || aiNotice) && (
        <div className="panel">
          <h2>Pesquisa automática — {searchModel}</h2>
          {aiCandidates !== null && aiCandidates.length > 0 ? (
            <>
              <p className="muted">
                <strong>Sugestões de IA (Gemini), para confirmar na loja</strong> antes de vender.
                Nada aqui é compatibilidade garantida: teste no aparelho e, se servir, salve na base.
              </p>
              {(['capa', 'pelicula'] as CompatKind[]).map((kind) => {
                const list = aiCandidates.filter((c) => c.kind === kind);
                if (!list.length) return null;
                return (
                  <div key={kind} style={{ marginBottom: 12 }}>
                    <h3 style={{ margin: '8px 0' }}>{COMPAT_KIND_LABEL[kind]}</h3>
                    {list.map((c) => (
                      <div key={`${kind}-${c.model}`} style={{ marginBottom: 10 }}>
                        <strong>{c.model}</strong>{' '}
                        <span className={c.confidence === 'alta' ? 'pill green' : 'pill amber'}>
                          {AI_CONFIDENCE_LABEL[c.confidence]}
                        </span>{' '}
                        <span className="pill amber">Confirmar na loja</span>
                        {c.note && <p className="muted small" style={{ margin: '4px 0' }}>{c.note}</p>}
                        <button
                          className="btn ghost"
                          onClick={() => openForm(kind, `${searchModel}, ${c.model}`, c.note, c.confidence === 'alta' ? 'alta' : 'media')}
                        >
                          Testei e serve — cadastrar {COMPAT_KIND_LABEL[kind].toLowerCase()}
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })}
            </>
          ) : (
            <p className="muted">
              Candidatos de fonte pública, <strong>para confirmar na loja</strong> antes de vender.
              Nada aqui é compatibilidade garantida: teste no aparelho e, se servir, salve na base.
            </p>
          )}
          {aiNotice && <p className="notice">{aiNotice}</p>}
          {researchError && <p className="error">{researchError}</p>}
          {candidates !== null && candidates.length === 0 && !researchError && !(aiCandidates && aiCandidates.length > 0) && (
            <p className="muted">A fonte pública não trouxe versão equivalente deste modelo. Use as buscas prontas abaixo.</p>
          )}
          {candidates?.map((c) => (
            <div key={c.model} style={{ marginBottom: 12 }}>
              <strong>{c.model}</strong>{' '}
              <span className="pill amber">Confirmar na loja</span>{' '}
              <span className="muted small">
                Fonte: {c.source}
                {c.url && <> — <a href={c.url} target="_blank" rel="noreferrer">abrir fonte</a></>}
              </span>
              <p className="muted small" style={{ margin: '4px 0' }}>{c.excerpt}…</p>
              <button className="btn ghost" onClick={() => openForm('capa', `${searchModel}, ${c.model}`)}>
                Testei e serve — cadastrar capinha
              </button>{' '}
              <button className="btn ghost" onClick={() => openForm('pelicula', `${searchModel}, ${c.model}`)}>
                Testei e serve — cadastrar película
              </button>
            </div>
          ))}
          {searchModel && (
            <p style={{ marginTop: 10 }}>
              Buscas prontas:{' '}
              <a href={`https://www.google.com/search?q=${encodeURIComponent(`capa compatível ${searchModel} quais modelos servem`)}`} target="_blank" rel="noreferrer">capinha compatível</a>
              {' • '}
              <a href={`https://www.google.com/search?q=${encodeURIComponent(`película compatível ${searchModel} quais modelos servem`)}`} target="_blank" rel="noreferrer">película compatível</a>
            </p>
          )}
        </div>
      )}

      {showForm && (
        <div className="panel">
          <h2>{editingId ? 'Editar compatibilidade' : 'Cadastrar compatibilidade confirmada na loja'}</h2>
          <form onSubmit={saveForm}>
            <div className="grid-2">
              <div className="field">
                <label>Tipo</label>
                <select value={formKind} onChange={(e) => setFormKind(e.target.value as CompatKind)}>
                  <option value="capa">Capinha</option>
                  <option value="pelicula">Película</option>
                </select>
              </div>
              <div className="field">
                <label>Confiança</label>
                <select value={formConfidence} onChange={(e) => setFormConfidence(e.target.value as 'alta' | 'media')}>
                  <option value="alta">Serve igual</option>
                  <option value="media">Serve com ressalva</option>
                </select>
              </div>
            </div>
            <div className="field">
              <label>Modelos que compartilham (separados por vírgula)</label>
              <input
                type="text"
                value={formModels}
                onChange={(e) => setFormModels(e.target.value)}
                placeholder="Ex.: Galaxy A15, Galaxy M15"
              />
            </div>
            <div className="field">
              <label>Observação prática (opcional)</label>
              <input
                type="text"
                value={formNote}
                onChange={(e) => setFormNote(e.target.value)}
                placeholder="Ex.: furo da câmera um pouco maior; botão de volume deslocado"
              />
            </div>
            <div className="actions">
              <button type="button" className="btn ghost" onClick={() => { setShowForm(false); setEditingId(null); }}>Cancelar</button>
              <button type="submit" className="btn" disabled={formModels.split(',').filter((s) => s.trim()).length < 2 || (formConfidence === 'media' && !formNote.trim())}>
                {editingId ? 'Salvar alterações' : 'Salvar compatibilidade'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
