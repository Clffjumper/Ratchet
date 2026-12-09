import sharp from 'sharp';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {all,dataDir} from './db.js';
/** Longest side, in pixels, of a photo sent to the AI model. Smaller is much faster on a local model (AI_IMAGE_MAX); online providers can keep 1600. */
const maxSide=()=>Math.min(4096,Math.max(256,Number(process.env.AI_IMAGE_MAX)||1600));
// The browser orients images from EXIF; rotate() keeps model coordinates aligned.
export async function visionImages(image:any){
 const buffer=await readFile(path.join(dataDir,'uploads',image.filename));
 return visionImagesFrom(buffer,image.original_name,all('SELECT kind,x,y,x2,y2,note FROM image_annotations WHERE image_id=?',image.id));
}
/** Same rendering for an image that is not stored yet (e.g. a draft being checked before submission). */
export async function visionImagesFrom(buffer:Buffer,originalName:string,anns:{kind:string;x:number;y:number;x2?:number|null;y2?:number|null;note:string}[]){
 const image={original_name:originalName};anns=anns.map(a=>({kind:a.kind,x:a.x,y:a.y,x2:a.x2??null,y2:a.y2??null,note:a.note}));
 const {data,info}=await sharp(buffer,{limitInputPixels:40000000}).rotate().resize({width:maxSide(),height:maxSide(),fit:'inside',withoutEnlargement:true}).png().toBuffer({resolveWithObject:true});
 const w=info.width,h=info.height,s=Math.max(w,h)/45;
 const shapes=anns.map((a,i)=>{const x=a.x*w,y=a.y*h,x2=(a.x2??a.x)*w,y2=(a.y2??a.y)*h;if(a.kind==='pointer')return `<circle cx="${x}" cy="${y}" r="${s}" fill="#e64040" stroke="white"/><text x="${x}" y="${y+s*.36}" font-family="sans-serif" font-size="${s*1.2}" text-anchor="middle" fill="white" stroke="none">${i+1}</text>`;if(a.kind==='circle')return `<ellipse cx="${(x+x2)/2}" cy="${(y+y2)/2}" rx="${Math.max(Math.abs(x2-x)/2,s/2)}" ry="${Math.max(Math.abs(y2-y)/2,s/2)}"/>`;const angle=Math.atan2(y2-y,x2-x);return `<path d="M ${x} ${y} L ${x2} ${y2} M ${x2-Math.cos(angle-.5)*s*1.5} ${y2-Math.sin(angle-.5)*s*1.5} L ${x2} ${y2} L ${x2-Math.cos(angle+.5)*s*1.5} ${y2-Math.sin(angle+.5)*s*1.5}"/>`;}).join('');
 const output:any[]=[{type:'text',text:JSON.stringify({image:image.original_name,annotations:anns,coordinateSystem:'Normalized x/y in oriented original image. Red annotations identify student-reported targets; markings do not prove damage.'})},{type:'text',text:'Original photograph (resized only for analysis):'},{type:'image_url',image_url:{url:`data:image/png;base64,${data.toString('base64')}`}}];
 if(anns.length){const overlay=Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><g fill="none" stroke="#ef4444" stroke-width="${s/5}">${shapes}</g></svg>`);const marked=await sharp(data).composite([{input:overlay}]).png().toBuffer();output.push({type:'text',text:'Same photograph with student annotations rendered. Refer to annotation notes above:'},{type:'image_url',image_url:{url:`data:image/png;base64,${marked.toString('base64')}`}});}
 return output;
}
