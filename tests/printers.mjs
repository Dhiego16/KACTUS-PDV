// Impressoras padrão da loja (pedido do Dhiego em 29/12/2026, desenho
// aprovado): Dono designa uma vez, OS sempre na A4 e cupom sempre na
// térmica, para atendente e técnico, sem escolher na hora. Quem imprime
// direto é o programinha do PC; sem ele, reserva manual pelo navegador.
// Roda com: node tests/printers.mjs
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const out = join(tmpdir(), 'kactus-printers-test.mjs');
buildSync({ entryPoints: ['src/printers.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const pr = await import(out + '?v=' + Date.now());

const settings = { printerOs: 'EPSON L3250', printerCupom: 'POS-80' };
// Roteamento: OS→A4 designada, cupom→térmica designada. Nunca cruza.
assert.equal(pr.designatedPrinter(settings, 'os'), 'EPSON L3250');
assert.equal(pr.designatedPrinter(settings, 'cupom'), 'POS-80');
assert.equal(pr.designatedPrinter({}, 'os'), '', 'sem designação, manual');
assert.equal(pr.designatedPrinter({ printerOs: '  ' }, 'os'), '');

// Automático só com designação + chave do programinha + ligado neste PC.
const cfg = { ativo: true, endereco: 'http://127.0.0.1:3333', chave: 'x' };
assert.equal(pr.canAutoPrint(settings, 'os', cfg, true), true);
assert.equal(pr.canAutoPrint(settings, 'cupom', cfg, true), true);
assert.equal(pr.canAutoPrint(settings, 'os', cfg, false), false, 'desligado neste aparelho: manual');
assert.equal(pr.canAutoPrint(settings, 'os', { ...cfg, chave: '' }, true), false, 'sem chave: manual');
assert.equal(pr.canAutoPrint({}, 'os', cfg, true), false, 'sem designada: manual');

// Documento para o programinha: mesmo conteúdo, @page do formato.
const osHtml = pr.buildPrintHtml({
  format: 'a4', title: 'Imprimir OS #10518', css: '.print-area{}',
  areaHtml: '<div class="print-area a4"><div class="os-via">Via do cliente</div><div class="os-via">Via da loja</div></div>',
});
assert.match(osHtml, /@page \{ size: A4 portrait; margin: 10mm; \}/);
assert.match(osHtml, /Via do cliente/);
assert.match(osHtml, /Via da loja/);
// Sem moldura escura: o CSS do app tem tema escuro (color-scheme:
// dark) e, sem forçar claro no documento do programinha, o navegador
// pinta a margem da folha de escuro (foto do Dhiego em 30/12/2026).
assert.match(osHtml, /:root \{ color-scheme: light; \}/, 'documento impresso em esquema claro');
assert.match(osHtml, /html, body \{ background: #fff !important; margin: 0; \}/, 'fundo branco forçado');
const indexCss = readFileSync('src/index.css', 'utf8');
assert.match(indexCss, /@media print \{[\s\S]*?:root \{ color-scheme: light; \}/, 'impressão manual também sem moldura');

const cupomHtml = pr.buildPrintHtml({
  format: 'thermal-80', title: 'Imprimir cupom #5001', css: '',
  areaHtml: '<div class="print-area thermal-80">CUPOM</div>', contentHeightMm: 82,
});
assert.match(cupomHtml, /@page \{ size: 80mm 86mm; margin: 0; \}/, 'altura medida, sem cuspir papel em branco');

// Página de teste diz qual impressora é, para conferir a designação.
assert.match(pr.testPageHtml('os', 'EPSON L3250', "Kactu's"), /TESTE — IMPRESSORA DA OS \(A4\)/);
assert.match(pr.testPageHtml('cupom', 'POS-80', "Kactu's"), /POS-80/);

// Tela: configuração do Dono com lista real, teste e automático;
// modal com faixa verde, imprimir de novo e reserva manual.
const notif = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(notif, /Impressoras da loja/);
assert.match(notif, /Impressora da OS \(A4\)/);
assert.match(notif, /Impressora do cupom \(térmica\)/);
assert.match(notif, /Buscar impressoras neste PC/);
assert.match(notif, /Testar impressora da OS/);
assert.match(notif, /Testar impressora do cupom/);
assert.match(notif, /Imprimir automático neste PC/);
assert.match(notif, /Salvar impressoras/);
assert.match(notif, /printerOs = printerOs\.trim\(\)/);
assert.match(notif, /printerCupom = printerCupom\.trim\(\)/);

const printDoc = readFileSync('src/components/PrintDoc.tsx', 'utf8');
assert.match(printDoc, /print-auto-banner/);
assert.match(printDoc, /sem escolher impressora/);
assert.match(printDoc, /Imprimir de novo/);
assert.match(printDoc, /Imprimir pelo navegador \(manual\)/);
assert.match(printDoc, /window\.print\(\)/, 'reserva manual continua');

for (const [arquivo, kind] of [
  ['src/components/Orders.tsx', 'kind="os"'],
  ['src/components/Pos.tsx', 'kind="cupom"'],
  ['src/components/Dashboard.tsx', 'kind="cupom"'],
]) {
  assert.match(readFileSync(arquivo, 'utf8'), new RegExp(kind.replace('"', '\\"')), arquivo);
}

console.log('printers: ok');
