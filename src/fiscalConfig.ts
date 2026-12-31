// Configuração fiscal da NFS-e (sem segredo). Módulo puro, sem
// imports, para store.ts normalizar sem ciclo. Ver src/nfse.ts.

export type NfseEnvironment = 'homologacao' | 'producao';
export type NfseRegime = '' | 'mei' | 'simples' | 'normal';
export type NfseStatus = 'rascunho' | 'enviando' | 'autorizada' | 'rejeitada' | 'cancelada';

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
  /** regEspTrib: 0 nenhum (padrão), demais só com o contador. */
  specialRegime: number;
  /** cTribNac, 6 dígitos. Sugestão fundamentada: 140101 (14.01.01,
   * conserto/manutenção de aparelhos, LC 116/2003 subitem 14.01).
   * Só vale depois de o contador confirmar (accountantConfirmed). */
  nationalCode: string;
  /** cTribMun: Senador Canedo parametrizou só o código nacional
   * (desdobro .000) no Sistema Nacional; campo fica para o contador
   * preencher se a prefeitura exigir outro. Vazio = não envia. */
  municipalCode: string;
  /** Alíquota ISS (%) parametrizada no município para 14.01: 3%.
   * No Simples sem retenção ela NÃO vai na DPS (regra E0625); fica
   * registrada para conferência e para regime normal/retenção. */
  issRate: number;
  /** Enviar pAliq na DPS. Padrão desligado: município parametrizado
   * fornece a alíquota; só ligar se contador/Sefin exigir (E0619). */
  sendIssRate: boolean;
  /** pTotTribSN (% aproximado total de tributos do Simples) ou
   * percentual total no regime normal. Obrigatório na DPS para
   * ME/EPP e normal (indTotTrib só serve ao MEI). */
  totalTaxPercent: number;
  /** Série própria do PDV (aplicativo próprio: 1–49999). 900 evita
   * colidir com a série usada no emissor web do gov. */
  series: number;
  /** Primeiro número da DPS nesta série (se já emitiu nesta série em
   * outro sistema, começar depois do último usado). */
  firstDpsNumber: number;
  /** cNBS opcional (obrigatório se informar IBS/CBS). */
  nbs: string;
  /** IBS/CBS (reforma): só preenche com o contador; vazio = grupo fora
   * da DPS enquanto a obrigatoriedade não alcança a loja. */
  ibsCbsIndOp: string;
  ibsCbsCst: string;
  ibsCbsClassTrib: string;
  /** Dono/contador confirmou código, regime e alíquotas. Sem isso o
   * botão explica e não emite — código fiscal não se chuta. */
  accountantConfirmed: boolean;
}

export function defaultFiscalConfig(): FiscalConfig {
  return {
    enabled: false,
    environment: 'homologacao',
    productionUnlocked: false,
    municipalRegistration: '',
    regime: '',
    crt: '',
    simplesApuracao: 1,
    specialRegime: 0,
    nationalCode: '140101',
    municipalCode: '',
    issRate: 3,
    sendIssRate: false,
    totalTaxPercent: 0,
    series: 900,
    firstDpsNumber: 1,
    nbs: '',
    ibsCbsIndOp: '',
    ibsCbsCst: '',
    ibsCbsClassTrib: '',
    accountantConfirmed: false,
  };
}

export function normalizeFiscalConfig(raw: unknown): FiscalConfig {
  const base = defaultFiscalConfig();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<FiscalConfig>;
  const num = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return {
    enabled: r.enabled === true,
    environment: r.environment === 'producao' ? 'producao' : 'homologacao',
    productionUnlocked: r.productionUnlocked === true,
    municipalRegistration: String(r.municipalRegistration || '').trim(),
    regime: r.regime === 'mei' || r.regime === 'simples' || r.regime === 'normal' ? r.regime : '',
    crt: String(r.crt || '').trim(),
    simplesApuracao: [1, 2, 3].includes(num(r.simplesApuracao, 1)) ? num(r.simplesApuracao, 1) : 1,
    specialRegime: Math.max(0, Math.min(9, Math.trunc(num(r.specialRegime, 0)))),
    nationalCode: String(r.nationalCode || '').replace(/\D/g, ''),
    municipalCode: String(r.municipalCode || '').trim(),
    issRate: Math.max(0, Math.min(100, num(r.issRate, 3))),
    sendIssRate: r.sendIssRate === true,
    totalTaxPercent: Math.max(0, Math.min(100, num(r.totalTaxPercent, 0))),
    series: Math.max(1, Math.min(49999, Math.trunc(num(r.series, 900)) || 900)),
    firstDpsNumber: Math.max(1, Math.trunc(num(r.firstDpsNumber, 1)) || 1),
    nbs: String(r.nbs || '').replace(/\D/g, ''),
    ibsCbsIndOp: String(r.ibsCbsIndOp || '').replace(/\D/g, ''),
    ibsCbsCst: String(r.ibsCbsCst || '').replace(/\D/g, ''),
    ibsCbsClassTrib: String(r.ibsCbsClassTrib || '').replace(/\D/g, ''),
    accountantConfirmed: r.accountantConfirmed === true,
  };
}

/** opSimpNac da DPS a partir do regime configurado. */
export function opSimpNac(regime: NfseRegime): number {
  if (regime === 'mei') return 2;
  if (regime === 'simples') return 3;
  return 1;
}

