import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/components/Notifications.tsx', 'utf8');
assert.match(src, /tab === 'loja' && isAdmin/);
assert.match(src, /Baixar instalador para Windows/);
assert.ok(src.includes('https://drive.usercontent.google.com/download?id=1cTxBZJOjprE2DvXyJvLyRl3aw5GzYMDE&export=download&confirm=t'));
assert.ok(!src.includes('/view?usp=drivesdk'), 'link de visualização do Drive não baixa direto');
assert.match(src, /sem janela preta e sem precisar do PWA no PC/);
console.log('installerLink ok');
