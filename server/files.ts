import sharp from 'sharp';
import multer from 'multer';
import {z} from 'zod';
import {writeFileSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {id,now,run,dataDir} from './db.js';
import {annotationSchema} from './validation.js';
export const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:8*1024*1024,files:6,fields:20,fieldSize:100000},fileFilter:(_req,file,cb)=>{if(['image/jpeg','image/png','image/webp','application/pdf'].includes(file.mimetype))cb(null,true);else cb(Object.assign(new Error('Only JPEG, PNG, WebP and PDF files are supported.'),{status:400}));}}).array('files',6);
export async function validateFiles(files:Express.Multer.File[],annotations:any,imagesOnly=false){
 const parsed=z.array(z.array(annotationSchema).max(100)).max(6).parse(annotations||[]);
 for(const [i,f] of files.entries()){
  const b=f.buffer;const ok=(f.mimetype==='image/png'&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))||(f.mimetype==='image/jpeg'&&b[0]===255&&b[1]===216&&b[2]===255)||(f.mimetype==='image/webp'&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')||(!imagesOnly&&f.mimetype==='application/pdf'&&b.toString('ascii',0,5)==='%PDF-');
  if(ok && f.mimetype.startsWith('image/')){try{await sharp(b,{limitInputPixels:40000000,failOn:'error'}).rotate().resize(1,1).png().toBuffer();}catch{throw Object.assign(new Error('Image cannot be decoded or exceeds the 40 megapixel limit.'),{status:400});}}
  if(!ok)throw Object.assign(new Error('Invalid attachment content. Upload a valid JPEG, PNG, WebP'+(imagesOnly?' image.':' image or PDF.')),{status:400});
  if(!f.mimetype.startsWith('image/')&&parsed[i]?.length)throw new Error('Only images can have annotations.');
 }
 return parsed;
}
export function saveFiles(cid:string,uid:string,files:Express.Multer.File[],annotations:any[][],written:string[]){return files.map((f,i)=>{const fid=id();const filename=id();const target=path.join(dataDir,'uploads',filename);writeFileSync(target,f.buffer,{flag:'wx'});written.push(target);run('INSERT INTO complaint_images VALUES(?,?,?,?,?,?,?)',fid,cid,uid,filename,f.mimetype,path.basename(f.originalname).slice(0,200),now());for(const a of annotations[i]||[])run('INSERT INTO image_annotations VALUES(?,?,?,?,?,?,?,?)',id(),fid,a.kind,a.x,a.y,a.x2??null,a.y2??null,a.note);return fid;});}
export function cleanup(paths:string[]){for(const p of paths)try{unlinkSync(p);}catch{}}


