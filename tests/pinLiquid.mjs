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
assert.match(app, /pin\.length >= 6 \? ' complete'/, 'completo aos 6');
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


// Bolha ao conferir (02/01/2027): junta tudo, carregamento no centro,
// verde no acerto, vermelho no erro e volta para digitar limpo.
assert.match(app, /pinPhase !== 'typing' \? ` bubble \$\{pinPhase\}`/, 'bolha nos estados de conferência');
assert.match(app, /setPinPhase\('checking'\)/, 'carregando ao conferir');
assert.match(app, /pinPhase === 'checking' && <span className="pin-spinner" \/>/, 'carregamento no centro da bolha');
assert.match(app, /async function pinOk\(\) \{ setPinPhase\('ok'\)/, 'verde quando a senha está certa');
assert.match(app, /function pinFail\(clear: boolean\) \{\s*setPinPhase\('error'\)/, 'vermelho quando errada');
assert.match(app, /if \(clear\) setPin\(''\);[\s\S]{0,80}setPinPhase\('typing'\)/, 'erro limpa e volta para digitar');
assert.match(app, /pinFail\(res\.status !== 503 && res\.status !== 429\)/, 'só senha errada limpa; indisponível/limite mantém');
assert.match(app, /readOnly=\{pinPhase !== 'typing'\}/, 'não digita durante a conferência');
assert.match(mobile, /\.pin-liquid\.bubble \.pin-boxes \{[^}]*max-width: 132px/, 'caixinhas se juntam numa bolha');
assert.match(mobile, /\.pin-liquid\.bubble\.ok \.pin-box \{[^}]*46, 204, 113/, 'detalhe verde no acerto');
assert.match(mobile, /\.pin-liquid\.bubble\.error \.pin-box \{[^}]*255, 77, 77/, 'detalhe vermelho no erro');
assert.match(base, /\.pin-bubble-status \{ display: none; \}/, 'PC sem bolha, campo como sempre');
// Volta ao primeiro modelo (02/01/2027): sem círculo grande do vídeo
// e sem conferência automática; confere ao tocar Entrar.
assert.doesNotMatch(mobile, /\.pin-bubble \{[^}]*188px/, 'sem círculo grande do vídeo');
assert.doesNotMatch(app, /pinAutoTriedRef/, 'sem conferência automática ao completar');
// Bug 02/01/2027: verde preso ao sair. Entrar, sair (inclusive
// encerrar sessões, que chama logout), trocar senha obrigatória e
// cancelar/expirar QR voltam ao login com caixinhas limpas.
assert.match(app, /function resetPinBubble\(\) \{\s*setPin\(''\);\s*setPinPhase\('typing'\);\s*setPinFocused\(false\);\s*\}/, 'reset zera PIN, fase e foco');
assert.match(app, /function enterApp\([^)]*\) \{\s*resetPinBubble\(\);/, 'entrar verde já zera a bolha');
assert.match(app, /function logout\(\) \{[\s\S]*?setUser\(null\);\s*setUsername\(''\);\s*resetPinBubble\(\);/, 'sair volta com caixinhas vazias, sem verde preso');
assert.match(app, /onOwnerSessionsRevoked=\{logout\}/, 'encerrar sessões usa o mesmo sair zerado');
assert.match(app, /setMustChange\(null\);\s*resetPinBubble\(\);/, 'troca obrigatória volta limpa ao login');
assert.match(app, /setApprovalQr\(null\); resetPinBubble\(\); setLoginError\(''\); \}\}>Cancelar/, 'cancelar QR volta limpo');
assert.match(app, /setApprovalQr\(null\);\s*resetPinBubble\(\);\s*setLoginError\(err instanceof Error/, 'QR expirado volta limpo');
console.log('pinLiquid ok');

// Só números inteiros (02/01/2027, pedido do Dhiego): letra/símbolo
// nem entra digitando ou colando, em login, troca obrigatória,
// trocar a própria senha e Dono definindo senha da equipe.
const tech = fs.readFileSync('src/components/TechnicianSettings.tsx', 'utf8');
const notif = fs.readFileSync('src/components/Notifications.tsx', 'utf8');
const pinSrc = fs.readFileSync('src/pinPolicy.ts', 'utf8');
const pinApi = fs.readFileSync('api/_lib/pinPolicy.ts', 'utf8');
assert.match(pinSrc, /replace\(\/\\D\/g, ''\)/, 'onlyPinDigits tira tudo que não é dígito');
assert.equal(pinSrc, pinApi, 'política de PIN idêntica na tela e no servidor');
assert.match(pinApi, /!\/\^\\d\+\$\/\.test\(s\)\) return NON_NUMERIC_PIN_ERROR/, 'servidor recusa senha nova com letra');
for (const [nome, texto, qtd] of [['App', app, 4], ['TechnicianSettings', tech, 3], ['Notifications', notif, 2]]) {
  const usos = (texto.match(/onlyPinDigits\(e\.target\.value\)/g) || []).length;
  assert.equal(usos, qtd, `${nome}: ${qtd} campos de PIN só com números`);
  assert.match(texto, /inputMode="numeric"/, `${nome}: teclado numérico no celular`);
  assert.match(texto, /pattern="\[0-9\]\*"/, `${nome}: pattern só dígitos`);
}
assert.doesNotMatch(app, /setPin\(e\.target\.value\)/, 'login não aceita letra');
console.log('pinNumerico ok');
