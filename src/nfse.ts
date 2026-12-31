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
// DANFSe imprimível (A4). A API oficial de PDF foi suspensa em
// 03/08/2026 (NT 008/2026): quem emite renderiza o documento auxiliar
// a partir dos dados autorizados. Isto é esse documento, gerado aqui.
// ---------------------------------------------------------------------

function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function danfseHtml(settings: Settings, order: ServiceOrder, invoice: NfseInvoice): string {
  const cfg = normalizeFiscalConfig(settings.fiscal);
  const total = Math.max(0, invoice.serviceAmount - invoice.discount);
  const rows: [string, string][] = [
    ['Número da NFS-e', invoice.nfseNumber || '—'],
    ['Chave de acesso', invoice.accessKey || '—'],
    ['Ambiente', invoice.environment === 'producao' ? 'Produção' : 'Homologação (sem validade fiscal)'],
    ['Situação', invoice.status],
    ['Prestador', `${settings.shopName} — CNPJ ${formatCpfCnpj(settings.cnpj || '')}`],
    ['Endereço do prestador', settings.address],
    ['Inscrição municipal', cfg.municipalRegistration || '—'],
    ['Tomador', invoice.takerDoc ? `${invoice.takerName} — ${formatCpfCnpj(invoice.takerDoc)}` : 'Não identificado'],
    ['Ordem de serviço', `#${order.number}`],
    ['Código de tributação nacional', cfg.nationalCode],
    ['Descrição do serviço', invoice.description],
    ['Valor do serviço', brl(invoice.serviceAmount)],
    ['Desconto', brl(invoice.discount)],
    ['Valor total da nota', brl(total)],
    ...(ibsCbsActive(cfg, (invoice.authorizedAt || invoice.createdAt || '').slice(0, 10))
      ? [['IBS/CBS (2027)', `CST ${cfg.ibsCbsCst} • cClassTrib ${cfg.ibsCbsClassTrib} • cIndOp ${cfg.ibsCbsIndOp} • NBS ${cfg.nbs}`] as [string, string]]
      : []),
  ];
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>DANFSe OS #${order.number}</title>
<style>body{font-family:Arial,sans-serif;color:#111;margin:32px}h1{font-size:20px;margin:0 0 4px}.sub{color:#444;margin-bottom:20px}table{width:100%;border-collapse:collapse}td{border:1px solid #bbb;padding:8px;vertical-align:top}td:first-child{width:240px;font-weight:bold;background:#f2f2f2}.warn{border:2px solid #b00;color:#b00;padding:10px;font-weight:bold;margin-bottom:16px}@media print{body{margin:12mm}}</style></head>
<body><h1>Documento Auxiliar da NFS-e (DANFSe)</h1><div class="sub">Nota Fiscal de Serviços Eletrônica — padrão nacional</div>
${invoice.environment !== 'producao' ? '<div class="warn">NFS-e SEM VALIDADE JURÍDICA — homologação, documento de teste.</div>' : ''}
${invoice.status === 'cancelada' ? '<div class="warn">NFS-e CANCELADA.</div>' : ''}
${invoice.accessKey ? `<div style="float:right;margin:0 0 12px 16px;text-align:center">${qrSvg(invoice.accessKey, 32)}<div style="font-size:11px">Chave de acesso</div></div>` : ''}<table>${rows.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</table>
<p>Confira a autenticidade pela chave de acesso no Portal Nacional da NFS-e (nfse.gov.br).</p>
<script>window.onload=()=>window.print()</script></body></html>`;
}

export function printDanfse(settings: Settings, order: ServiceOrder, invoice: NfseInvoice): void {
  const win = window.open('', '_blank');
  if (!win) throw new Error('O navegador bloqueou a janela de impressão. Libere pop-up para o PDV e tente de novo.');
  win.document.write(danfseHtml(settings, order, invoice));
  win.document.close();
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
