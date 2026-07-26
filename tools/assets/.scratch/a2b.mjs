import fs from 'node:fs';
import { PNG } from 'pngjs';
const R='assets-src/packs/ninja-adventure-full/';
const p=PNG.sync.read(fs.readFileSync(R+'Backgrounds/Tilesets/TilesetField.png'));
const B=Number(process.argv[2]||2), oy=B*3*16;
const map=new Map(); const chars='#*+=~-:.oO0123456789abcdef';
for(let y=0;y<48;y++){
  let s='';
  for(let x=0;x<80;x++){
    const i=((oy+y)*p.width+x)*4;
    const k=p.data[i+3]===0?'_':[p.data[i],p.data[i+1],p.data[i+2]].join(',');
    if(!map.has(k)) map.set(k, k==='_'?' ':chars[map.size]);
    s+=map.get(k);
  }
  console.log(String(y).padStart(2),s);
}
console.log([...map.entries()].map(([k,v])=>`${v}=${k}`).join('  '));
