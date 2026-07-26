import fs from 'node:fs';
import { PNG } from 'pngjs';
const R='assets-src/packs/ninja-adventure-full/';
const p=PNG.sync.read(fs.readFileSync(R+'Backgrounds/Tilesets/TilesetWater.png'));
const TW=p.width/16, TH=p.height/16;
for(let ty=0;ty<TH;ty++){
  let s='';
  for(let tx=0;tx<TW;tx++){
    let opaque=0,total=0;
    for(let y=0;y<16;y++)for(let x=0;x<16;x++){const i=((ty*16+y)*p.width+tx*16+x)*4;total++;if(p.data[i+3]>0)opaque++;}
    s += opaque===0?'.':opaque===total?'#':'o';
  }
  console.log(String(ty).padStart(2),s);
}
