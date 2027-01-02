import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(src, /tab === 'loja' && isAdmin/);
assert.match(src, /Baixar instalador para Windows/);
assert.ok(src.includes('https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.10/KactusPDV-Setup-1.0.10.exe'));
assert.ok(!src.includes('drive.google'), 'instalador não usa mais o Drive');
const casca = JSON.parse(readFileSync('public/programa/casca.json', 'utf8'));
assert.equal(casca.arquivo, 'https://github.com/Dhiego16/KACTUS-PDV/releases/download/kactus-local-v1.0.10/KactusPDV-Setup-1.0.10.exe');
assert.equal(casca.sha256, '29536a125e220517902d63017b007560113fc90a8df0a67b04c5d238bb1f8554');
assert.ok(casca.assinatura, 'casca.json assinado');
assert.match(src, /sem janela preta e sem precisar do PWA no PC/);
console.log('installerLink ok');
