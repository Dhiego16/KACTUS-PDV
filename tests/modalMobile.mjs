// Regressão do bug filmado em 28/12/2026: no iPhone o modal ficava
// translúcido (fundo rgba + backdrop-filter) e a tela de trás vazava
// ao rolar o formulário; o popup de confirmação herdava a altura de
// tela cheia do modal comum. No celular modal tem que ser opaco,
// rolar só por dentro e esconder a barrinha inferior.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const css = readFileSync('src/index.css', 'utf8');
const mobile = css.slice(css.indexOf('@media screen and (max-width: 820px)'));
assert.ok(mobile.length > 0, 'breakpoint mobile existe');

// Modal comum: fundo sólido, sem vidro, rolagem interna
const modal = mobile.match(/\.modal, \.modal\.wide \{([^}]*)\}/)[1];
assert.match(modal, /background: #121c2b;/);
assert.match(modal, /backdrop-filter: none;/);
assert.match(modal, /overflow-y: auto;/);
assert.doesNotMatch(modal, /rgba\(/);

// Backdrop não rola e a tela de trás trava; barrinha some
assert.match(mobile, /\.modal-backdrop \{[^}]*overflow: hidden;/);
assert.match(mobile, /body:has\(\.modal-backdrop\) \{ overflow: hidden; \}/);
assert.match(mobile, /body:has\(\.modal-backdrop\) \.bottom-nav/);

// Rodapé de ações sólido (não herda transparência)
const actions = mobile.match(/\.modal \.actions \{([^}]*)\}/)[1];
assert.match(actions, /background: #121c2b;/);
assert.doesNotMatch(actions, /background: inherit/);

// Popup de confirmação: opaco e sem altura de tela cheia
const popup = mobile.match(/\.modal\.popup \{([^}]*)\}/)[1];
assert.match(popup, /background: #121c2b;/);
assert.match(popup, /min-height: 0;/);
assert.match(popup, /backdrop-filter: none;/);
assert.doesNotMatch(popup, /rgba\(/);

console.log('modalMobile: ok');
