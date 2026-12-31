import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(src, /tab === 'loja' && isAdmin/);
assert.match(src, /Baixar instalador para Windows/);
assert.ok(src.includes('https://drive.google.com/file/d/1rHcZ5iwFvymhEq2zKF8Lnq0B6oP3RuA1/view?usp=drivesdk'));
assert.match(src, /sem janela preta e sem precisar do PWA no PC/);
console.log('installerLink ok');
