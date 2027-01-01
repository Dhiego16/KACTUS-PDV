// Skeleton nos carregamentos (pedido do Dhiego em 01/01/2027):
// troca de aba, notas fiscais, certificado, chaves do Face ID e
// pesquisa de compatibilidade mostram esqueleto no formato do
// conteúdo, sem tela vazia nem "Carregando…" solto.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };
const read = (p) => readFileSync(p, 'utf8');

t('componente Skeleton existe com variantes e acessibilidade', () => {
  const sk = read('src/components/Skeleton.tsx');
  for (const nome of ['SkeletonCards', 'SkeletonLista', 'SkeletonPainel', 'SkeletonLinhas', 'SkeletonAba']) {
    assert.match(sk, new RegExp(`export function ${nome}`));
  }
  assert.match(sk, /role="status"/);
  assert.match(sk, /aria-label="Carregando"/);
});

t('CSS do skeleton: brilho, atraso anti-piscada e reduced-motion', () => {
  const css = read('src/index.css');
  assert.match(css, /\.skeleton-wrap \{ animation: sk-in \.25s ease \.15s both; \}/);
  assert.match(css, /@keyframes sk-shine/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});

t('troca de aba usa skeleton no Suspense, sem texto solto', () => {
  const app = read('src/App.tsx');
  assert.match(app, /<Suspense fallback=\{<SkeletonAba tab=\{tab\} \/>\}>/);
  assert.doesNotMatch(app, />Carregando…</);
});

t('notas, certificado, chaves e compatibilidade com skeleton', () => {
  assert.match(read('src/components/NfseTab.tsx'), /<SkeletonLista linhas=\{4\} \/>/);
  assert.doesNotMatch(read('src/components/NfseTab.tsx'), /Carregando notas/);
  assert.match(read('src/components/NfseCertificate.tsx'), /<SkeletonLinhas linhas=\{3\} \/>/);
  assert.match(read('src/components/PasskeyOwner.tsx'), /<SkeletonLinhas linhas=\{2\} \/>/);
  assert.doesNotMatch(read('src/components/PasskeyOwner.tsx'), /Carregando chaves/);
  assert.match(read('src/components/Compatibility.tsx'), /\{researching && <SkeletonPainel linhas=\{4\} \/>\}/);
});

console.log(`\n${n} testes de skeleton verdes`);
