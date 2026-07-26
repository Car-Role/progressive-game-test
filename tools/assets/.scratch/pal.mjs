import fs from 'node:fs';
import { PNG } from 'pngjs';
const p = PNG.sync.read(fs.readFileSync('assets-src/packs/ninja-adventure-full/Palette.png'));
console.log('palette', p.width, p.height);
for (let y = 0; y < p.height; y++) {
  const row = [];
  for (let x = 0; x < p.width; x++) {
    const i = (y * p.width + x) * 4;
    row.push(p.data[i+3] === 0 ? '--------' : [p.data[i],p.data[i+1],p.data[i+2]].map(v=>v.toString(16).padStart(2,'0')).join(''));
  }
  console.log('R'+y, row.join(' '));
}
