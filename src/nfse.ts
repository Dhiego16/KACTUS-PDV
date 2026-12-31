// NFS-e padrão nacional (31/12/2026).
//
// Este módulo é só a parte pura/compartilhada da tela: configuração
// fiscal (sem segredo), validação do que falta, separação peça x
// serviço da OS e o DANFSe imprimível. Certificado A1 e senha NUNCA
// passam por aqui: ficam só nas variáveis sensíveis do servidor
// (Vercel), lidas por api/nfse.ts.

import type { Customer, Product, ServiceOrder, Settings } from './types';
import { brl, formatCpfCnpj, isValidCpfCnpj } from './store';
import { getIdToken } from './cloud';
import { qrSvg } from './qr';

export type { FiscalConfig, NfseEnvironment, NfseRegime, NfseStatus } from './fiscalConfig';
export { defaultFiscalConfig, ibsCbsActive, IBSCBS_START, normalizeFiscalConfig, opSimpNac } from './fiscalConfig';
import { ibsCbsActive, normalizeFiscalConfig, type FiscalConfig, type NfseEnvironment, type NfseStatus } from './fiscalConfig';

/**
 * O que falta para emitir (sem contar o certificado, que só o servidor
 * sabe). Lista vazia = configuração fiscal completa.
 */
export function fiscalConfigMissing(settings: Settings): string[] {
  const cfg = normalizeFiscalConfig(settings.fiscal);
  const missing: string[] = [];
  if (!cfg.enabled) missing.push('ligar a emissão de NFS-e em Dados da loja → Nota fiscal de serviço (só o Dono)');
  const cnpj = (settings.cnpj || '').replace(/\D/g, '');
  if (cnpj.length !== 14 || !isValidCpfCnpj(settings.cnpj || '')) {
    missing.push('CNPJ válido da loja em Dados da loja');
  }
  if (!cfg.regime) missing.push('regime tributário (MEI, Simples Nacional ou regime normal) — confira na Consulta Optantes do Simples ou na nota da loja');
  if (!/^\d{6}$/.test(cfg.nationalCode)) missing.push('código de tributação nacional de 6 dígitos (nota real da loja: 140201, assistência técnica)');
  if (cfg.municipalCode && !/^\d{3}$/.test(cfg.municipalCode)) missing.push('código municipal da DPS com 3 dígitos ou em branco (140201 é o nacional, não vai no municipal)');
  if (cfg.regime !== 'mei' && !(cfg.totalTaxPercent > 0)) {
    missing.push('percentual aproximado total de tributos (pré-preenchido em 2,09% da nota real; revisar se a faixa mudar)');
  }
  if ((cfg.sendIssRate || (cfg.regime === 'simples' && cfg.simplesApuracao !== 1)) && !(cfg.issRate > 0)) missing.push('alíquota do ISS do município');
  if (!cfg.accountantConfirmed) missing.push('confirmação do Dono de que conferiu código, regime e alíquotas na nota/emissor (marcar em Dados da loja → Nota fiscal de serviço)');
  if (cfg.environment === 'producao' && !cfg.productionUnlocked) {
    missing.push('liberação de produção pelo Dono (comece em homologação, que não vale como nota)');
  }
  if (ibsCbsActive(cfg, new Date().toISOString().slice(0, 10))
    && (!/^\d{6}$/.test(cfg.ibsCbsIndOp) || !/^\d{3}$/.test(cfg.ibsCbsCst)
      || !/^\d{6}$/.test(cfg.ibsCbsClassTrib) || !/^\d{9}$/.test(cfg.nbs))) {
    missing.push('códigos IBS/CBS de 2027 (cIndOp 6 dígitos, CST 3, cClassTrib 6, NBS 9) em Dados da loja');
  }
  return missing;
}

export interface NfseDraftInput {
  takerName: string;
  takerDoc: string;
  takerPhone: string;
  takerEmail: string;
  takerAddress: string;
  takerDistrict: string;
  takerCep: string;
  takerCityCode: string;
  /** 1 = ISS não retido; 2 = retido pelo tomador (alíquota vai na DPS). */
  issRetention: number;
  description: string;
  serviceAmount: number;
  partsAmount: number;
  discount: number;
}

export interface NfseInvoice {
  id: string;
  orderId: string;
  environment: NfseEnvironment;
  status: NfseStatus;
  takerName: string;
  takerDoc: string;
  takerPhone: string;
  takerEmail: string;
  takerAddress: string;
  takerDistrict: string;
  takerCep: string;
  takerCityCode: string;
  issRetention: number;
  description: string;
  serviceAmount: number;
  partsAmount: number;
  discount: number;
  dpsSeries: number | null;
  dpsNumber: number | null;
  dpsId: string;
  accessKey: string;
  nfseNumber: string;
  rejection: string;
  cancelReason: string;
  hasXml: boolean;
  createdAt: string;
  updatedAt: string;
  authorizedAt: string;
}

const money = (v: number) => Math.round((Number(v) || 0) * 100) / 100;

/**
 * Separação inicial peça x serviço da OS. Peça do estoque NÃO entra
 * como serviço (14.01 exclui peças, que são ICMS): só mão de obra
 * legada e item avulso (serviço fora do estoque) nascem como serviço.
 * A prévia é editável e avisa para conferir a separação, porque o
 * preço da OS já inclui mão de obra no valor da peça.
 */
export function nfseDraftFromOrder(
  order: ServiceOrder,
  customer: Customer | undefined,
  products: Product[],
): NfseDraftInput & { hasStockParts: boolean } {
  const stockIds = new Set(products.map((p) => p.id));
  let service = money(order.laborCost || 0);
  let parts = 0;
  let hasStockParts = false;
  for (const part of order.parts || []) {
    const total = money(part.price * part.qty);
    if (stockIds.has(part.productId)) {
      parts = money(parts + total);
      hasStockParts = true;
    } else {
      service = money(service + total);
    }
  }
  const device = `${order.deviceBrand} ${order.deviceModel}`.trim();
  const done = (order.serviceDone || '').trim();
  const items = (order.parts || []).map((p) => `${p.qty}x ${p.name}`).join(', ');
  const description = [
    `Serviço de conserto/manutenção${device ? ` — ${device}` : ''} (OS #${order.number})`,
    done || items,
  ].filter(Boolean).join(': ').slice(0, 2000);
  return {
    takerName: customer?.name || '',
    takerDoc: customer?.cpf || '',
    takerPhone: customer?.phone || '',
    takerEmail: '',
    takerAddress: customer?.address || '',
    takerDistrict: '',
    takerCep: '',
    takerCityCode: '5220454',
    issRetention: 1,
    description,
    serviceAmount: service,
    partsAmount: parts,
    discount: money(order.discount || 0),
    hasStockParts,
  };
}

export function nfseDraftError(draft: NfseDraftInput): string | null {
  if (!draft.description.trim()) return 'Descreva o serviço da nota.';
  if (!(draft.serviceAmount > 0)) {
    return 'Informe o valor do serviço (mão de obra). Peça do estoque não entra na nota de serviço — se o preço da OS já inclui a mão de obra na peça, separe o valor do serviço antes de emitir.';
  }
  if (draft.discount < 0 || draft.discount > draft.serviceAmount) {
    return 'O desconto não pode ser maior que o valor do serviço.';
  }
  const doc = draft.takerDoc.replace(/\D/g, '');
  if (doc && !isValidCpfCnpj(draft.takerDoc)) return 'CPF/CNPJ do cliente inválido. Confira ou deixe em branco.';
  if (doc && !draft.takerName.trim()) return 'Informe o nome do cliente junto do CPF/CNPJ, ou deixe os dois em branco.';
  if (!doc && draft.takerName.trim()) return 'A NFS-e nacional não aceita tomador só com nome: informe o CPF/CNPJ junto do nome, ou apague o nome para emitir sem identificar o cliente.';
  if (draft.issRetention === 2 && !doc) return 'Retenção do ISS pelo tomador exige cliente identificado com CPF/CNPJ.';
  if (draft.takerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.takerEmail.trim())) return 'E-mail do cliente inválido. Confira ou deixe em branco.';
  if ((draft.takerAddress || draft.takerDistrict || draft.takerCep)
    && !(draft.takerAddress.trim() && draft.takerDistrict.trim() && draft.takerCep.replace(/\D/g, '').length === 8)) {
    return 'Endereço do cliente na nota precisa de rua/número, bairro e CEP de 8 dígitos — ou apague os três para emitir sem endereço.';
  }
  return null;
}

// ---------------------------------------------------------------------
// Chamadas ao servidor (/api/nfse). O certificado nunca vem para cá.
// ---------------------------------------------------------------------

export interface NfseServerState {
  certificateInstalled: boolean;
  productionAllowed: boolean;
  missing: string[];
  invoices: NfseInvoice[];
}

async function nfseCall(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const token = await getIdToken();
  if (!token) throw new Error('Sessão expirada. Saia e entre novamente.');
  const res = await fetch('/api/nfse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, backend: 'supabase' }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'O servidor recusou a operação.');
  return data;
}

export async function nfseList(): Promise<NfseServerState> {
  const data = await nfseCall({ action: 'list' });
  return {
    certificateInstalled: data.certificateInstalled === true,
    productionAllowed: data.productionAllowed === true,
    missing: Array.isArray(data.missing) ? data.missing.map(String) : [],
    invoices: Array.isArray(data.invoices) ? (data.invoices as NfseInvoice[]) : [],
  };
}

export async function nfseMonthXmls(month: string): Promise<{ filename: string; xml: string }[]> {
  const data = await nfseCall({ action: 'xmls', month });
  return Array.isArray(data.files) ? (data.files as { filename: string; xml: string }[]) : [];
}

export async function nfseOrderState(orderId: string): Promise<NfseServerState> {
  const data = await nfseCall({ action: 'state', orderId });
  return {
    certificateInstalled: data.certificateInstalled === true,
    productionAllowed: data.productionAllowed === true,
    missing: Array.isArray(data.missing) ? data.missing.map(String) : [],
    invoices: Array.isArray(data.invoices) ? (data.invoices as NfseInvoice[]) : [],
  };
}

export async function nfseSaveDraft(orderId: string, draft: NfseDraftInput): Promise<NfseInvoice> {
  const data = await nfseCall({ action: 'draft', orderId, draft });
  return data.invoice as NfseInvoice;
}

export async function nfseEmit(orderId: string, draft: NfseDraftInput): Promise<NfseInvoice> {
  const data = await nfseCall({ action: 'emit', orderId, draft });
  return data.invoice as NfseInvoice;
}

export async function nfseCancel(invoiceId: string, reasonCode: number, reason: string): Promise<NfseInvoice> {
  const data = await nfseCall({ action: 'cancel', invoiceId, reasonCode, reason });
  return data.invoice as NfseInvoice;
}

export async function nfseDownloadXml(invoiceId: string): Promise<void> {
  const data = await nfseCall({ action: 'xml', invoiceId });
  const xml = typeof data.xml === 'string' ? data.xml : '';
  if (!xml) throw new Error('XML ainda não existe para esta nota.');
  const blob = new Blob([xml], { type: 'application/xml' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = typeof data.filename === 'string' ? data.filename : 'nfse.xml';
  a.click();
  URL.revokeObjectURL(url);
}

// ---------------------------------------------------------------------
// DANFSe imprimível (A4), no padrão nacional (NT SE/CGNFS-e 008,
// v1.03.01): a API oficial de PDF do Ambiente de Dados Nacional foi
// suspensa em 03/08/2026, então quem emite gera o documento auxiliar
// a partir do XML autorizado — é o que o PDV faz aqui, com os mesmos
// blocos do DANFSe que sai no sistema nacional. O XML em si é arquivo
// para baixar/enviar ao contador; a folha imprimível é o DANFSe.
// ---------------------------------------------------------------------

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Extrai um campo simples do XML autorizado (sem expor assinatura). */
function xmlTag(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? m[1].trim() : '';
}

function xmlBlock(xml: string, tag: string): string {
  const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1] : '';
}

export interface DanfseData {
  chave: string; numero: string; dpsNumero: string; dpsSerie: string;
  competencia: string; emissao: string; emissaoDps: string; ambiente: string;
  prestadorNome: string; prestadorDoc: string; prestadorEndereco: string;
  prestadorMunicipio: string; prestadorCep: string; prestadorFone: string; prestadorEmail: string;
  tomadorNome: string; tomadorDoc: string;
  tomadorEndereco: string; tomadorMunicipio: string; tomadorCep: string;
  tomadorFone: string; tomadorEmail: string;
  ambienteGerador: string; bcIssqn: number | null; aliquotaIss: number | null;
  issRetido: boolean;
  codigoNacional: string; descricaoCodigo: string; nbs: string; descricaoNbs: string;
  localPrestacao: string; descricaoServico: string;
  valorServico: number; desconto: number; valorLiquido: number;
  percentualSimples: number; issApurado: number; retencaoIss: number;
  opSimpNac: string; regApTribSN: string;
}

const num = (v: string) => Number(String(v).replace(',', '.')) || 0;
const dataBr = (iso: string) => {
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '—';
};
const dataHoraBr = (iso: string) => {
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : dataBr(iso);
};
const chaveGrupos = (chave: string) => chave.replace(/(\d{4})(?=\d)/g, '$1 ');

export function danfseDataFromXml(xml: string, settings: Settings, invoice: NfseInvoice): DanfseData {
  const cfg = normalizeFiscalConfig(settings.fiscal);
  const emit = xmlBlock(xml, 'emit');
  const ender = xmlBlock(emit, 'enderNac');
  const toma = xmlBlock(xml, 'toma');
  const total = Math.max(0, invoice.serviceAmount - invoice.discount);
  const pct = num(xmlTag(xml, 'pTotTribSN')) || cfg.totalTaxPercent;
  const tomaEnd = xmlBlock(toma, 'end');
  const tomaEnderNac = xmlBlock(tomaEnd, 'endNac');
  const vBc = xmlTag(xml, 'vBC');
  const pAliq = xmlTag(xml, 'pAliq');
  const vIssqn = xmlTag(xml, 'vISSQN');
  const ambGer = xmlTag(xml, 'ambGer');
  const enderecoXml = [xmlTag(ender, 'xLgr'), xmlTag(ender, 'nro') && `nº ${xmlTag(ender, 'nro')}`, xmlTag(ender, 'xBairro')]
    .filter(Boolean).join(', ');
  return {
    chave: invoice.accessKey || (xml.match(/Id="NFS(\d{50})"/)?.[1] ?? ''),
    numero: xmlTag(xml, 'nNFSe') || invoice.nfseNumber,
    dpsNumero: xmlTag(xml, 'nDPS') || String(invoice.dpsNumber ?? ''),
    dpsSerie: xmlTag(xml, 'serie') || String(invoice.dpsSeries ?? ''),
    competencia: dataBr(xmlTag(xml, 'dCompet') || invoice.authorizedAt || invoice.createdAt),
    emissao: dataHoraBr(xmlTag(xml, 'dhProc') || invoice.authorizedAt || invoice.createdAt),
    emissaoDps: dataHoraBr(xmlTag(xml, 'dhEmi') || invoice.createdAt),
    ambiente: invoice.environment === 'producao' ? 'Produção' : 'Produção Restrita (homologação)',
    prestadorNome: xmlTag(emit, 'xNome') || settings.shopName,
    prestadorDoc: xmlTag(emit, 'CNPJ') || settings.cnpj || '',
    prestadorEndereco: enderecoXml || settings.address,
    prestadorMunicipio: xmlTag(xml, 'xLocEmi') || 'Senador Canedo-GO',
    prestadorCep: xmlTag(ender, 'CEP'),
    prestadorFone: xmlTag(emit, 'fone') || settings.phone || '',
    prestadorEmail: xmlTag(emit, 'email'),
    tomadorNome: xmlTag(toma, 'xNome') || invoice.takerName,
    tomadorDoc: xmlTag(toma, 'CPF') || xmlTag(toma, 'CNPJ') || invoice.takerDoc,
    tomadorEndereco: [xmlTag(tomaEnd, 'xLgr'), xmlTag(tomaEnd, 'nro'), xmlTag(tomaEnd, 'xBairro')].filter(Boolean).join(', ')
      || [invoice.takerAddress, invoice.takerDistrict].filter(Boolean).join(', '),
    tomadorMunicipio: xmlTag(xml, 'xLocPrestacao') && xmlTag(tomaEnderNac, 'cMun') === '5220454' ? 'Senador Canedo-GO' : (xmlTag(tomaEnderNac, 'cMun') || ''),
    tomadorCep: xmlTag(tomaEnderNac, 'CEP') || invoice.takerCep || '',
    tomadorFone: xmlTag(toma, 'fone') || invoice.takerPhone || '',
    tomadorEmail: xmlTag(toma, 'email') || invoice.takerEmail || '',
    // ambGer não é ambiente: 1 = Prefeitura, 2 = Sistema Nacional.
    // Produção/homologação é o tpAmb. O portal rotula ambGer=2 como
    // "Ambiente de Homologação" até em nota de produção (notas 11 e 15).
    ambienteGerador: ambGer === '1' ? 'Prefeitura' : 'Sistema Nacional',
    bcIssqn: vBc ? num(vBc) : null,
    aliquotaIss: pAliq ? num(pAliq) : null,
    issRetido: xmlTag(xml, 'tpRetISSQN') === '2' || invoice.issRetention === 2,
    codigoNacional: xmlTag(xml, 'cTribNac') || cfg.nationalCode,
    descricaoCodigo: xmlTag(xml, 'xTribNac') || 'Assistência técnica.',
    nbs: xmlTag(xml, 'cNBS') || cfg.nbs,
    descricaoNbs: xmlTag(xml, 'xNBS'),
    localPrestacao: xmlTag(xml, 'xLocPrestacao') || 'Senador Canedo-GO',
    descricaoServico: xmlTag(xml, 'xDescServ') || invoice.description,
    valorServico: num(xmlTag(xml, 'vServ')) || invoice.serviceAmount,
    desconto: invoice.discount,
    valorLiquido: num(xmlTag(xml, 'vLiq')) || total,
    percentualSimples: pct,
    // Só o que o XML autorizado traz: sem retenção no Simples a
    // Sefin não gera vBC/pAliq/vISSQN (pAliq proibida, E0625) e o
    // DANFSe oficial mostra "—". Não inventar BC/alíquota/ISS.
    issApurado: vIssqn ? num(vIssqn) : 0,
    retencaoIss: xmlTag(xml, 'tpRetISSQN') === '2' && vIssqn ? num(vIssqn) : 0,
    opSimpNac: xmlTag(xml, 'opSimpNac'),
    regApTribSN: xmlTag(xml, 'regApTribSN'),
  };
}

export function danfseHtml(settings: Settings, order: ServiceOrder, invoice: NfseInvoice, xml = ''): string {
  const cfg = normalizeFiscalConfig(settings.fiscal);
  const d = danfseDataFromXml(xml, settings, invoice);
  const total = Math.max(0, d.valorServico - d.desconto);
  const pct = d.percentualSimples.toFixed(2).replace('.', ',');
  const campo = (rotulo: string, valor: string) =>
    `<div class="campo"><span>${esc(rotulo)}</span><strong>${esc(valor || '—')}</strong></div>`;
  const ibs = ibsCbsActive(cfg, (invoice.authorizedAt || invoice.createdAt || '').slice(0, 10));
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>DANFSe NFS-e ${esc(d.numero)} OS #${order.number}</title>
<style>
@page{size:A4;margin:10mm}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#111;margin:0;font-size:11px;background:#fff}
.doc{border:1.5px solid #111}.topo{display:flex;justify-content:space-between;border-bottom:1.5px solid #111;padding:6px 8px;font-size:10px}
h1{font-size:16px;text-align:center;margin:6px 0 2px}.sub{text-align:center;color:#333;margin-bottom:6px}
.bloco{border-top:1px solid #111;padding:5px 8px}.bloco h2{font-size:11px;margin:0 0 4px;letter-spacing:.4px}
.grade{display:grid;grid-template-columns:repeat(4,1fr);gap:4px 10px}.grade3{display:grid;grid-template-columns:repeat(3,1fr);gap:4px 10px}
.grade2{display:grid;grid-template-columns:1fr 1fr;gap:4px 10px}
.campo span{display:block;font-size:9px;color:#444;text-transform:uppercase}.campo strong{font-size:11px;word-break:break-word}
.chave{font-size:12px;letter-spacing:.5px}.qr{float:right;text-align:center;margin:0 0 6px 12px;font-size:9px;color:#333}
.warn{border:2px solid #b00;color:#b00;padding:8px;font-weight:bold;text-align:center;margin:6px}
.canhoto{display:flex;justify-content:space-between;border-top:1px dashed #111;padding:6px 8px;font-size:10px}
@media print{body{margin:0}}
</style></head><body><div class="doc">
<div class="topo"><span>Município: Senador Canedo-GO</span><span>Ambiente Gerador: ${esc(d.ambienteGerador)}</span><span>DANFSe v2.0</span><span>Tipo de Ambiente: ${esc(d.ambiente)}</span></div>
<h1>Documento Auxiliar da NFS-e</h1><div class="sub">Nota Fiscal de Serviços Eletrônica — padrão nacional</div>
${invoice.environment !== 'producao' ? '<div class="warn">NFS-e SEM VALIDADE JURÍDICA — homologação, documento de teste.</div>' : ''}
${invoice.status === 'cancelada' ? '<div class="warn">NFS-e CANCELADA.</div>' : ''}
<div class="bloco">${d.chave ? `<div class="qr">${qrSvg(d.chave, 28)}<div>A autenticidade pode ser verificada<br>pela leitura do QR ou pela chave<br>no portal nacional da NFS-e.</div></div>` : ''}
<div class="campo"><span>Chave de acesso da NFS-e</span><strong class="chave">${esc(chaveGrupos(d.chave))}</strong></div>
<div class="grade" style="margin-top:5px">${campo('Número da NFS-e', d.numero)}${campo('Competência da NFS-e', d.competencia)}${campo('Data e hora da emissão da NFS-e', d.emissao)}${campo('Situação da NFS-e', invoice.status === 'cancelada' ? 'Cancelada' : '100 - NFS-e Autorizada')}
${campo('Número da DPS', d.dpsNumero)}${campo('Série da DPS', d.dpsSerie)}${campo('Data e hora da emissão da DPS', d.emissaoDps)}${campo('Finalidade', '0 - NFS-e normal')}
${campo('Emitente da NFS-e', '1 - Prestador')}</div></div>
<div class="bloco"><h2>PRESTADOR / FORNECEDOR</h2><div class="grade">
${campo('Nome / Nome Empresarial', d.prestadorNome)}${campo('CNPJ / CPF / NIF', formatCpfCnpj(d.prestadorDoc))}${campo('Indicador Municipal (Inscrição)', cfg.municipalRegistration)}${campo('Telefone', d.prestadorFone)}
${campo('Endereço', d.prestadorEndereco)}${campo('Município / Sigla UF', d.prestadorMunicipio)}${campo('CEP', d.prestadorCep)}${campo('E-mail', d.prestadorEmail)}
${campo('Simples Nacional na data de competência', d.opSimpNac === '3' || cfg.regime === 'simples' ? '3 - Optante ME/EPP' : d.opSimpNac)}${campo('Regime de apuração tributária pelo SN', d.regApTribSN === '1' ? '1 - Regime de Caixa' : d.regApTribSN)}</div></div>
<div class="bloco"><h2>TOMADOR / ADQUIRENTE</h2><div class="grade">
${campo('Nome / Nome Empresarial', d.tomadorNome || 'Não identificado')}${campo('CNPJ / CPF / NIF', d.tomadorDoc ? formatCpfCnpj(d.tomadorDoc) : '')}${campo('Indicador Municipal (Inscrição)', '')}${campo('Telefone', d.tomadorFone)}
${campo('Endereço', d.tomadorEndereco)}${campo('Município / Sigla UF', d.tomadorMunicipio)}${campo('CEP', d.tomadorCep)}${campo('E-mail', d.tomadorEmail)}</div></div>
<div class="bloco"><h2>DESTINATÁRIO DA OPERAÇÃO</h2><div>DESTINATÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e</div></div>
<div class="bloco"><h2>INTERMEDIÁRIO DA OPERAÇÃO</h2><div>INTERMEDIÁRIO DA OPERAÇÃO NÃO IDENTIFICADO NA NFS-e</div></div>
<div class="bloco"><h2>SERVIÇO PRESTADO</h2><div class="grade">
${campo('Código de tributação nacional / municipal', d.codigoNacional)}${campo('Descrição do código', d.descricaoCodigo)}${campo('Código do NBS', d.nbs)}${campo('Local da prestação / UF / País', d.localPrestacao)}
</div><div style="margin-top:4px">${campo('Descrição do serviço', d.descricaoServico)}</div></div>
<div class="bloco"><h2>TRIBUTAÇÃO MUNICIPAL (ISSQN)</h2><div class="grade">
${campo('Tipo de tributação do ISSQN', '1 - Operação Tributável')}${campo('Município / UF / País de incidência do ISSQN', d.localPrestacao)}${campo('Regime especial de tributação do ISSQN', '0 - Nenhum')}${campo('Suspensão da exigibilidade do ISSQN', '')}
${campo('BC ISSQN (R$)', d.bcIssqn == null ? '—' : brl(d.bcIssqn))}${campo('Total deduções/reduções (R$)', brl(0))}${campo('Desconto incondicionado (R$)', brl(d.desconto))}${campo('Alíquota aplicada (%)', d.aliquotaIss == null ? '—' : d.aliquotaIss.toFixed(2).replace('.', ','))}
${campo('Retenção do ISSQN', d.issRetido ? `Retido pelo tomador (${brl(d.retencaoIss)})` : 'Não retido')}${campo('ISSQN apurado (R$)', d.bcIssqn == null ? '—' : brl(d.issApurado))}</div></div>
<div class="bloco"><h2>TRIBUTAÇÃO FEDERAL (EXCETO CBS)</h2><div class="grade">
${campo('IRRF (R$)', brl(0))}${campo('Contribuição previdenciária retida (R$)', brl(0))}${campo('Contribuições sociais retidas (R$)', brl(0))}${campo('Descrição contrib. sociais retidas', '0 - Não Retido')}
${campo('PIS débito apuração própria (R$)', brl(0))}${campo('COFINS débito apuração própria (R$)', brl(0))}</div></div>
<div class="bloco"><h2>TRIBUTAÇÃO IBS / CBS</h2><div class="grade">
${ibs ? `${campo('CST / cClassTrib', `${cfg.ibsCbsCst} / ${cfg.ibsCbsClassTrib}`)}${campo('Indicador de operação', cfg.ibsCbsIndOp)}${campo('Base de cálculo (R$)', brl(total))}${campo('Total IBS/CBS (R$)', brl(0))}`
  : `${campo('CST / cClassTrib', '— / —')}${campo('Indicador de operação', '')}${campo('Base de cálculo (R$)', brl(0))}${campo('Total IBS/CBS (R$)', brl(0))}`}
</div></div>
<div class="bloco"><h2>VALOR TOTAL DA NFS-e</h2><div class="grade">
${campo('Valor da operação / serviço (R$)', brl(d.valorServico))}${campo('Desconto incondicionado (R$)', brl(d.desconto))}${campo('Desconto condicionado (R$)', brl(0))}${campo('Total das retenções (ISSQN + federais) (R$)', brl(d.retencaoIss))}
${campo('Valor líquido da NFS-e (R$)', brl(d.valorLiquido))}${campo('Total de IBS/CBS (R$)', brl(0))}${campo('Valor líquido + IBS/CBS (R$)', brl(d.valorLiquido))}</div></div>
<div class="bloco"><h2>INFORMAÇÕES COMPLEMENTARES</h2>
<div>Totais aproximados dos tributos cfe. Lei nº 12.741/2012. Alíquota no Simples Nacional: ${pct}%.</div>
<div>OS #${order.number} do PDV da loja. O arquivo XML autorizado é o documento fiscal; este DANFSe é a representação impressa dele.</div></div>
<div class="canhoto"><span>DATA CIENTIFICAÇÃO: ____/____/________</span><span>IDENTIFICAÇÃO E ASSINATURA</span><span>Nº NFS-e / CHAVE: ${esc(d.numero)} / ${esc(chaveGrupos(d.chave))}</span></div>
</div><script>window.onload=()=>window.print()</script></body></html>`;
}

export async function nfseFetchXml(invoiceId: string): Promise<string> {
  const data = await nfseCall({ action: 'xml', invoiceId });
  return typeof data.xml === 'string' ? data.xml : '';
}

async function openDanfse(settings: Settings, order: ServiceOrder, invoice: NfseInvoice): Promise<void> {
  const win = window.open('', '_blank');
  if (!win) throw new Error('O navegador bloqueou a janela de impressão. Libere pop-up para o PDV e tente de novo.');
  let xml = '';
  try { xml = invoice.hasXml ? await nfseFetchXml(invoice.id) : ''; } catch { xml = ''; }
  win.document.write(danfseHtml(settings, order, invoice, xml));
  win.document.close();
}

/** Imprime a folha A4 do DANFSe (a representação impressa do XML). */
export function printDanfse(settings: Settings, order: ServiceOrder, invoice: NfseInvoice): Promise<void> {
  return openDanfse(settings, order, invoice);
}

/** Abre o DANFSe para salvar em PDF pela janela de impressão. */
export function downloadDanfsePdf(settings: Settings, order: ServiceOrder, invoice: NfseInvoice): Promise<void> {
  return openDanfse(settings, order, invoice);
}

// ---------------------------------------------------------------------
// Semiautomático + aba Notas fiscais (31/12/2026): OS entregue e paga
// a partir da ativação gera rascunho sozinha; emitir continua sendo
// toque humano. OS histórica/SHOficina nunca entra na fila automática.
// ---------------------------------------------------------------------

/** Ativação do semiautomático: 31/12/2026 13:33 (America/Sao_Paulo). */
export const NFSE_SEMIAUTO_SINCE = '2026-12-31T16:33:00.000Z';

export function nfseEligibleAuto(order: ServiceOrder): boolean {
  if (order.status !== 'Entregue' || !order.paid) return false;
  if (order.legacyId) return false; // histórica/SHOficina: só manual
  const changed = order.statusChangedAt || '';
  if (changed) return changed >= NFSE_SEMIAUTO_SINCE;
  // OS antiga sem data do status: só dias depois da ativação.
  return (order.deliveredAt || '') > '2026-12-31';
}

/** OS pronta/paga que pode gerar rascunho manual (inclusive antiga). */
export function nfseEligibleManual(order: ServiceOrder): boolean {
  return (order.status === 'Entregue' || order.status === 'Pronto') && order.paid;
}

export function nfseInvoiceFor(
  invoices: NfseInvoice[], orderId: string, environment: NfseEnvironment,
): NfseInvoice | undefined {
  return invoices.find((i) => i.orderId === orderId && i.environment === environment
    && ['rascunho', 'enviando', 'autorizada', 'rejeitada'].includes(i.status));
}

/** Selo da aba: aguardando confirmação + rejeitadas + elegíveis sem nota. */
export function nfsePendingCount(
  orders: ServiceOrder[], invoices: NfseInvoice[], environment: NfseEnvironment,
): number {
  const pendingInvoices = invoices.filter((i) => i.environment === environment
    && ['rascunho', 'enviando', 'rejeitada'].includes(i.status)).length;
  const semNota = orders.filter((o) => nfseEligibleAuto(o)
    && !nfseInvoiceFor(invoices, o.id, environment)).length;
  return pendingInvoices + semNota;
}

export function nfseCompetence(invoice: NfseInvoice): string {
  return (invoice.authorizedAt || invoice.createdAt || '').slice(0, 7);
}

export function nfseMonthCsv(invoices: NfseInvoice[], orders: ServiceOrder[], month: string): string {
  const byId = new Map(orders.map((o) => [o.id, o]));
  const head = 'OS;Cliente;CPF/CNPJ;Ambiente;Status;Numero NFS-e;Chave;Competencia;Servico;Desconto;Total;Pecas fora';
  const lines = invoices
    .filter((i) => nfseCompetence(i) === month)
    .map((i) => [
      byId.get(i.orderId)?.number ?? '', i.takerName, i.takerDoc, i.environment, i.status,
      i.nfseNumber, i.accessKey, nfseCompetence(i),
      i.serviceAmount.toFixed(2).replace('.', ','), i.discount.toFixed(2).replace('.', ','),
      Math.max(0, i.serviceAmount - i.discount).toFixed(2).replace('.', ','),
      i.partsAmount.toFixed(2).replace('.', ','),
    ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';'));
  return [head, ...lines].join('\n');
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (const b of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ b) & 0xff];
  return (crc ^ -1) >>> 0;
}

/** ZIP sem compressão (só guardar), para baixar os XMLs do mês de uma vez. */
export function zipStore(files: { filename: string; content: string }[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = enc.encode(file.filename);
    const data = enc.encode(file.content);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: 'application/zip' });
}
