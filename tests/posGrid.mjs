// Grade de produtos do PDV limpa por padrão (29/12/2026): sem
// digitar e sem clicar, nenhum produto aparece; digitando, só os
// parecidos; "Ver produtos" abre a grade em levas; bipar código
// exato continua achando o produto para o carrinho.
import { buildSync } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

mkdirSync(tmpdir(), { recursive: true });
const out = join(tmpdir(), 'kactus-pos-grid-test.mjs');
buildSync({ entryPoints: ['src/productSearch.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const ps = await import(out + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };

// 124 produtos, como na foto do Dhiego depois do SHOficina.
const base = [
  ['CHIP DA CLARO COM RECARGA', 22], ['CHIP DA TIM', 14],
  ['CHIP DA VIVO', 14], ['CHIP DA VIVO COM RECARGA', 22],
  ['CHIP DA TIM COM RECARGA', 22], ['CARTAO DE MEMORIA 8 GIGAS', 38],
  ['PELÍCULA 3D', 25],
];
const products = Array.from({ length: 124 }, (_, i) => {
  const b = base[i % base.length];
  return {
    id: `p${i}`, name: i < base.length ? b[0] : `${b[0]} ${i}`,
    price: b[1], cost: 5, stock: 10, category: 'peca',
    barcode: `7890000000${String(i).padStart(3, '0')}`,
  };
});

t('sem digitar e sem clicar: grade limpa, nenhum produto', () => {
  const v = ps.posGridView(products, '', false, ps.POS_PAGE_SIZE);
  assert.equal(v.mode, 'clean');
  assert.deepEqual(v.items, []);
  assert.equal(v.total, 124);
  assert.equal(v.hasMore, false);
  // Espaço sozinho também é tela limpa.
  assert.equal(ps.posGridView(products, '   ', false, ps.POS_PAGE_SIZE).mode, 'clean');
});

t('digitando aparece só parecido, sem acento nem caixa', () => {
  const v = ps.posGridView(products, 'pelicula', false, ps.POS_PAGE_SIZE);
  assert.equal(v.mode, 'search');
  assert.ok(v.matched > 0 && v.matched < 124);
  assert.ok(v.items.every((p) => p.name.includes('PELÍCULA')));
  const tim = ps.searchProducts(products, 'chip tim recarga');
  assert.ok(tim.length > 0 && tim.every((p) => p.name.startsWith('CHIP DA TIM COM RECARGA')));
  assert.deepEqual(ps.searchProducts(products, 'xyz inexistente'), []);
  const none = ps.posGridView(products, 'xyz inexistente', false, ps.POS_PAGE_SIZE);
  assert.equal(none.matched, 0);
  assert.deepEqual(none.items, []);
});

t('busca grande vem em levas, com Mostrar mais', () => {
  const first = ps.posGridView(products, 'chip', false, ps.POS_PAGE_SIZE);
  assert.equal(first.items.length, ps.POS_PAGE_SIZE);
  assert.ok(first.matched > ps.POS_PAGE_SIZE);
  assert.equal(first.hasMore, true);
  const all = ps.posGridView(products, 'chip', false, first.matched);
  assert.equal(all.items.length, first.matched);
  assert.equal(all.hasMore, false);
});

t('clicar em Ver produtos abre a grade em levas; fechar volta ao limpo', () => {
  const open = ps.posGridView(products, '', true, ps.POS_PAGE_SIZE);
  assert.equal(open.mode, 'all');
  assert.equal(open.items.length, ps.POS_PAGE_SIZE);
  assert.equal(open.total, 124);
  assert.equal(open.hasMore, true);
  const full = ps.posGridView(products, '', true, 124);
  assert.equal(full.items.length, 124);
  assert.equal(full.hasMore, false);
  const closed = ps.posGridView(products, '', false, ps.POS_PAGE_SIZE);
  assert.deepEqual(closed.items, []);
});

t('bipar código exato acha o produto; nome único também; resto não adiciona', () => {
  assert.equal(ps.resolvePosEnter(products, '7890000000005').id, 'p5');
  assert.equal(ps.resolvePosEnter(products, ' 7890000000005 ').id, 'p5');
  const one = [{ id: 'a', name: 'CABO USB', barcode: '111' }, { id: 'b', name: 'FONTE', barcode: '222' }];
  assert.equal(ps.resolvePosEnter(one, 'cabo').id, 'a');
  assert.equal(ps.resolvePosEnter(products, 'chip'), undefined); // muitos parecidos
  assert.equal(ps.resolvePosEnter(products, '7899999999999'), undefined); // código sem cadastro
  assert.equal(ps.resolvePosEnter(products, ''), undefined);
});

t('tela do PDV usa a grade limpa (sem despejar produto por padrão)', () => {
  const pos = readFileSync('src/components/Pos.tsx', 'utf8');
  assert.match(pos, /posGridView\(visibleProducts, search, showAll, shown\)/);
  assert.match(pos, /Ver produtos/);
  assert.match(pos, /Esconder produtos/);
  assert.match(pos, /Mostrar mais/);
  assert.match(pos, /Nenhum produto encontrado para/);
  assert.match(pos, /resolvePosEnter\(visibleProducts, code\)/);
  // Atalhos do PC intactos.
  assert.match(pos, /e\.key === '\/'/);
  assert.match(pos, /Ctrl.*Enter|ctrlKey.*Enter/);
});

console.log(`posGrid: ${n} testes ok`);
