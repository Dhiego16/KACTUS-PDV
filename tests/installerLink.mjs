import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(src, /tab === 'loja' && isAdmin/);
assert.match(src, /Baixar instalador para Windows/);
assert.ok(src.includes('https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.7/KactusLocal-Setup-1.0.7.exe'));
assert.ok(!src.includes('drive.google'), 'instalador não usa mais o Drive');
const casca = JSON.parse(readFileSync('public/programa/casca.json', 'utf8'));
assert.equal(casca.arquivo, 'https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.7/KactusLocal-Setup-1.0.7.exe');
assert.equal(casca.sha256, 'e920ad63a6210de93d5e42f43f860cba4cb8de51cde3bc0236eb03ef851ee246');
assert.ok(casca.assinatura, 'casca.json assinado');
assert.match(src, /sem janela preta e sem precisar do PWA no PC/);
console.log('installerLink ok');
