// Impressoras padrão da loja (pedido do Dhiego em 29/12/2026, desenho
// aprovado): o Dono designa uma vez, nas configurações, qual impressora
// é a da OS (folha A4) e qual é a do cupom (térmica). Vale para
// atendente e técnico: ninguém escolhe impressora na hora de imprimir.
//
// O navegador não deixa site nenhum escolher impressora sozinho, então
// quem imprime direto na designada é o mesmo programinha local do PC da
// loja (o do WhatsApp automático, em 127.0.0.1, com a mesma chave). O
// PDV manda o documento pronto (o mesmo HTML/CSS da impressão pelo
// navegador) e o programa imprime sem janela. Programa desligado ou sem
// resposta: volta o jeito manual pelo navegador, sem travar a venda.
//
// Os NOMES das impressoras ficam nas configurações da loja (nuvem, só o
// Dono altera), para valerem em qualquer aparelho. O "imprimir
// automático" é por aparelho (localStorage): só o PC da loja, com o
// programinha aberto, imprime sozinho; no celular continua manual.

import { PRINT_PAGE_CSS, type PrintFormat } from './printFormat';
import type { Settings } from './types';
import { loadWhatsappConfig, type WhatsappLocalConfig } from './whatsappLocal';

export type PrinterKind = 'os' | 'cupom';

/** Nome da impressora designada para este tipo de documento ('' = nenhuma). */
export function designatedPrinter(settings: Settings, kind: PrinterKind): string {
  const nome = kind === 'os' ? settings.printerOs : settings.printerCupom;
  return (nome || '').trim();
}

export function printerKindLabel(kind: PrinterKind): string {
  return kind === 'os' ? 'Folha A4, 2 vias' : 'Cupom térmico';
}

// ---------- automático só neste aparelho ----------
const AUTO_KEY = 'kactus-imprimir-automatico';

export function loadPrintAuto(): boolean {
  try { return localStorage.getItem(AUTO_KEY) === '1'; } catch { return false; }
}

export function savePrintAuto(on: boolean): void {
  try { localStorage.setItem(AUTO_KEY, on ? '1' : '0'); } catch { /* sem localStorage */ }
}

/**
 * Dá para imprimir automático neste aparelho? Precisa da chave do
 * programinha (a mesma do WhatsApp automático), do automático ligado
 * aqui e de uma impressora designada para o tipo do documento.
 */
export function canAutoPrint(
  settings: Settings,
  kind: PrinterKind,
  cfg: WhatsappLocalConfig,
  autoOn: boolean,
): boolean {
  return autoOn && !!cfg.chave && !!designatedPrinter(settings, kind);
}

// ---------- chamadas ao programinha local ----------
async function chamar(cfg: WhatsappLocalConfig, rota: string, init?: RequestInit, timeoutMs = 30000): Promise<Response> {
  const base = cfg.endereco.replace(/\/+$/, '');
  try {
    return await fetch(base + rota, {
      ...init,
      headers: { 'Content-Type': 'application/json', 'X-Chave': cfg.chave, ...(init?.headers || {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    // Só aqui é "programa fechado": se ele respondeu com erro, a
    // mensagem dele vai inteira para a tela, sem culpar o programa.
    throw new Error('não achei o programa neste PC. Confira se ele está aberto (janela preta) e se a chave está certa.');
  }
}

export interface InstalledPrinter {
  nome: string;
  padrao: boolean;
}

/** Versão mínima do programinha local para a impressão direta. */
export const VERSAO_MINIMA_PROGRAMA = '2026-12-30-18h00';

/** Versão do programinha que respondeu por último neste aparelho. */
let versaoProgramaAtual = '';
export function versaoPrograma(): string { return versaoProgramaAtual; }

/** Programinha antigo (sem carimbo ou anterior ao mínimo)? */
export function programaDesatualizado(): boolean {
  return !versaoProgramaAtual || versaoProgramaAtual < VERSAO_MINIMA_PROGRAMA;
}

/** Impressoras instaladas no PC da loja, listadas pelo programinha. */
export async function listPrinters(cfg: WhatsappLocalConfig): Promise<InstalledPrinter[]> {
  const res = await chamar(cfg, '/impressoras', undefined, 10000);
  if (res.status === 401) throw new Error('Chave incorreta. Confira a chave no arquivo config.json do programa no PC.');
  if (!res.ok) throw new Error('O programa do PC respondeu com erro ao listar as impressoras.');
  const data = (await res.json()) as { impressoras?: InstalledPrinter[]; versao?: string };
  versaoProgramaAtual = String(data.versao || '');
  return Array.isArray(data.impressoras) ? data.impressoras : [];
}

export interface ResultadoAtualizacaoPrograma {
  estado: string;
  versao: string;
  detalhe: string;
}

/**
 * Botão "Verificar atualização agora" (pedido do Dhiego em 30/12/2026):
 * manda o programinha conferir na hora se saiu versão nova, em vez de
 * esperar a checagem automática (ao abrir e a cada 30 minutos).
 */
export async function verificarAtualizacaoPrograma(cfg: WhatsappLocalConfig): Promise<ResultadoAtualizacaoPrograma> {
  const res = await chamar(cfg, '/atualizar/verificar', { method: 'POST', body: '{}' }, 90000);
  if (res.status === 401) throw new Error('Chave incorreta. Confira a chave no arquivo config.json do programa no PC.');
  if (res.status === 404) {
    throw new Error('o programinha deste PC ainda é de uma versão sem o botão de verificar. Ele se atualiza sozinho (ao abrir e na checagem automática) ou pelo zip mais novo do Drive, uma última vez.');
  }
  const data = (await res.json().catch(() => ({}))) as { estado?: string; versao?: string; detalhe?: string; erro?: string };
  if (data.versao) versaoProgramaAtual = String(data.versao);
  if (!res.ok) throw new Error(data.erro || 'O programa do PC não conseguiu conferir a atualização.');
  return {
    estado: String(data.estado || ''),
    versao: String(data.versao || ''),
    detalhe: String(data.detalhe || 'Verificação concluída.'),
  };
}

export interface PrintJob {
  tipo: PrinterKind;
  impressora: string;
  titulo: string;
  html: string;
}

/** Manda o documento pronto para o programinha imprimir na designada. */
export async function printViaGateway(cfg: WhatsappLocalConfig, job: PrintJob): Promise<void> {
  const res = await chamar(cfg, '/imprimir', { method: 'POST', body: JSON.stringify(job) }, 150000);
  if (res.status === 401) throw new Error('Chave incorreta.');
  const data = (await res.json().catch(() => ({}))) as { erro?: string; versao?: string };
  if (data.versao) versaoProgramaAtual = String(data.versao);
  if (!res.ok) {
    throw new Error(data.erro || 'O programa do PC não conseguiu imprimir.');
  }
}

/** Página de teste simples, para conferir se a designada é a certa. */
export function testPageHtml(kind: PrinterKind, printerName: string, shopName: string): string {
  const titulo = kind === 'os' ? 'TESTE — IMPRESSORA DA OS (A4)' : 'TESTE — IMPRESSORA DO CUPOM (TÉRMICA)';
  const largura = kind === 'os' ? '170mm' : '72mm';
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${titulo}</title>
<style>@page { ${kind === 'os' ? 'size: A4 portrait; margin: 10mm;' : 'margin: 0;'} }
body { font-family: Arial, sans-serif; color: #000; margin: 0; }
.caixa { width: ${largura}; margin: 0 auto; border: 2px solid #000; padding: 16px; text-align: center; }
h1 { font-size: ${kind === 'os' ? '20pt' : '13pt'}; margin: 0 0 10px; }
p { font-size: ${kind === 'os' ? '12pt' : '10.5pt'}; margin: 4px 0; }</style></head>
<body><div class="caixa"><h1>${titulo}</h1>
<p><strong>${shopName}</strong></p>
<p>Impressora designada: <strong>${printerName}</strong></p>
<p>Se esta folha saiu aqui, a designação está certa.</p>
</div></body></html>`;
}

export async function printTestPage(
  cfg: WhatsappLocalConfig,
  kind: PrinterKind,
  printerName: string,
  shopName: string,
): Promise<void> {
  await printViaGateway(cfg, {
    tipo: kind,
    impressora: printerName,
    titulo: kind === 'os' ? 'Teste impressora OS' : 'Teste impressora cupom',
    html: testPageHtml(kind, printerName, shopName),
  });
}

// ---------- documento pronto para o programinha ----------
/**
 * Monta o HTML completo do documento que já está no #print-area (o
 * mesmo que o navegador imprimiria), com o CSS do app embutido, para o
 * programinha gerar o PDF e imprimir na designada. O conteúdo não
 * muda: OS A4 em 2 vias, cupom térmico enxuto.
 *
 * Na térmica, a altura da página vai medida do conteúdo: sem isso o
 * PDF sai com altura de folha comum e a impressora cospe papel em
 * branco depois do cupom.
 */
export function buildPrintHtml(args: {
  format: PrintFormat;
  title: string;
  css: string;
  areaHtml: string;
  /** Altura do conteúdo em mm (só térmica; medida no navegador). */
  contentHeightMm?: number;
}): string {
  const { format, title, css, areaHtml, contentHeightMm } = args;
  let pageCss = PRINT_PAGE_CSS[format];
  if (format !== 'a4' && contentHeightMm && contentHeightMm > 0) {
    const largura = format === 'thermal-58' ? 58 : 80;
    const altura = Math.min(1000, Math.max(30, Math.ceil(contentHeightMm) + 4));
    pageCss = `@page { size: ${largura}mm ${altura}mm; margin: 0; }`;
  }
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${title}</title>
<style>${css}
${pageCss}
/* Fora do navegador do PDV não existe tela para esconder: o documento
   aparece direto, como na impressão manual. O CSS embutido é o do app
   inteiro, com o tema escuro da tela (color-scheme: dark): sem forçar
   claro aqui, o navegador pinta a margem da folha de escuro e a OS e
   a venda de aparelho saem com uma moldura grossa em volta (foto do
   Dhiego em 30/12/2026). */
:root { color-scheme: light; }
#print-root, .print-area { display: block !important; }
html, body { background: #fff !important; margin: 0; }
</style></head>
<body><div id="print-root">${areaHtml}</div></body></html>`;
}

/** CSS do app já carregado nesta página (mesma origem), para embutir. */
export function collectAppCss(): string {
  const partes: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) partes.push(rule.cssText);
    } catch { /* folha de outra origem: ignora */ }
  }
  return partes.join('\n');
}

/**
 * Pega o documento que o PrintDoc já desenhou no #print-area e monta o
 * HTML completo para o programinha. Null se o documento não estiver na
 * tela (aí quem chamou cai para a impressão manual).
 */
export function currentPrintHtml(format: PrintFormat, title: string): string | null {
  const area = document.getElementById('print-area');
  if (!area) return null;
  let contentHeightMm: number | undefined;
  if (format !== 'a4') {
    // Mede com a área visível só para medir, sem piscar na tela.
    const clone = area.cloneNode(true) as HTMLElement;
    clone.style.cssText = `display:block;position:absolute;left:-10000px;top:0;width:${format === 'thermal-58' ? '48mm' : '72mm'};`;
    document.body.appendChild(clone);
    contentHeightMm = (clone.scrollHeight * 25.4) / 96;
    clone.remove();
  }
  return buildPrintHtml({
    format,
    title,
    css: collectAppCss(),
    areaHtml: area.outerHTML,
    contentHeightMm,
  });
}

export { loadWhatsappConfig };
