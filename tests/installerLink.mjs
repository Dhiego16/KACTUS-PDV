import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(src, /tab === 'loja' && isAdmin/);
assert.match(src, /Baixar instalador para Windows/);
assert.ok(src.includes('https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.11/KactusPDV-Setup-1.0.11.exe'));
assert.ok(!src.includes('drive.google'), 'instalador não usa mais o Drive');
const casca = JSON.parse(readFileSync('public/programa/casca.json', 'utf8'));
assert.equal(casca.arquivo, 'https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.11/KactusPDV-Setup-1.0.11.exe');
assert.equal(casca.sha256, '38ce274d27e65e9577196e325d048e658e83af483121a540457532b224336acf');
assert.ok(casca.assinatura, 'casca.json assinado');
assert.match(src, /sem janela preta e sem precisar do PWA no PC/);
console.log('installerLink ok');
