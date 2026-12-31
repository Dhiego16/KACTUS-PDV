// Regressão da conferência visual de 31/12/2026 na aba Notas
// fiscais: botões colados (.actions fora de modal sem CSS), chave de
// acesso estourando a largura no celular, grades truncando campos em
// largura média, cartão aberto atrás do cabeçalho fixo e barra
// inferior sobre o fim dos cartões.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const css = readFileSync('src/index.css', 'utf8');
const tab = readFileSync('src/components/NfseTab.tsx', 'utf8');
const panel = readFileSync('src/components/NfsePanel.tsx', 'utf8');

// Classes de escopo presentes na aba, nos cartões e no painel da nota
assert.match(tab, /className="nfse-tab"/);
assert.match(tab, /panel nfse-card/);
assert.match(panel, /panel nfse-panel/);
assert.match(tab, /className="nfse-key"/);
assert.match(panel, /className="nfse-key"/);

// Chave de acesso quebra em qualquer largura, sem estouro horizontal
assert.match(css, /\.nfse-key \{ overflow-wrap: anywhere; word-break: break-all; \}/);

// Grades sem min-content estourando a coluna
assert.match(css, /\.nfse-tab \.grid-3, \.nfse-panel \.grid-3 \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/);
assert.match(css, /@media screen and \(max-width: 1100px\) \{\s*\.nfse-tab \.grid-3, \.nfse-panel \.grid-3 \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
assert.match(css, /\.nfse-panel \.grid-2, \.nfse-panel \.grid-3 \{ grid-template-columns: minmax\(0, 1fr\); \}/);

// Botões da aba/painel com respiro e quebra de texto
assert.match(css, /\.nfse-tab \.actions, \.nfse-panel \.actions \{\s*display: flex; flex-wrap: wrap; gap: 10px;/);
assert.match(css, /\.nfse-tab \.actions \.btn, \.nfse-panel \.actions \.btn \{\s*max-width: 100%; white-space: normal;/);

// Rolar para a nota aberta sem esconder atrás do cabeçalho fixo
assert.match(css, /\.nfse-card \{ scroll-margin-top: 96px; \}/);

// Barra inferior não cobre o fim do conteúdo no celular
assert.match(css, /\.main \{ padding: 16px 12px calc\(132px \+ env\(safe-area-inset-bottom\)\); \}/);

// Cabeçalho: nome ao lado da logo quebra sem sobrepor
assert.match(css, /\.sidebar \.brand \.who \{[^}]*min-width: 0; overflow-wrap: break-word; \}/);

// Rótulos curtos do select de retenção (não truncam no campo)
assert.match(panel, /Retido pelo tomador \(CNPJ\)/);
assert.match(panel, /Não retido \(CPF\/sem documento\)/);

console.log('nfseResponsive: ok');
