// Importação automática UniTV + confirmação de renovação no WhatsApp
// (30/12/2026). O mesmo programinha local do PC da loja (o do WhatsApp
// automático, mesma chave X-Chave) vigia a pasta Downloads: quando a
// exportação do painel UniTV cai lá, ele serve o pacote já sem senha
// e o PDV mescla nas assinaturas (mergeUnitvAutoImport em
// src/subscriptions.ts). Ao renovar pelo PDV — ou quando a importação
// detecta renovação só no painel — a confirmação sai pelo WhatsApp da
// loja via POST /unitv/renovacao-aviso, pelo enviador oficial, seg–sáb
// 8h–19h (fora disso o programinha segura). Nunca entra usuário/senha
// na mensagem: só nome, telefone e novo vencimento.
// Testável em Node com mock de fetch (tests/unitvSync.mjs) — nenhum
// teste manda mensagem real.
import {
  chamar, gatewayStatus, type WhatsappLocalConfig,
} from './whatsappLocal';
import { senderGate } from './whatsappSender';
import { isUnitvSendTime, validWhatsappPhone } from './unitvNotices';
import {
  normalizeUnitvUsername, type SubscriptionImportRecord,
  type UnitvRenovadoDoPainel,
} from './subscriptions';

// ── Pacote da exportação ────────────────────────────────────────────

export interface UnitvPacote {
  formato: 'kactus-pdv-unitv-v1';
  arquivo: string;
  geradoEm: string;
  records: SubscriptionImportRecord[];
  /** Linhas descartadas por falta de usuário ou vencimento legível. */
  ignorados: number;
}

export interface UnitvResumo {
  novos: number;
  atualizados: number;
  /** Registros válidos processados do arquivo. */
  total: number;
  /** Renovações só-painel detectadas nesta importação. */
  renovadosDoPainel: number;
}

export interface UnitvAvisoRenovacao {
  idempotencyKey: string;
  nome: string;
  telefone: string;
  vencimento: string;
  estado: string;
  motivo?: string;
  quando?: string;
}

export interface UnitvStatus {
  ativo: boolean;
  pasta: string;
  arquivo: string | null;
  hashArquivo: string | null;
  hashAplicado: string | null;
  pendente: boolean | null;
  ultimaImportacaoEm: string | null;
  ultimoResumo: UnitvResumo | null;
  erro: string | null;
  /** Últimos avisos de renovação registrados no programinha. */
  avisos: UnitvAvisoRenovacao[];
}

export interface UnitvPacoteResposta {
  hashArquivo: string | null;
  arquivo: string;
  pacote: UnitvPacote;
}

const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Primeiro campo de texto presente entre os nomes aceitos. */
function campo(obj: Record<string, unknown>, ...nomes: string[]): string {
  for (const nome of nomes) {
    const v = texto(obj[nome]);
    if (v) return v;
  }
  return '';
}

/** Data da exportação → "YYYY-MM-DD" (ISO com/sem hora ou DD/MM/AAAA). */
function dataDoPacote(v: string): string {
  const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const br = v.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  const [ano, mes, dia] = iso ? [iso[1], iso[2], iso[3]] : br ? [br[3], br[2], br[1]] : ['', '', ''];
  if (!ano || Number(mes) < 1 || Number(mes) > 12 || Number(dia) < 1 || Number(dia) > 31) return '';
  return `${ano}-${mes}-${dia}`;
}

/**
 * Valida e converte o pacote do programinha. Campo de senha, se vier
 * por engano, é ignorado sempre — nunca é lido para o cadastro.
 * Devolve null se não for o pacote UniTV.
 */
export function parseUnitvPacote(parsed: unknown): UnitvPacote | null {
  const p = parsed as Record<string, unknown> | null;
  if (!p || p.formato !== 'kactus-pdv-unitv-v1' || !Array.isArray(p.assinantes)) return null;
  const records: SubscriptionImportRecord[] = [];
  let ignorados = 0;
  for (const item of p.assinantes as unknown[]) {
    const a = (item || {}) as Record<string, unknown>;
    const username = campo(a, 'usuario', 'username', 'conta', 'login');
    const expiresAt = dataDoPacote(
      campo(a, 'vencimento', 'validade', 'expiresAt', 'dataValidade', 'dataDeValidadeDaConta'),
    );
    if (!username || !expiresAt) {
      ignorados += 1;
      continue;
    }
    const started = dataDoPacote(
      campo(a, 'inicio', 'criacao', 'dataCriacao', 'startedAt', 'createdAt'),
    );
    records.push({
      name: campo(a, 'nome', 'name', 'cliente', 'nomeComprador', 'nomeDoComprador'),
      phone: campo(a, 'telefone', 'phone', 'whatsapp', 'celular').replace(/\D/g, ''),
      username,
      startedAt: started && started <= expiresAt ? started : expiresAt,
      expiresAt,
    });
  }
  return {
    formato: 'kactus-pdv-unitv-v1',
    arquivo: texto(p.arquivo),
    geradoEm: texto(p.geradoEm),
    records,
    ignorados,
  };
}

/** Resposta de GET /unitv/pacote: aceita o pacote direto ou embrulhado
 * em { hashArquivo, arquivo, pacote } (mesmo desenho do SHOficina). */
export function parseUnitvPacoteResposta(parsed: unknown): UnitvPacoteResposta | null {
  const p = parsed as Record<string, unknown> | null;
  if (!p) return null;
  const direto = parseUnitvPacote(p);
  if (direto) {
    return {
      hashArquivo: texto(p.hashArquivo) || texto(p.hash) || null,
      arquivo: direto.arquivo,
      pacote: direto,
    };
  }
  const pacote = parseUnitvPacote(p.pacote);
  if (!pacote) return null;
  return {
    hashArquivo: texto(p.hashArquivo) || texto(p.hash) || null,
    arquivo: texto(p.arquivo) || pacote.arquivo,
    pacote,
  };
}

function normalizarResumo(v: unknown): UnitvResumo | null {
  const r = v as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
  return {
    novos: num(r.novos),
    atualizados: num(r.atualizados),
    total: num(r.total),
    renovadosDoPainel: num(r.renovadosDoPainel),
  };
}

function normalizarAvisos(v: unknown): UnitvAvisoRenovacao[] {
  if (!Array.isArray(v)) return [];
  const out: UnitvAvisoRenovacao[] = [];
  for (const item of v) {
    const a = (item || {}) as Record<string, unknown>;
    const idempotencyKey = campo(a, 'idempotencyKey', 'chave', 'id');
    if (!idempotencyKey) continue;
    out.push({
      idempotencyKey,
      nome: campo(a, 'nome', 'name'),
      telefone: campo(a, 'telefone', 'phone'),
      vencimento: dataDoPacote(campo(a, 'vencimento', 'expiresAt')),
      estado: campo(a, 'estado', 'status') || 'registrado',
      motivo: campo(a, 'motivo', 'erro', 'mensagem') || undefined,
      quando: campo(a, 'quando', 'enviadoEm', 'criadoEm', 'atualizadoEm') || undefined,
    });
  }
  return out;
}

/** GET /unitv/status com nomes de campo tolerantes (o contrato do
 * programinha pode variar um pouco; o front normaliza). */
export function normalizarUnitvStatus(parsed: unknown): UnitvStatus {
  const p = (parsed || {}) as Record<string, unknown>;
  const hashArquivo = texto(p.hashArquivo) || texto(p.hash) || null;
  const hashAplicado = texto(p.hashAplicado) || texto(p.hashImportado) || null;
  return {
    ativo: p.ativo !== false,
    pasta: texto(p.pasta),
    arquivo: texto(p.arquivo) || texto(p.ultimoArquivo) || null,
    hashArquivo,
    hashAplicado,
    pendente: typeof p.pendente === 'boolean' ? p.pendente : null,
    ultimaImportacaoEm:
      texto(p.ultimaImportacaoEm) || texto(p.ultimaSincronizacaoEm) ||
      texto(p.ultimoAckEm) || texto(p.importadoEm) || null,
    ultimoResumo: normalizarResumo(p.ultimoResumo ?? p.resumo),
    erro: texto(p.erro) || null,
    avisos: normalizarAvisos(p.avisos ?? p.ultimosAvisos ?? p.avisosRenovacao ?? p.renovacaoAvisos),
  };
}

/**
 * Há arquivo novo para importar? `pendente` do programinha manda;
 * sem ele, compara os hashes; sem hash nenhum, devolve null e quem
 * chama decide pela assinatura do pacote (arquivo + geradoEm), para
 * não reimportar o mesmo arquivo a cada minuto.
 */
export function unitvPendente(status: UnitvStatus): boolean | null {
  if (!status.ativo) return false;
  if (status.pendente !== null) return status.pendente;
  if (status.hashArquivo && status.hashAplicado) {
    return status.hashArquivo !== status.hashAplicado;
  }
  if (status.hashArquivo && !status.hashAplicado) return true;
  return null;
}

/** Assinatura estável do pacote para o caso sem hash/pendente. */
export function unitvAssinaturaPacote(resposta: UnitvPacoteResposta): string {
  if (resposta.hashArquivo) return resposta.hashArquivo;
  const p = resposta.pacote;
  return `${resposta.arquivo || p.arquivo}|${p.geradoEm}|${p.records.length}`;
}

export class UnitvGatewayError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function erroResposta(res: Response): UnitvGatewayError {
  if (res.status === 401) {
    return new UnitvGatewayError(401, 'Chave incorreta. Confira a chave no arquivo config.json do programa no PC.');
  }
  if (res.status === 404) {
    return new UnitvGatewayError(404, 'O programinha deste PC ainda não tem a importação automática do UniTV. Atualize o programa no PC da loja.');
  }
  return new UnitvGatewayError(res.status, 'O programa do PC respondeu com erro.');
}

export async function unitvStatus(cfg: WhatsappLocalConfig): Promise<UnitvStatus> {
  const res = await chamar(cfg, '/unitv/status');
  if (!res.ok) throw erroResposta(res);
  return normalizarUnitvStatus(await res.json());
}

/** Pacote da exportação mais nova. Null quando ainda não há arquivo
 * lido na pasta vigiada (404 com corpo vazio/sem pacote). */
export async function unitvPacote(cfg: WhatsappLocalConfig): Promise<UnitvPacoteResposta | null> {
  const res = await chamar(cfg, '/unitv/pacote', undefined, 30000);
  if (res.status === 404) {
    const corpo = await res.json().catch(() => null);
    return parseUnitvPacoteResposta(corpo);
  }
  if (!res.ok) throw erroResposta(res);
  return parseUnitvPacoteResposta(await res.json());
}

/** Confirma que o pacote foi aplicado, com o resumo da mescla. */
export async function unitvAck(
  cfg: WhatsappLocalConfig,
  ack: { hashArquivo: string | null; arquivo: string; resumo: UnitvResumo },
): Promise<void> {
  const res = await chamar(cfg, '/unitv/ack', {
    method: 'POST',
    body: JSON.stringify(ack),
  }, 30000);
  if (!res.ok) throw erroResposta(res);
}

// ── Confirmação de renovação no WhatsApp ────────────────────────────

export type EstadoConfirmacao = 'enviado' | 'segurado' | 'aceito' | 'falha';

export interface ResultadoConfirmacao {
  estado: EstadoConfirmacao;
  idempotencyKey: string;
  /** Motivo legível da falha (ou observação do programinha). */
  motivo?: string;
  /** true quando o programinha reconheceu a chave e não duplicou. */
  duplicado?: boolean;
}

/**
 * Chave estável por renovação: assinante (usuário normalizado) + novo
 * vencimento. Renovar no PDV e depois detectar a mesma renovação na
 * importação (ou clicar duas vezes) gera a MESMA chave, e o
 * programinha não manda a confirmação duas vezes.
 */
export function unitvRenovacaoIdempotencyKey(username: string, vencimento: string): string {
  const assinante = normalizeUnitvUsername(username).replace(/[^a-z0-9._-]+/g, '-');
  return `unitv-renovacao-${assinante}-${vencimento.slice(0, 10)}`;
}

function estadoDaResposta(corpo: Record<string, unknown>, agora: Date): ResultadoConfirmacao['estado'] {
  const bruto = campo(corpo, 'estado', 'status').toLowerCase();
  if (/erro|falha|recus/.test(bruto)) return 'falha';
  if (/enviad|duplic|ja_|já/.test(bruto)) return 'enviado';
  if (/segur|aguard|fila|pendent|agendad/.test(bruto)) return 'segurado';
  // Sem estado na resposta: dentro do horário comercial o programinha
  // aceitou para enviar; fora, fica segurado até seg–sáb 8h–19h.
  return isUnitvSendTime(agora) ? 'aceito' : 'segurado';
}

/**
 * Pede a confirmação de renovação ao programinha. Nunca lança: falha
 * (programinha fechado, chave errada, PC que não é o enviador oficial,
 * sem telefone) volta como estado 'falha' com motivo, para ficar
 * registrada e visível sem bloquear a renovação no PDV.
 * Corpo enviado: só { idempotencyKey, telefone, nome, vencimento } —
 * sem usuário e sem senha.
 */
export async function enviarConfirmacaoRenovacao(
  cfg: WhatsappLocalConfig,
  aviso: { username: string; nome: string; telefone: string; vencimento: string },
  opts: { oficialId?: string; agora?: Date } = {},
): Promise<ResultadoConfirmacao> {
  const idempotencyKey = unitvRenovacaoIdempotencyKey(aviso.username, aviso.vencimento);
  const falha = (motivo: string): ResultadoConfirmacao => ({ estado: 'falha', idempotencyKey, motivo });

  if (!validWhatsappPhone(aviso.telefone)) {
    return falha('Assinante sem telefone válido cadastrado: confirmação não enviada.');
  }
  if (!cfg.ativo || !cfg.chave) {
    return falha('Programinha do PC não configurado neste aparelho: confirmação não enviada.');
  }

  // Enviador oficial: PC que não é o designado não manda nada.
  try {
    const st = await gatewayStatus(cfg);
    const gate = senderGate(opts.oficialId, st.pcId);
    if (!gate.pode) {
      return falha(
        gate.motivo === 'outro-pc'
          ? 'Este PC não é o enviador oficial do WhatsApp: confirmação não enviada daqui.'
          : 'Programinha sem identidade neste PC: confirmação não enviada. Atualize o programa no PC da loja.',
      );
    }
  } catch {
    return falha('Não achei o programinha neste PC (fechado ou chave errada): confirmação não enviada.');
  }

  let res: Response;
  try {
    res = await chamar(cfg, '/unitv/renovacao-aviso', {
      method: 'POST',
      body: JSON.stringify({
        idempotencyKey,
        telefone: aviso.telefone.replace(/\D/g, ''),
        nome: aviso.nome,
        vencimento: aviso.vencimento.slice(0, 10),
      }),
    });
  } catch {
    return falha('Não achei o programinha neste PC (fechado ou chave errada): confirmação não enviada.');
  }

  const corpo = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const motivo = campo(corpo, 'motivo', 'erro', 'mensagem');
    if (res.status === 403) {
      return falha(motivo || 'Este PC não é o enviador oficial do WhatsApp: confirmação não enviada daqui.');
    }
    if (res.status === 404) {
      return falha('O programinha deste PC ainda não tem o aviso de renovação. Atualize o programa no PC da loja.');
    }
    if (res.status === 401) {
      return falha('Chave incorreta. Confira a chave no arquivo config.json do programa no PC.');
    }
    return falha(motivo || 'O programa do PC recusou a confirmação de renovação.');
  }

  const estado = estadoDaResposta(corpo, opts.agora || new Date());
  const bruto = campo(corpo, 'estado', 'status').toLowerCase();
  return {
    estado,
    idempotencyKey,
    motivo: campo(corpo, 'motivo', 'erro', 'mensagem') || undefined,
    duplicado: /duplic|ja_|já/.test(bruto) || corpo.duplicado === true || undefined,
  };
}

/** Confirmações das renovações só-painel detectadas na importação,
 * uma por assinante/vencimento (a chave garante não duplicar com a
 * confirmação da renovação manual, se ela já tiver ido). */
export async function confirmarRenovacoesDoPainel(
  cfg: WhatsappLocalConfig,
  renovados: UnitvRenovadoDoPainel[],
  opts: { oficialId?: string; agora?: Date } = {},
): Promise<(ResultadoConfirmacao & { renovado: UnitvRenovadoDoPainel })[]> {
  const out: (ResultadoConfirmacao & { renovado: UnitvRenovadoDoPainel })[] = [];
  for (const renovado of renovados) {
    const resultado = await enviarConfirmacaoRenovacao(
      cfg,
      {
        username: renovado.username,
        nome: renovado.name,
        telefone: renovado.phone,
        vencimento: renovado.vencimento,
      },
      opts,
    );
    out.push({ ...resultado, renovado });
  }
  return out;
}

// ── Registro local dos avisos (visível mesmo com programinha fechado) ──

export interface RegistroAvisoRenovacao {
  idempotencyKey: string;
  /** Usuário UniTV (só neste aparelho, para reenviar com a mesma chave). */
  username: string;
  nome: string;
  telefone: string;
  vencimento: string;
  estado: EstadoConfirmacao;
  motivo?: string;
  origem: 'pdv' | 'painel';
  quando: string;
}

const AVISOS_STORAGE_KEY = 'kactus-unitv-renovacao-avisos';
const AVISOS_MAX = 30;

export function loadRegistrosAvisoRenovacao(): RegistroAvisoRenovacao[] {
  try {
    const raw = localStorage.getItem(AVISOS_STORAGE_KEY);
    const lista = raw ? (JSON.parse(raw) as RegistroAvisoRenovacao[]) : [];
    return Array.isArray(lista) ? lista.filter((r) => r && r.idempotencyKey) : [];
  } catch {
    return [];
  }
}

/** Guarda/atualiza o registro do aviso neste aparelho (mesma chave =
 * mesmo aviso, sem duplicar a linha). Devolve a lista atualizada. */
export function registrarAvisoRenovacao(
  registro: RegistroAvisoRenovacao,
): RegistroAvisoRenovacao[] {
  const lista = loadRegistrosAvisoRenovacao().filter(
    (r) => r.idempotencyKey !== registro.idempotencyKey,
  );
  lista.unshift(registro);
  const cortada = lista.slice(0, AVISOS_MAX);
  try {
    localStorage.setItem(AVISOS_STORAGE_KEY, JSON.stringify(cortada));
  } catch { /* aparelho sem espaço: o registro do programinha continua valendo */ }
  return cortada;
}

/** Texto curto do estado para a tela. */
export function rotuloEstadoConfirmacao(estado: string): string {
  const e = (estado || '').toLowerCase();
  if (e === 'enviado' || /enviad|duplic/.test(e)) return 'confirmação enviada no WhatsApp';
  if (e === 'segurado' || /segur|aguard|fila|pendent|agendad/.test(e)) {
    return 'confirmação segurada para o horário comercial (seg–sáb, 8h–19h)';
  }
  if (e === 'aceito') return 'confirmação aceita pelo programinha do PC';
  if (e === 'falha' || /erro|falha|recus/.test(e)) return 'confirmação NÃO enviada';
  return `confirmação: ${estado}`;
}
