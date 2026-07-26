import fs from 'node:fs';
import { PNG } from 'pngjs';
const R='assets-src/packs/ninja-adventure-full/';
const [f,X,Y,W,H]=[process.argv[2],+process.argv[3],+process.argv[4],+process.argv[5],+process.argv[6]];
const p=PNG.sync.read(fs.readFileSync(R+f));
const map=new Map(); const chars='#*+=~-:oO0123456789abcdefghij';
for(let y=Y;y<Y+H;y++){
  let s='';
  for(let x=X;x<X+W;x++){
    const i=(y*p.width+x)*4;
    const k=p.data[i+3]===0?'_':[p.data[i],p.data[i+1],p.data[i+2]].join(',');
    if(!map.has(k)) map.set(k,k==='_'?' ':chars[map.size%chars.length]);
    s+=map.get(k);
  }
  console.log(String(y).padStart(3),s);
}
