import fs from 'node:fs';
import { PNG } from 'pngjs';
const R='assets-src/packs/ninja-adventure-full/';
const f=process.argv[2];
const p=PNG.sync.read(fs.readFileSync(R+f));
console.log(f,p.width+'x'+p.height, 'tiles', p.width/16+'x'+p.height/16);
let hdr='   ';
for(let tx=0;tx<p.width/16;tx++) hdr+= (tx%10);
console.log(hdr);
for(let ty=0;ty<Math.floor(p.height/16);ty++){
  let s='';
  for(let tx=0;tx<p.width/16;tx++){
    let o=0;
    for(let y=0;y<16;y++)for(let x=0;x<16;x++){const i=((ty*16+y)*p.width+tx*16+x)*4;if(p.data[i+3]>0)o++;}
    s += o===0?'.':o===256?'#':(o>128?'o':'-');
  }
  console.log(String(ty).padStart(2)+' '+s);
}
