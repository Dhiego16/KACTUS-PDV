import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(src, /tab === 'loja' && isAdmin/);
assert.match(src, /Baixar instalador para Windows/);
assert.ok(src.includes('https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.6/KactusLocal-Setup-1.0.6.exe'));
assert.ok(!src.includes('drive.google'), 'instalador não usa mais o Drive');
const casca = JSON.parse(readFileSync('public/programa/casca.json', 'utf8'));
assert.equal(casca.arquivo, 'https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.6/KactusLocal-Setup-1.0.6.exe');
assert.equal(casca.sha256, 'be9bb496ed32cb0f72231e33bd5c62eaa21cbf6c2a14480b87f2c6217339e211');
assert.ok(casca.assinatura, 'casca.json assinado');
assert.match(src, /sem janela preta e sem precisar do PWA no PC/);
console.log('installerLink ok');
