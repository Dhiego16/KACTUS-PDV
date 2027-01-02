// Sem consulta pública de status da OS (pedido do Dhiego em
// 02/01/2027): cliente recebe informação só pelo WhatsApp da loja.
// Nem tela, nem rota /api/status, nem RPC no banco.
import assert from 'node:assert/strict';
import fs from 'node:fs';

assert.equal(fs.existsSync('src/components/StatusLookup.tsx'), false, 'tela pública removida');
assert.equal(fs.existsSync('api/status.ts'), false, 'endpoint público removido');

const app = fs.readFileSync('src/App.tsx', 'utf8');
assert.doesNotMatch(app, /StatusLookup|showLookup|Consultar o status do meu aparelho/);

const edge = fs.readFileSync('supabase/functions/pdv-api/index.ts', 'utf8');
assert.doesNotMatch(edge, /'status':/, 'rota status fora da Edge Function');

const mig = fs.readFileSync(
  'supabase/migrations/20270102000008_sem_consulta_publica.sql', 'utf8',
);
assert.match(mig, /drop function if exists public\.public_order_status\(int, text, text\)/);

// Nenhum botão/QR/texto apontando para a consulta na OS impressa.
for (const f of ['src/components/PrintDoc.tsx', 'src/components/Orders.tsx']) {
  assert.doesNotMatch(
    fs.readFileSync(f, 'utf8'),
    /consultar o status|consulta pública|api\/status/i,
    f,
  );
}

console.log('semConsultaPublica ok');
