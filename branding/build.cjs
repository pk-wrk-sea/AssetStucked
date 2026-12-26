const fs = require("node:fs");
const path = require("node:path");
const sharp = require('sharp');
(async()=>{
 const logo = fs.readFileSync(path.join(__dirname,'Signal-A.svg'));
 const sizes=[16,20,24,32,40,48,64,96,128,256];
 let offset=6+16*sizes.length;
 const header=Buffer.alloc(offset);
 header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);
 const data=[header];
 for(const [i,size] of sizes.entries()){
   const frame=await sharp(logo,{density:720}).resize(size,size).png().toBuffer();
   const j=i*16+6;
   header[j]=header[j+1]=size%256;
   header.writeUInt16LE(1,j+4);header.writeUInt16LE(32,j+6);
   header.writeUInt32LE(frame.length,j+8);header.writeUInt32LE(offset,j+12);
   data.push(frame); offset+=frame.length;
 }
 fs.writeFileSync(path.join(__dirname,'../desktop/AssetStucked.ico'),Buffer.concat(data));
 fs.writeFileSync(path.join(__dirname,'../app/signal.svg'),logo);
})().catch(e=>{console.error(e);process.exitCode=1});
