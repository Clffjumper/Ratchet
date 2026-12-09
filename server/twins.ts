import {Router} from 'express';
import multer from 'multer';
import path from 'node:path';
import {mkdirSync,writeFileSync,unlinkSync,readdirSync,readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {z} from 'zod';
import {all,one,run,id,now,transaction,audit,dataDir} from './db.js';
import {requireRole,hashPassword,canAccess} from './auth.js';
import {emit} from './notifications.js';
import {recordRemoval,announceRemoval} from './cube-removals.js';
export const twinsRouter=Router();
const folder=path.join(dataDir,'digital-twins');mkdirSync(folder,{recursive:true});
const fail=(message:string,status=400)=>Object.assign(new Error(message),{status});
/** Digital Twin rooms are campus-wide: every account, in every department, can open every model and place cubes in it. */
const everyone=()=>all("SELECT id FROM users WHERE active=1 AND role IN ('STUDENT','HOD','MAINTENANCE_HEAD')").map(u=>u.id as string);
/** A room is named after its model file: Classroom_Twin.glb becomes "Classroom_Twin". */
export const roomNameFromFile=(originalName:string)=>path.parse(path.basename(originalName)).name.replace(/\s+/g,' ').trim().slice(0,200);
const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:50*1024*1024,files:1,fields:5,fieldSize:3000},fileFilter:(_req,file,cb)=>file.originalname.toLowerCase().endsWith('.glb')?cb(null,true):cb(fail('Upload a self-contained .glb model. Other formats, such as .fbx, must be converted to GLB first.'))}).single('model');
export function validateGlb(buffer:Buffer){
 if(buffer.length<20||buffer.readUInt32LE(0)!==0x46546c67||buffer.readUInt32LE(4)!==2||buffer.readUInt32LE(8)!==buffer.length)throw fail('Invalid GLB file. Export your room as glTF Binary (.glb), version 2.');
 let offset=12,json:any=null,binaryLength=0;
 while(offset<buffer.length){if(offset+8>buffer.length)throw fail('Truncated GLB chunk.');const size=buffer.readUInt32LE(offset),type=buffer.readUInt32LE(offset+4);if(size%4||offset+8+size>buffer.length)throw fail('Invalid GLB chunk length.');if(offset===12&&type!==0x4e4f534a)throw fail('GLB must start with a JSON chunk.');if(type===0x4e4f534a){if(json)throw fail('Duplicate GLB metadata.');try{json=JSON.parse(buffer.toString('utf8',offset+8,offset+8+size));}catch{throw fail('Invalid GLB metadata.');}}else if(type===0x004e4942)binaryLength+=size;offset+=8+size;}
 if(json?.asset?.version!=='2.0'||!Array.isArray(json.scenes)||!json.scenes.length||!Array.isArray(json.meshes)||!json.meshes.length)throw fail('The model must include a glTF 2.0 scene with visible room geometry.');
 const pending=[json];while(pending.length){const item=pending.pop();if(!item||typeof item!=='object')continue;for(const [key,value] of Object.entries(item)){if(key==='uri')throw fail('Embed all textures and geometry in the GLB. External or separate resources are not supported.');if(value&&typeof value==='object')pending.push(value);}}
 if((json.extensionsUsed||[]).some((x:string)=>['KHR_draco_mesh_compression','EXT_meshopt_compression','KHR_texture_basisu'].includes(x)))throw fail('Export an uncompressed GLB with PNG/JPEG textures (disable Draco, Meshopt and KTX2).');
 if(!Array.isArray(json.buffers)||json.buffers.length!==1||!Number.isSafeInteger(json.buffers[0].byteLength)||json.buffers[0].byteLength<=0||json.buffers[0].byteLength>binaryLength)throw fail('The GLB must contain its geometry in one embedded binary buffer.');
}
twinsRouter.use((req,_res,next)=>{requireRole(req,'STUDENT','HOD','MAINTENANCE_HEAD');next();});
// "shared" is how many rooms use this room's model file (LH01..LH30 can all use one model).
twinsRouter.get('/',(_req,res)=>{res.json(all('SELECT t.id,t.building,t.floor,t.room,t.description,t.original_name,t.size,t.updated_at,u.name AS uploaded_by,(SELECT count(*) FROM digital_twins x WHERE x.filename=t.filename) AS shared FROM digital_twins t JOIN users u ON u.id=t.uploader_id ORDER BY t.room COLLATE NOCASE'));});
twinsRouter.get('/:id/model',(req,res)=>{const twin=one('SELECT * FROM digital_twins WHERE id=?',req.params.id);if(!twin)throw fail('Room model not found.',404);res.setHeader('Content-Type','model/gltf-binary');res.setHeader('Content-Disposition','inline; filename="room.glb"');res.sendFile(path.join(folder,twin.filename));});
twinsRouter.get('/:id/markers',(req,res)=>{const twin=one('SELECT id FROM digital_twins WHERE id=?',req.params.id);if(!twin)throw fail('Room model not found.',404);res.json(all('SELECT m.id,m.x,m.y,m.z,m.error,m.created_at,u.name AS author FROM digital_twin_markers m JOIN users u ON u.id=m.author_id WHERE m.twin_id=? AND m.removed_at IS NULL ORDER BY m.created_at,m.id',twin.id));});
// Cubes marked on complaints in this room, for the people who may see them: the complainant, the HoD and the students (CRs) of the
// complaint's department, and any Maintenance Head once the HoD approved the complaint. Other departments never see them.
twinsRouter.get('/:id/complaint-spots',(req,res)=>{
 const twin=one('SELECT id FROM digital_twins WHERE id=?',req.params.id);if(!twin)throw fail('Room model not found.',404);
 const rows=all(`SELECT s.id,s.position,s.x,s.y,s.z,s.note,c.id AS complaint_id,c.number,c.title,c.status,c.student_id,c.department_id,c.created_at
  FROM complaint_spots s JOIN complaints c ON c.id=s.complaint_id
  WHERE c.twin_id=? AND s.removed_at IS NULL AND c.status NOT IN ('Closed','Rejected') ORDER BY c.number,s.position`,twin.id).filter(r=>canAccess(req.user,{id:r.complaint_id,student_id:r.student_id,department_id:r.department_id})
   ||(req.user.role==='STUDENT'&&!!req.user.department_id&&req.user.department_id===r.department_id)); // students (CRs) also see their own department's cubes, including those from complaints their HoD raised
 res.json(rows.map(r=>{const code=`CMP-${String(r.number).padStart(4,'0')}`;
  return {id:'complaint-spot-'+r.id,x:r.x,y:r.y,z:r.z,error:r.note||r.title,created_at:r.created_at,author:code,complaintId:r.complaint_id,label:`${code} · spot ${r.position}`,title:r.title,status:r.status};}));
});
// Maintenance Head removes a shared cube immediately; the student who placed it is then asked whether the issue is fixed.
twinsRouter.post('/:id/markers/:markerId/remove',(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');
 const twin=one('SELECT id FROM digital_twins WHERE id=?',req.params.id);if(!twin)throw fail('Room model not found.',404);
 const marker=one('SELECT m.*,u.role AS author_role,u.department_id AS author_department FROM digital_twin_markers m JOIN users u ON u.id=m.author_id WHERE m.id=? AND m.twin_id=?',req.params.markerId,twin.id);
 if(!marker)throw fail('Cube not found.',404);if(marker.removed_at)throw fail('This cube has already been removed.',409);
 const {reason}=z.object({reason:z.string().trim().max(1000).default('')}).parse(req.body||{});
 const studentId=marker.author_role==='STUDENT'?marker.author_id:null;let rid='';
 // Rooms belong to no department, so the removal is filed under the department of the person who placed the cube (their HoD sees the answer).
 transaction(()=>{run('UPDATE digital_twin_markers SET removed_at=?,removed_by=? WHERE id=?',now(),req.user.id,marker.id);rid=recordRemoval({twinId:twin.id,departmentId:marker.author_department,markerId:marker.id,x:marker.x,y:marker.y,z:marker.z,text:marker.error,studentId,removedBy:req.user.id,reason});});
 announceRemoval(rid);res.json({ok:true,studentAsked:!!studentId});
});
twinsRouter.post('/:id/markers',(req,res)=>{
 const twin=one('SELECT id,room FROM digital_twins WHERE id=?',req.params.id);if(!twin)throw fail('Room model not found.',404);
 const input=z.object({x:z.number().finite().min(-1000000).max(1000000),y:z.number().finite().min(-1000000).max(1000000),z:z.number().finite().min(-1000000).max(1000000),error:z.string().trim().min(1).max(2000)}).parse(req.body);
 const markerId=id(),createdAt=now();run('INSERT INTO digital_twin_markers(id,twin_id,author_id,x,y,z,error,created_at) VALUES(?,?,?,?,?,?,?,?)',markerId,twin.id,req.user.id,input.x,input.y,input.z,input.error,createdAt);audit(null,req.user.id,'digital_twin_marker_added',{twinId:twin.id,markerId,room:twin.room});
 for(const uid of everyone())emit(uid,'');
 res.status(201).json({id:markerId,created_at:createdAt});
});
// Upload a room model. The room is named after the file (Classroom_Twin.glb → Classroom_Twin); uploading the same name again replaces that room's model.
twinsRouter.post('/',(req,_res,next)=>{requireRole(req,'HOD','MAINTENANCE_HEAD');next();},upload,(req,res)=>{
 const input=z.object({description:z.string().trim().max(2000).default('')}).parse(req.body);
 if(!req.file)throw fail('Choose a room model to upload.');validateGlb(req.file.buffer);
 const name=roomNameFromFile(req.file.originalname);if(!name)throw fail('The model file needs a name.');
 const previous=one('SELECT * FROM digital_twins WHERE room=?',name);const tid=previous?.id||id();const filename=id()+'.glb';const target=path.join(folder,filename);
 writeFileSync(target,req.file.buffer,{flag:'wx'});
 try{transaction(()=>{
  if(previous){ // every room that shares this model file gets the new model
   run('UPDATE digital_twins SET filename=?,original_name=?,size=?,uploader_id=?,updated_at=? WHERE filename=?',filename,path.basename(req.file!.originalname).slice(0,200),req.file!.size,req.user.id,now(),previous.filename);
   run('UPDATE digital_twins SET description=? WHERE id=?',input.description,tid);}
  else run('INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',tid,req.user.department_id,'','',name,input.description,filename,path.basename(req.file!.originalname).slice(0,200),req.file!.size,req.user.id,now());
  audit(null,req.user.id,'digital_twin_uploaded',{twinId:tid,name,replaced:!!previous});});}catch(error){unlinkSync(target);throw error;}
 if(previous)try{unlinkSync(path.join(folder,previous.filename));}catch{}
 for(const uid of everyone())emit(uid,'');
 res.status(previous?200:201).json({id:tid,replaced:!!previous,name});
});

// ---------- Several rooms, one model ----------
// Identical rooms (LH01, LH02, ...) share one model file. Each room is still its own room: it has its own cubes and complaints.
const staff=(req:any,_res:any,next:any)=>{requireRole(req,'HOD','MAINTENANCE_HEAD');next();};
const clean=(name:string)=>name.replace(/\s+/g,' ').trim();
const nameTaken=(name:string,exceptId='')=>!!one('SELECT id FROM digital_twins WHERE room=? AND id<>?',name,exceptId);
const roomNameSchema=z.string().transform(clean).pipe(z.string().min(1,'Enter a room name.').max(200,'Use a shorter room name.'));
twinsRouter.post('/:id/rename',staff,(req,res)=>{
 const twin=one('SELECT id,room FROM digital_twins WHERE id=?',req.params.id);if(!twin)throw fail('Room model not found.',404);
 const {name}=z.object({name:roomNameSchema}).parse(req.body);
 if(name!==twin.room&&nameTaken(name,twin.id))throw fail(`A room named "${name}" already exists.`,409);
 run('UPDATE digital_twins SET room=? WHERE id=?',name,twin.id);audit(null,req.user.id,'digital_twin_renamed',{twinId:twin.id,from:twin.room,to:name});
 for(const uid of everyone())emit(uid,'');res.json({id:twin.id,name});
});
twinsRouter.post('/:id/rooms',staff,(req,res)=>{
 const source=one('SELECT * FROM digital_twins WHERE id=?',req.params.id);if(!source)throw fail('Room model not found.',404);
 const {names}=z.object({names:z.array(roomNameSchema).min(1,'Enter at least one room name.').max(200,'Create at most 200 rooms at a time.')}).parse(req.body);
 const created:string[]=[],skipped:string[]=[];
 transaction(()=>{for(const name of [...new Set(names)]){
  if(nameTaken(name)){skipped.push(name);continue;}
  run('INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),source.department_id,'','',name,source.description,source.filename,source.original_name,source.size,req.user.id,now());created.push(name);}
  audit(null,req.user.id,'digital_twin_rooms_created',{fromTwinId:source.id,created,skipped});});
 if(created.length)for(const uid of everyone())emit(uid,'');
 res.status(created.length?201:200).json({created,skipped});
});
// Replace the model that a room (and every room sharing its file) uses.
twinsRouter.post('/:id/model',staff,upload,(req,res)=>{
 const twin=one('SELECT * FROM digital_twins WHERE id=?',req.params.id);if(!twin)throw fail('Room model not found.',404);
 if(!req.file)throw fail('Choose a room model to upload.');validateGlb(req.file.buffer);
 const filename=id()+'.glb';const target=path.join(folder,filename);writeFileSync(target,req.file.buffer,{flag:'wx'});let rooms=0;
 try{transaction(()=>{
  run('UPDATE digital_twins SET filename=?,original_name=?,size=?,uploader_id=?,updated_at=? WHERE filename=?',filename,path.basename(req.file!.originalname).slice(0,200),req.file!.size,req.user.id,now(),twin.filename);
  rooms=one('SELECT count(*) AS n FROM digital_twins WHERE filename=?',filename).n;
  audit(null,req.user.id,'digital_twin_model_replaced',{twinId:twin.id,rooms});});}catch(error){unlinkSync(target);throw error;}
 try{unlinkSync(path.join(folder,twin.filename));}catch{}
 for(const uid of everyone())emit(uid,'');res.json({rooms});
});

// ---------- Built-in rooms ----------
/** Models are installed by an inactive built-in account so every room has an uploader without needing a real user. */
function builtInUploader(){
 const found=one("SELECT id FROM users WHERE email='system@ratchet.local'");if(found)return found.id as string;
 run("INSERT OR IGNORE INTO departments(id,name) VALUES('maintenance','Campus Maintenance')");
 const uid=id();run("INSERT INTO users(id,name,email,password_hash,role,department_id,identification,phone,active) VALUES(?,?,?,?,?,?,?,'',0)",uid,'Ratchet (built-in)','system@ratchet.local',hashPassword(randomBytes(16).toString('hex')),'ADMIN','maintenance','SYSTEM');
 return uid;
}
/**
 * Turns a rooms.json entry into room names. Either a list of names (["CL1","CL2"]) or a numbered range
 * ({"prefix":"LH","from":1,"to":8,"digits":3} gives LH001 ... LH008).
 */
export function roomsFromSpec(spec:unknown):string[]{
 const range=z.object({prefix:z.string().max(100),from:z.number().int().min(0).max(99999),to:z.number().int().min(0).max(99999),digits:z.number().int().min(0).max(6).default(2)}).strict();
 const names=Array.isArray(spec)?z.array(z.string()).parse(spec).map(clean):(()=>{const r=range.parse(spec);if(r.to<r.from)throw new Error('"to" must not be smaller than "from"');return Array.from({length:r.to-r.from+1},(_,i)=>clean(r.prefix)+String(r.from+i).padStart(r.digits,'0'));})();
 if(!names.length||names.length>500||names.some(n=>!n||n.length>200))throw new Error('give between 1 and 500 room names of up to 200 characters');
 return [...new Set(names)];
}
/**
 * Built-in rooms, installed at every start from the project's Models folder. Nothing is ever overwritten.
 *  - A .glb with no entry in Models/rooms.json becomes one room named after its file (LH.glb -> "LH"), unless the same model is
 *    already installed under another room name.
 *  - An entry in Models/rooms.json lists the rooms that use that model file, for identical rooms:
 *    {"LH.glb":{"prefix":"LH","from":1,"to":8,"digits":3}} gives LH001 ... LH008, all showing LH.glb, each with its own cubes.
 *    Names that already exist are skipped, and a model that is already installed is reused instead of copied.
 * Returns the room names that were added.
 */
export function installDefaultRooms(dir=path.resolve('Models')){
 let files:string[]=[];try{files=readdirSync(dir).filter(f=>f.toLowerCase().endsWith('.glb')).sort();}catch{return [] as string[];}
 let manifest:Record<string,unknown>={};
 try{manifest=JSON.parse(readFileSync(path.join(dir,'rooms.json'),'utf8'));if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))throw new Error('it must be an object of model file names');}
 catch(error:any){manifest={};if(error?.code!=='ENOENT')console.warn(`Models/rooms.json was ignored: ${error.message}`);}
 const added:string[]=[];
 for(const file of files){
  try{
   const key=Object.keys(manifest).find(k=>k.toLowerCase()===file.toLowerCase());const listed=key!==undefined;
   let names:string[];
   if(listed){try{names=roomsFromSpec(manifest[key]);}catch(error:any){throw new Error(`its rooms.json entry is not valid (${error.issues?.[0]?.message||error.message})`);}}
   else{const name=roomNameFromFile(file);names=name?[name]:[];}
   names=names.filter(n=>!one('SELECT id FROM digital_twins WHERE room=?',n));if(!names.length)continue;
   const buffer=readFileSync(path.join(dir,file));validateGlb(buffer);
   // The same model may already be installed (for example under a room that was renamed to LH01): reuse it instead of copying it.
   const existing=all('SELECT DISTINCT filename FROM digital_twins WHERE size=?',buffer.length).find(t=>{try{return readFileSync(path.join(folder,t.filename)).equals(buffer);}catch{return false;}})?.filename as string|undefined;
   if(!listed&&existing)continue;
   const filename=existing||id()+'.glb';const target=path.join(folder,filename);if(!existing)writeFileSync(target,buffer,{flag:'wx'});
   try{const uploader=builtInUploader();transaction(()=>{for(const name of names)run('INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),'maintenance','','',name,'Built-in room model.',filename,file.slice(0,200),buffer.length,uploader,now());});added.push(...names);}
   catch(error){if(!existing)unlinkSync(target);throw error;}
  }catch(error:any){console.warn(`Models/${file} was not installed as a room: ${error.message}`);}
 }
 return added;
}
