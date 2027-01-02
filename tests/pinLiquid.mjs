// PIN liquid glass só no celular, tema escuro (02/01/2027, opção 1
// aprovada pelo Dhiego; claro descartado e PC intacto). Seis
// caixinhas de vidro na paleta do PDV sobre o campo real de senha:
// preenchidas se fundem, a próxima acende com cursor e, ao completar
// 6, viram uma peça só. PIN maior que 6 expande, sem travar.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = fs.readFileSync('src/App.tsx', 'utf8');
const css = fs.readFileSync('src/index.css', 'utf8');

// Campo real continua: teclado do aparelho, autocomplete e login
// sem mudança de regra (trava/Face ID são do servidor/fluxo atual).
assert.match(app, /className=\{`pin-liquid\$\{pin\.length >= 6 \? ' complete' : ''\}`\}/, 'completo aos 6');
assert.match(app, /Math\.max\(6, pin\.length\)/, 'mínimo 6 caixinhas e expande se o PIN for maior');
assert.match(app, /i < pin\.length \? ' full'/, 'preenchida ganha vidro azul');
assert.match(app, /i < pin\.length - 1 \? ' bridge'/, 'preenchidas se fundem com ponte');
assert.match(app, /pinFocused && i === pin\.length && pin\.length < 6 \? ' active'/, 'próxima acende com cursor');
assert.match(app, /type="password"[\s\S]{0,300}autoComplete="current-password"/, 'campo real de senha mantido');
assert.match(app, /onFocus=\{\(\) => setPinFocused\(true\)\}/, 'cursor só com campo focado');

// PC intacto: fora do breakpoint do celular, caixinhas escondidas.
const base = css.split('@media screen and (max-width: 820px)')[0];
assert.match(base, /\.pin-boxes \{ display: none; \}/, 'PC sem caixinhas, campo como sempre');
assert.doesNotMatch(base, /\.pin-liquid input \{[^}]*opacity: 0/, 'PC não esconde o campo');

// Celular: vidro na paleta do PDV, campo transparente por cima.
const mobile = css.slice(css.indexOf('PIN liquid glass no celular'));
assert.match(mobile, /\.pin-liquid input \{[^}]*opacity: 0/, 'campo real transparente sobre as caixinhas');
assert.match(mobile, /\.pin-boxes \{[^}]*display: flex/, 'caixinhas aparecem no celular');
assert.match(mobile, /rgba\(59, 140, 224/, 'azul do PDV no vidro');
assert.match(mobile, /\.pin-box\.bridge::after/, 'ponte de vidro entre preenchidas');
assert.match(mobile, /\.pin-box\.active::before/, 'cursor na próxima caixinha');
assert.match(mobile, /\.pin-liquid\.complete \.pin-boxes \{ --pin-gap: 3px; \}/, 'completo vira peça só');
assert.match(mobile, /prefers-reduced-motion/, 'respeita reduzir movimento');

console.log('pinLiquid ok');
