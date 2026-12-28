// Regressão do bug filmado em 28/12/2026: no iPhone, tocar em
// "Remover foto" dentro da Nova OS não fazia nada. O PopupHost é
// renderizado antes do conteúdo no App e o backdrop do popup tinha o
// mesmo z-index (50) do modal comum — pela ordem do DOM, a confirmação
// abria ATRÁS do modal em tela cheia. Popup tem que ficar sempre por
// cima de qualquer modal, e toque repetido não pode enfileirar outra
// confirmação da mesma foto.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const css = readFileSync('src/index.css', 'utf8');
const popupTsx = readFileSync('src/components/Popup.tsx', 'utf8');
const orderPhotos = readFileSync('src/components/OrderPhotos.tsx', 'utf8');

// Backdrop do modal comum: z-index conhecido
const modalZ = Number(css.match(/\.modal-backdrop \{[^}]*z-index: (\d+);/)[1]);

// Backdrop do popup: classe própria com z-index maior que o do modal
const popupRule = css.match(/\.modal-backdrop\.popup-backdrop \{ z-index: (\d+); \}/);
assert.ok(popupRule, 'regra .modal-backdrop.popup-backdrop existe');
assert.ok(Number(popupRule[1]) > modalZ, `popup (${popupRule[1]}) acima do modal (${modalZ})`);

// PopupHost usa a classe popup-backdrop
assert.match(popupTsx, /className="modal-backdrop popup-backdrop"/);

// Remover foto: guarda contra toque repetido enfileirando confirmação
assert.match(orderPhotos, /removingRef/);
assert.match(orderPhotos, /if \(removingRef\.current\) return;/);

console.log('popupStacking: ok');
