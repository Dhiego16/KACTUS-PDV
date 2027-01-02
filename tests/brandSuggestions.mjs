// Sugestões de marca enquanto digita (02/01/2027): "SA" mostra
// Samsung, "A" mostra Apple, marcas já usadas entram sem
// duplicar nem bagunçar maiúsculas, campo continua livre.
// Roda com: node tests/brandSuggestions.mjs
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const outDir = join(tmpdir(), 'kactus-brand-suggestions-test');
mkdirSync(outDir, { recursive: true });
buildSync({
  entryPoints: ['src/brandSuggestions.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outdir: outDir,
});
const bs = await import(join(outDir, 'brandSuggestions.js') + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

t('"SA" sugere Samsung primeiro', () => {
  assert.equal(bs.suggestBrands('SA', [])[0], 'Samsung');
  assert.equal(bs.suggestBrands('sa', [])[0], 'Samsung');
});

t('"A" sugere Apple primeiro', () => {
  assert.equal(bs.suggestBrands('A', [])[0], 'Apple');
});

t('sem acento/caixa: "sá" e "lg" acham Samsung e LG', () => {
  assert.equal(bs.suggestBrands('sá', [])[0], 'Samsung');
  assert.equal(bs.suggestBrands('l', [])[0], 'LG');
});

t('marca já completa não volta como sugestão', () => {
  assert.ok(!bs.suggestBrands('Samsung', []).includes('Samsung'));
  assert.ok(!bs.suggestBrands('samsung', []).includes('Samsung'));
});

t('marcas usadas entram, sem duplicar nem bagunçar maiúsculas', () => {
  const used = ['samsung', 'SAMSUNG', 'Samsung', 'MarcaDaLoja', 'marcadaloja', 'MarcaDaLoja'];
  const all = bs.collectBrands(used);
  assert.equal(all.filter((x) => x.brand === 'Samsung').length, 1);
  assert.equal(all.find((x) => x.brand === 'Samsung').uses, 3);
  assert.equal(all.filter((x) => bs.normalizeBrand(x.brand) === 'marcadaloja').length, 1);
  assert.equal(all.find((x) => bs.normalizeBrand(x.brand) === 'marcadaloja').brand, 'MarcaDaLoja');
  assert.equal(bs.suggestBrands('marca', used)[0], 'MarcaDaLoja');
});

t('mais usada vem primeiro entre as que começam igual', () => {
  const used = ['Asus', 'Asus', 'Asus', 'Apple'];
  assert.equal(bs.suggestBrands('A', used)[0], 'Asus');
});

t('sem texto, mostra as mais usadas da loja', () => {
  const used = ['Xiaomi', 'Xiaomi', 'Samsung'];
  assert.deepEqual(bs.suggestBrands('', used), ['Xiaomi', 'Samsung']);
  assert.deepEqual(bs.suggestBrands('', []), []);
});

t('quem contém aparece depois de quem começa', () => {
  const s = bs.suggestBrands('oto', []);
  assert.equal(s[0], 'Motorola');
});

t('limite de sugestões respeitado', () => {
  assert.ok(bs.suggestBrands('a', [], 3).length <= 3);
});

t('Enter direto completa a primeira sugestão, sem seta antes', () => {
  // Digitou "SA", apertou Enter: vira Samsung. "A" + Enter: Apple.
  assert.equal(bs.brandEnterPick('SA', bs.suggestBrands('SA', []), -1), 'Samsung');
  assert.equal(bs.brandEnterPick('A', bs.suggestBrands('A', []), -1), 'Apple');
});

t('Enter depois das setas completa a destacada', () => {
  const s = bs.suggestBrands('A', []);
  assert.ok(s.length > 1);
  assert.equal(bs.brandEnterPick('A', s, 1), s[1]);
});

t('Enter sem sugestão ou com campo vazio não completa nada', () => {
  assert.equal(bs.brandEnterPick('xyz', [], -1), null);
  assert.equal(bs.brandEnterPick('', bs.suggestBrands('', ['Xiaomi']), -1), null);
  // Campo vazio, mas navegou com a seta: completa a destacada.
  assert.equal(bs.brandEnterPick('', ['Xiaomi', 'Samsung'], 1), 'Samsung');
});

t('campo de marca com sugestões nos dois lugares', () => {
  const ds = readFileSync('src/components/DeviceSales.tsx', 'utf8');
  const os = readFileSync('src/components/Orders.tsx', 'utf8');
  assert.ok(ds.includes('<BrandInput value={brand}'));
  assert.ok(os.includes('<BrandInput value={brand}'));
  const input = readFileSync('src/components/BrandInput.tsx', 'utf8');
  assert.ok(input.includes('ArrowDown') && input.includes('ArrowUp'));
  assert.ok(input.includes("'Enter'") && input.includes("'Escape'"));
  // Enter usa a regra do autopreenchimento e nunca salva o formulário.
  assert.ok(input.includes('brandEnterPick(value, suggestions, highlight)'));
});

console.log(`\n${n} testes de sugestões de marca passaram.`);
