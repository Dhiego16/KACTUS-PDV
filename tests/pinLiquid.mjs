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


// Bolha fiel ao vídeo (02/01/2027): círculo grande de vidro com anel
// no centro, confere sozinho ao completar, verde no acerto, vermelho
// no erro e volta para digitar limpo. Só celular; PC intacto.
assert.match(app, /pinPhase !== 'typing' \? ` bubble \$\{pinPhase\}`/, 'bolha nos estados de conferência');
assert.match(app, /className="pin-bubble"/, 'círculo de vidro da bolha');
assert.match(app, /pinPhase === 'checking' && <span className="pin-spinner" \/>/, 'anel de carregamento no centro');
assert.match(app, /matchMedia\('\(max-width: 820px\)'\)/, 'conferência automática só no celular');
assert.match(app, /pin\.length < 6 \|\| !username\.trim\(\)/, 'automático só com PIN completo e usuário');
assert.match(app, /setTimeout\(\(\) => \{ void login\(\); \}, 700\)/, 'confere sozinho após pausa curta, sem tocar Entrar');
assert.match(app, /pinAutoTriedRef\.current ===/, 'não repete sozinho o mesmo PIN mantido em erro de internet/limite');
assert.match(app, /async function pinOk\(\) \{ setPinPhase\('ok'\)/, 'verde quando a senha está certa');
assert.match(app, /function pinFail\(clear: boolean\) \{\s*setPinPhase\('error'\)/, 'vermelho quando errada');
assert.match(app, /if \(clear\) \{ setPin\(''\);[\s\S]{0,120}setPinPhase\('typing'\)/, 'erro limpa e volta para digitar');
assert.match(app, /pinFail\(res\.status !== 503 && res\.status !== 429\)/, 'só senha errada limpa; indisponível/limite mantém');
assert.match(app, /readOnly=\{pinPhase !== 'typing'\}/, 'não digita durante a conferência');
assert.match(mobile, /\.pin-bubble \{[^}]*width: 188px; height: 188px; border-radius: 50%/, 'círculo grande igual ao vídeo');
assert.match(mobile, /\.pin-bubble \{[^}]*border: 1px solid rgba\(210, 232, 255/, 'borda fina clara do vidro');
assert.match(mobile, /\.pin-spinner \{[^}]*width: 92px; height: 92px/, 'anel grande no centro');
assert.match(mobile, /\.pin-liquid\.bubble \{ height: 204px; \}/, 'área cresce para caber a bolha');
assert.match(mobile, /\.pin-liquid\.bubble\.ok \.pin-bubble \{[^}]*46, 204, 113/, 'detalhe verde no acerto');
assert.match(mobile, /\.pin-liquid\.bubble\.error \.pin-bubble \{[^}]*255, 77, 77/, 'detalhe vermelho no erro');
assert.match(base, /\.pin-bubble \{ display: none; \}/, 'PC sem bolha, campo como sempre');
// Bug 02/01/2027: verde preso ao sair. Entrar, sair (inclusive
// encerrar sessões, que chama logout), trocar senha obrigatória e
// cancelar/expirar QR voltam ao login com caixinhas limpas.
assert.match(app, /function resetPinBubble\(\) \{\s*setPin\(''\);\s*setPinPhase\('typing'\);\s*setPinFocused\(false\);\s*pinAutoTriedRef\.current = '';/, 'reset zera PIN, fase, foco e guarda automática');
assert.match(app, /function enterApp\([^)]*\) \{\s*resetPinBubble\(\);/, 'entrar verde já zera a bolha');
assert.match(app, /function logout\(\) \{[\s\S]*?setUser\(null\);\s*setUsername\(''\);\s*resetPinBubble\(\);/, 'sair volta com caixinhas vazias, sem verde preso');
assert.match(app, /onOwnerSessionsRevoked=\{logout\}/, 'encerrar sessões usa o mesmo sair zerado');
assert.match(app, /setMustChange\(null\);\s*resetPinBubble\(\);/, 'troca obrigatória volta limpa ao login');
assert.match(app, /setApprovalQr\(null\); resetPinBubble\(\); setLoginError\(''\); \}\}>Cancelar/, 'cancelar QR volta limpo');
assert.match(app, /setApprovalQr\(null\);\s*resetPinBubble\(\);\s*setLoginError\(err instanceof Error/, 'QR expirado volta limpo');
console.log('pinLiquid ok');
