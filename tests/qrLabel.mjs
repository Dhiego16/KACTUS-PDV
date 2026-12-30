import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
const out = join(tmpdir(), 'kactus-qr-test.mjs');
buildSync({ entryPoints: ['src/qr.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const q = await import(out + '?v=' + Date.now());
let n = 0; const t = (name, fn) => { fn(); n += 1; console.log(`ok ${n} — ${name}`); };
t('URL do QR abre o PDV pedindo login e só então a OS', () => {
  assert.equal(q.orderQrUrl('https://kactus-pdv.vercel.app/', 'abc 123'), 'https://kactus-pdv.vercel.app/?os=abc%20123');
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /initialOrderId \? 'orders' : initialTabForRole\(u\.role\)/);
});
t('matriz QR válida com os três cantos de localização', () => {
  const m = q.qrModules('https://kactus-pdv.vercel.app/?os=exemplo');
  assert.ok(m.length >= 21 && m.length === m[0].length);
  assert.equal(m[0][0], true); assert.equal(m[0][m.length - 1], true); assert.equal(m[m.length - 1][0], true);
  assert.match(q.qrSvg('https://kactus-pdv.vercel.app/?os=exemplo'), /<svg/);
});
t('etiqueta térmica sem dado sensível, botão e reimpressão', () => {
  const doc = readFileSync('src/components/PrintDoc.tsx', 'utf8');
  const label = doc.slice(doc.indexOf('qrLabel && order'), doc.indexOf("format === 'a4' && deviceSale"));
  assert.match(label, /OS #\{order\.number\}/);
  assert.doesNotMatch(label, /phone|cpf|imei|devicePassword|defect/i);
  const orders = readFileSync('src/components/Orders.tsx', 'utf8');
  assert.match(orders, /Etiqueta QR/);
  assert.match(orders, /kind="cupom"/);
});
console.log(`${n} testes etiqueta QR ok`);
