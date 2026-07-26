import fs from 'node:fs';
import { PNG } from 'pngjs';
const R='assets-src/packs/ninja-adventure-full/';
function rd(f){return PNG.sync.read(fs.readFileSync(R+f));}
const f=rd('Backgrounds/Tilesets/TilesetField.png');
console.log('Field',f.width,f.height);
// block centers: block b at rows b*3..b*3+2, cols 0..4; center tile = (1,1) of ring
for(let b=0;b<5;b++){
  const tx=1,ty=b*3+1;
  const x=tx*16+8,y=ty*16+8;const i=(y*f.width+x)*4;
  console.log('block',b,'center',[f.data[i],f.data[i+1],f.data[i+2]].map(v=>v.toString(16).padStart(2,'0')).join(''));
}
for (const n of ['TilesetWater.png','TilesetRelief.png','TilesetNature.png','TilesetDesert.png','TilesetDungeon.png','TilesetFloor.png']) {
  const p=rd('Backgrounds/Tilesets/'+n); console.log(n,p.width,p.height,'W%16='+(p.width%16),'H%16='+(p.height%16));
}
// water block centers (12-wide blocks, 448 wide -> 448/16=28 tiles; 4 variants of 12? )
const w=rd('Backgrounds/Tilesets/TilesetWater.png');
console.log('water tiles',w.width/16,'x',w.height/16);
