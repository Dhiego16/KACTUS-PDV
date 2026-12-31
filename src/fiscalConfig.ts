// Configuração fiscal da NFS-e (sem segredo). Módulo puro, sem
// imports, para store.ts normalizar sem ciclo. Ver src/nfse.ts.

export type NfseEnvironment = 'homologacao' | 'producao';
export type NfseRegime = '' | 'mei' | 'simples' | 'normal';
export type NfseStatus = 'rascunho' | 'enviando' | 'autorizada' | 'rejeitada' | 'cancelada' | 'descartado';

export interface FiscalConfig {
  /** Liga o botão na OS. Desligado = módulo invisível para a equipe. */
  enabled: boolean;
  environment: NfseEnvironment;
  /** Trava extra: produção só depois do Dono liberar aqui E no servidor
   * (NFSE_ALLOW_PRODUCTION=1). Homologação é o padrão. */
  productionUnlocked: boolean;
  municipalRegistration: string;
  regime: NfseRegime;
  /** CRT informativo (1 Simples, 3 normal, 4 MEI) — a DPS usa opSimpNac. */
  crt: string;
  /** regApTribSN: 1 tudo pelo Simples, 2 ISS fora, 3 tudo fora. */
  simplesApuracao: number;
  /** Apuração do Simples pelo regime de caixa (nota real da loja).
   * Informativo para conferência: não é campo da DPS. */
  simplesCashBasis: boolean;
  /** regEspTrib: 0 nenhum (padrão), demais só se a loja tiver regime especial. */
  specialRegime: number;
  /** cTribNac, 6 dígitos. Nota real da loja (30/11/2026): 140201
   * (assistência técnica), conferido na nota real e no Emissor
   * Nacional pelo Dono (accountantConfirmed, nome antigo do campo). */
  nationalCode: string;
  /** cTribMun: na DPS nacional são 3 dígitos, opcional. O DANFSe
   * municipal mostrava 140201 também como municipal, mas esse valor
   * de 6 dígitos NÃO vai em cTribMun. Vazio = não envia; preencher
   * só se Senador Canedo parametrizar desdobro municipal de 3 dígitos. */
  municipalCode: string;
  /** Percentual efetivo aplicado na nota real: 2,09% na competência
   * de 11/2026. Não é ISS municipal fixo: no Simples varia com
   * faixa/receita; revisar se a faixa/receita mudar.
   * No Simples sem retenção ela NÃO vai na DPS (regra E0625). */
  issRate: number;
  /** Enviar pAliq na DPS. Padrão desligado: município parametrizado
   * fornece a alíquota; só ligar se a Sefin exigir (E0619). */
  sendIssRate: boolean;
  /** pTotTribSN (% aproximado total de tributos do Simples): 2,09%
   * na nota real da loja ("Totais Aproximados dos Tributos...
   * Simples Nacional: 2,09%") e na tela do Emissor Nacional.
   * Pré-preenchido e editável; pode variar por faixa/receita,
   * revisar se mudar. Obrigatório na DPS para ME/EPP e normal. */
  totalTaxPercent: number;
  /** Série própria do PDV (aplicativo próprio/API: 1–49999). A nota
   * real saiu na série 70000, faixa do emissor web/municipal: copiar
   * 70000 para API rejeita (E0010). Por isso o PDV usa série própria. */
  series: number;
  /** Próximo número da DPS nesta série do PDV. Conferir antes de
   * ligar: se outro sistema próprio já usou esta série, começar
   * depois do último número usado. A numeração do emissor web
   * (série 70000) não se mistura com esta. */
  firstDpsNumber: number;
  /** cNBS opcional (obrigatório se informar IBS/CBS). */
  nbs: string;
  /** IBS/CBS (reforma 2027): sugestão do Anexo VIII para 140201 +
   * NBS 120017000 — cIndOp 050101 (serviço sobre bem móvel no
   * estabelecimento), cClassTrib 000001/CST 000 (tributação
   * integral). Editável; conferir nas notas técnicas oficiais.
   * Modo: auto = grupo entra sozinho na competência de 01/03/2027
   * (Simples sem regime regular, Ato Conjunto RFB/CGIBS 27/2026);
   * manual = entra já (teste em homologação); off = nunca. */
  ibsCbsMode: 'auto' | 'manual' | 'off';
  ibsCbsIndOp: string;
  ibsCbsCst: string;
  ibsCbsClassTrib: string;
  /** Dono conferiu código, regime e alíquotas na nota real/emissor.
   * Nome antigo do campo mantido por compatibilidade. Sem isso o
   * botão explica e não emite — código fiscal não se chuta. */
  accountantConfirmed: boolean;
}

export function defaultFiscalConfig(): FiscalConfig {
  return {
    enabled: false,
    environment: 'homologacao',
    productionUnlocked: false,
    municipalRegistration: '',
    regime: 'simples',
    crt: '1',
    simplesApuracao: 1,
    simplesCashBasis: true,
    specialRegime: 0,
    nationalCode: '140201',
    municipalCode: '',
    issRate: 2.09,
    sendIssRate: false,
    totalTaxPercent: 2.09,
    series: 900,
    firstDpsNumber: 1,
    nbs: '120017000',
    ibsCbsMode: 'auto',
    ibsCbsIndOp: '050101',
    ibsCbsCst: '000',
    ibsCbsClassTrib: '000001',
    accountantConfirmed: false,
  };
}

export function normalizeFiscalConfig(raw: unknown): FiscalConfig {
  const base = defaultFiscalConfig();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<FiscalConfig>;
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const confirmed = r.accountantConfirmed === true;
  const nationalCode = String(r.nationalCode || '').replace(/\D/g, '');
  const issRate = num(r.issRate, 2.09);
  return {
    enabled: r.enabled === true,
    environment: r.environment === 'producao' ? 'producao' : 'homologacao',
    productionUnlocked: r.productionUnlocked === true,
    municipalRegistration: String(r.municipalRegistration || '').trim(),
    regime: r.regime === 'mei' || r.regime === 'simples' || r.regime === 'normal' ? r.regime : 'simples',
    crt: String(r.crt || '1').trim(),
    simplesApuracao: [1, 2, 3].includes(num(r.simplesApuracao, 1)) ? num(r.simplesApuracao, 1) : 1,
    simplesCashBasis: r.simplesCashBasis !== false,
    specialRegime: Math.max(0, Math.min(9, Math.trunc(num(r.specialRegime, 0)))),
    nationalCode: !confirmed && nationalCode === '140101' ? '140201' : nationalCode || '140201',
    municipalCode: String(r.municipalCode || '').trim(),
    issRate: Math.max(0, Math.min(100, !confirmed && issRate === 3 ? 2.09 : issRate)),
    sendIssRate: r.sendIssRate === true,
    // 0/branco em config antiga = ainda não preenchido: usa os
    // 2,09% da nota real/emissor. Valor positivo editado manda.
    totalTaxPercent: Math.max(0, Math.min(100, num(r.totalTaxPercent, 0) || 2.09)),
    series: Math.max(1, Math.min(49999, Math.trunc(num(r.series, 900)) || 900)),
    firstDpsNumber: Math.max(1, Math.trunc(num(r.firstDpsNumber, 1)) || 1),
    nbs: String(r.nbs || '').replace(/\D/g, '') || '120017000',
    ibsCbsMode: r.ibsCbsMode === 'manual' || r.ibsCbsMode === 'off' ? r.ibsCbsMode : 'auto',
    ibsCbsIndOp: String(r.ibsCbsIndOp || '').replace(/\D/g, '') || '050101',
    ibsCbsCst: String(r.ibsCbsCst ?? '').replace(/\D/g, '') || '000',
    ibsCbsClassTrib: String(r.ibsCbsClassTrib || '').replace(/\D/g, '') || '000001',
    accountantConfirmed: confirmed,
  };
}

/** opSimpNac da DPS a partir do regime configurado. */
export function opSimpNac(regime: NfseRegime): number {
  if (regime === 'mei') return 2;
  if (regime === 'simples') return 3;
  return 1;
}


/** Data oficial do destaque IBS/CBS para Simples sem regime regular. */
export const IBSCBS_START = '2027-03-01';

/** Grupo IBSCBS entra nesta competência? */
export function ibsCbsActive(cfg: FiscalConfig, competence: string): boolean {
  if (cfg.ibsCbsMode === 'off') return false;
  if (cfg.ibsCbsMode === 'manual') return true;
  return competence >= IBSCBS_START;
}
