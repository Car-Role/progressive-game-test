import fs from 'node:fs';
import { PNG } from 'pngjs';
const R='assets-src/packs/ninja-adventure-full/';
const p=PNG.sync.read(fs.readFileSync(R+'Backgrounds/Tilesets/TilesetField.png'));
const B=2, oy=B*3;
function quad(tx,ty,qx,qy){
  const a=[];
  for(let y=0;y<8;y++)for(let x=0;x<8;x++){
    const px=tx*16+qx*8+x, py=(oy+ty)*16+qy*8+y;
    const i=(py*p.width+px)*4;
    a.push(p.data[i],p.data[i+1],p.data[i+2],p.data[i+3]);
  }
  return a.join(',');
}
const fill={};
for(const [qx,qy,n] of [[0,0,'TL'],[1,0,'TR'],[0,1,'BL'],[1,1,'BR']]) fill[n]=quad(1,1,qx,qy);
for(let ty=0;ty<3;ty++){
  for(let tx=0;tx<5;tx++){
    const diffs=[];
    let empty=true;
    for(const [qx,qy,n] of [[0,0,'TL'],[1,0,'TR'],[0,1,'BL'],[1,1,'BR']]){
      const q=quad(tx,ty,qx,qy);
      if(q!==fill[n]) diffs.push(n);
      if(!/(^|,)0,0,0,0(,|$)/.test(q)||true){}
    }
    // alpha check
    let opaque=0;
    for(let y=0;y<16;y++)for(let x=0;x<16;x++){const i=(((oy+ty)*16+y)*p.width+tx*16+x)*4;if(p.data[i+3]>0)opaque++;}
    console.log(`tile(${tx},${ty}) opaque=${opaque}/256 differsFromFill=[${diffs.join(' ')}]`);
  }
}
