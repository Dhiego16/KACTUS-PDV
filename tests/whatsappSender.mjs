// Um enviador só do WhatsApp (29/12/2026): dois PCs com programinha e
// WhatsApps diferentes não podem mandar o mesmo aviso duas vezes.
// Roda com: node tests/whatsappSender.mjs
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const out = join(tmpdir(), 'kactus-whatsapp-sender-test.mjs');
buildSync({ entryPoints: ['src/whatsappSender.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const s = await import(out + '?v=' + Date.now());

// Portão do enviador oficial.
assert.deepEqual(s.senderGate(undefined, 'pc-loja'), { pode: true, motivo: 'sem-designacao' },
  'sem designação, loja atual não quebra');
assert.deepEqual(s.senderGate('pc-loja', 'pc-loja'), { pode: true, motivo: 'oficial' });
assert.deepEqual(s.senderGate('pc-loja', 'pc-casa'), { pode: false, motivo: 'outro-pc' },
  'segundo PC com outro WhatsApp é bloqueado');
assert.deepEqual(s.senderGate('pc-loja', null), { pode: false, motivo: 'sem-identidade' },
  'programinha antigo sem identidade não envia com oficial designado');

// Corrida de dois enviadores pelo mesmo aviso: a transação aplica
// decideClaim de forma atômica — simulando a ordem, só um ganha.
function corrida() {
  let doc = { status: 'pendente' };
  const agora = Date.now();
  const resultados = [];
  for (const pc of ['pc-loja', 'pc-casa']) {
    const d = s.decideClaim(doc, pc, agora);
    if (d.ganha) doc = { ...doc, claimBy: pc, claimUntil: d.claimUntil };
    resultados.push(d.ganha);
  }
  return resultados;
}
assert.deepEqual(corrida(), [true, false], 'na corrida, só o primeiro reivindica — aviso sai uma vez só');

// Dono da reivindicação renova; outro só assume após vencer (PC que
// morreu no meio não trava o aviso para sempre).
const agora = Date.now();
const reivindicado = { status: 'pendente', claimBy: 'pc-loja', claimUntil: new Date(agora + 60000).toISOString() };
assert.equal(s.decideClaim(reivindicado, 'pc-loja', agora).ganha, true, 'mesmo PC renova');
assert.equal(s.decideClaim(reivindicado, 'pc-casa', agora).ganha, false, 'outro PC espera');
const vencido = { status: 'pendente', claimBy: 'pc-loja', claimUntil: new Date(agora - 1000).toISOString() };
assert.equal(s.decideClaim(vencido, 'pc-casa', agora).ganha, true, 'reivindicação vencida libera');
assert.equal(s.decideClaim({ status: 'enviado' }, 'pc-loja', agora).ganha, false, 'aviso enviado nunca reivindica');
assert.equal(s.decideClaim(null, 'pc-loja', agora).ganha, false, 'aviso ainda não subiu: espera');

// Sinal de vida: online só com batimento recente.
assert.equal(s.senderOnline({ heartbeatAt: new Date(agora - 60000).toISOString() }, agora), true);
assert.equal(s.senderOnline({ heartbeatAt: new Date(agora - 13 * 60000).toISOString() }, agora), false);
assert.equal(s.senderOnline(null, agora), false);

// Fiação: App reivindica antes de enviar e bloqueia outro PC; tela do
// Dono designa e mostra; documento especial fora da lista de avisos.
const app = readFileSync('src/App.tsx', 'utf8');
assert.match(app, /senderGate\(oficialId, st\.pcId\)/);
assert.match(app, /claimNotification\(/);
assert.match(app, /registrarBloqueioWhatsapp\(/);
assert.match(app, /heartbeatWhatsappSender\(/);
const cloud = readFileSync('src/cloudFirestore.ts', 'utf8');
assert.match(cloud, /runTransaction\(fs, async \(tx\) => \{\s*\n\s*const ref = doc\(fs, 'notifications', id\);/);
const notif = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(notif, /Usar este PC como enviador oficial/);
assert.match(notif, /Enviador oficial \(um PC só\)/);
assert.match(notif, /foi bloqueado por não ser o enviador oficial/);
const sync = readFileSync('src/cloudSync.ts', 'utf8');
assert.match(sync, /__whatsapp_enviador__/);

console.log('whatsappSender: ok');
