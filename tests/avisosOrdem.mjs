// Ordem da lista de Avisos (pedido do Dhiego em 01/01/2027): do mais
// recente para o mais antigo, pendentes/enviados/descartados juntos.
// Aviso sem data válida vai para o fim sem sumir nem quebrar a lista.
import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const out = join(tmpdir(), 'kactus-avisos-ordem-test.mjs');
buildSync({ entryPoints: ['src/noticesOrder.ts'], bundle: true, format: 'esm', platform: 'node', outfile: out });
const { ordenarAvisosPorData } = await import(out + '?v=' + Date.now());

let n = 0;
const t = (name, fn) => { n += 1; fn(); console.log(`ok ${n} — ${name}`); };
const aviso = (id, createdAt, status = 'pendente') => ({ id, createdAt, status });

t('mais recente primeiro, misturando pendente/enviado/descartado', () => {
  const lista = [
    aviso('velho', '2026-12-30T10:00:00.000Z', 'enviado'),
    aviso('novo', '2027-01-01T23:00:00.000Z', 'pendente'),
    aviso('meio', '2026-12-31T15:00:00.000Z', 'descartado'),
  ];
  assert.deepEqual(ordenarAvisosPorData(lista).map((x) => x.id), ['novo', 'meio', 'velho']);
});

t('aviso sem data ou com data inválida vai para o fim e não some', () => {
  const lista = [
    aviso('sem-data', ''),
    aviso('com-data', '2027-01-01T10:00:00.000Z'),
    aviso('data-ruim', 'não é data'),
    aviso('antigo', '2026-12-01T10:00:00.000Z'),
  ];
  const ordenada = ordenarAvisosPorData(lista);
  assert.equal(ordenada.length, 4);
  assert.deepEqual(ordenada.map((x) => x.id), ['com-data', 'antigo', 'sem-data', 'data-ruim']);
});

t('empate de data mantém a ordem original e não mexe na lista gravada', () => {
  const lista = [
    aviso('a', '2027-01-01T10:00:00.000Z'),
    aviso('b', '2027-01-01T10:00:00.000Z'),
    aviso('c', '2027-01-01T11:00:00.000Z'),
  ];
  assert.deepEqual(ordenarAvisosPorData(lista).map((x) => x.id), ['c', 'a', 'b']);
  assert.deepEqual(lista.map((x) => x.id), ['a', 'b', 'c']);
});

t('tela de Avisos usa a ordenação na lista exibida', () => {
  const tela = readFileSync('src/components/Notifications.tsx', 'utf8');
  assert.match(tela, /ordenarAvisosPorData\(db\.notifications\)\.map/);
});

console.log(`\n${n} testes de ordem dos avisos verdes`);
