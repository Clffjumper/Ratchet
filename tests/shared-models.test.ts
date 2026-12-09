import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import type {Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app}=await import('../server/app.js');
const {installDefaultRooms}=await import('../server/twins.js');
const {run,one,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie')!.split(';')[0];const {csrf}=await r.json() as any;
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
/** A minimal valid self-contained GLB; a different `size` gives a different file. */
function glb(size=1){
 const document={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{byteLength:36}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36,target:34962}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[size,size,0]}]};
 const raw=Buffer.from(JSON.stringify(document));const json=Buffer.alloc(Math.ceil(raw.length/4)*4,32);raw.copy(json);const bin=Buffer.from(new Float32Array([0,0,0,size,0,0,0,size,0]).buffer);const buffer=Buffer.alloc(12+8+json.length+8+bin.length);
 buffer.writeUInt32LE(0x46546c67,0);buffer.writeUInt32LE(2,4);buffer.writeUInt32LE(buffer.length,8);buffer.writeUInt32LE(json.length,12);buffer.writeUInt32LE(0x4e4f534a,16);json.copy(buffer,20);buffer.writeUInt32LE(bin.length,20+json.length);buffer.writeUInt32LE(0x004e4942,24+json.length);bin.copy(buffer,28+json.length);return buffer;
}
const form=(name:string,bytes:Buffer)=>{const f=new FormData();f.set('model',new Blob([new Uint8Array(bytes)]),name);return f;};
const rooms=async(c:Client)=>(await ok(c.get('/twins'))) as any[];
const byName=(list:any[],name:string)=>list.find(r=>r.room===name);
const modelBytes=async(c:Client,twinId:string)=>{const r=await c.get(`/twins/${twinId}/model`);assert.equal(r.status,200);return Buffer.from(await r.arrayBuffer());};
const storedFiles=()=>readdirSync(path.join(temporary,'digital-twins'));
let student:Client,hod:Client,maintenance:Client;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science')");
 for(const [id,role] of [['s','STUDENT'],['h','HOD'],['m','MAINTENANCE_HEAD']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,'cse',id.toUpperCase());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,hod,maintenance]=await Promise.all(['s','h','m'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('One model becomes many rooms: rename the first, create LH02..LH04, each keeps its own cubes',async()=>{
 const {id}=await ok(hod.post('/twins',form('LH.glb',glb())),201);
 assert.equal((await hod.post(`/twins/${id}/rename`,{name:'LH01'})).status,200);
 const made=await ok(hod.post(`/twins/${id}/rooms`,{names:['LH02','LH03','LH04']}),201);assert.deepEqual(made.created,['LH02','LH03','LH04']);assert.deepEqual(made.skipped,[]);
 const list=await rooms(student);assert.deepEqual(list.map(r=>r.room),['LH01','LH02','LH03','LH04'],'every account sees every room, sorted by name');assert.ok(list.every(r=>r.shared===4),'all four rooms share one model');
 assert.equal(storedFiles().length,1,'one file on disk for four rooms');
 for(const r of list)assert.deepEqual(await modelBytes(student,r.id),glb(),'every room serves the shared model');
 // Cubes belong to the room they were placed in.
 const lh02=byName(list,'LH02'),lh03=byName(list,'LH03');
 await ok(student.post(`/twins/${lh02.id}/markers`,{x:1,y:1,z:1,error:'Fan broken'}),201);
 assert.equal((await ok(student.get(`/twins/${lh02.id}/markers`))).length,1);
 assert.deepEqual(await ok(student.get(`/twins/${lh03.id}/markers`)),[],'the same spot in LH03 has no cube');
 assert.deepEqual(await ok(student.get(`/twins/${id}/markers`)),[],'nor in LH01');
});

test('Creating rooms skips names that exist, removes repeats and is limited to staff',async()=>{
 const lh01=byName(await rooms(hod),'LH01');
 const again=await ok(maintenance.post(`/twins/${lh01.id}/rooms`,{names:['LH03','lh04','LH05','LH05',' LH06  ']}),201);
 assert.deepEqual(again.created,['LH05','LH06']);assert.deepEqual(again.skipped,['LH03','lh04'],'matching ignores letter case');
 assert.equal((await ok(hod.post(`/twins/${lh01.id}/rooms`,{names:['LH05']}),200)).created.length,0,'nothing new: 200, not 201');
 assert.equal((await student.post(`/twins/${lh01.id}/rooms`,{names:['X1']})).status,403,'students cannot create rooms');
 assert.equal((await student.post(`/twins/${lh01.id}/rename`,{name:'X1'})).status,403);
 assert.equal((await student.post(`/twins/${lh01.id}/model`,form('x.glb',glb()))).status,403);
 for(const bad of [[],[''],['   '],Array.from({length:201},(_,i)=>'R'+i)])assert.equal((await hod.post(`/twins/${lh01.id}/rooms`,{names:bad})).status,400,JSON.stringify(bad).slice(0,40));
 assert.equal((await hod.post('/twins/does-not-exist/rooms',{names:['Z1']})).status,404);
});

test('Renaming keeps cubes, refuses a name that is taken, and accepts the same name',async()=>{
 const list=await rooms(hod);const lh02=byName(list,'LH02'),lh03=byName(list,'LH03');
 assert.equal((await hod.post(`/twins/${lh03.id}/rename`,{name:'lh02'})).status,409,'name taken (any letter case)');
 assert.equal((await hod.post(`/twins/${lh02.id}/rename`,{name:'LH02'})).status,200,'its own name is fine');
 assert.equal((await hod.post(`/twins/${lh02.id}/rename`,{name:'   '})).status,400);
 await ok(maintenance.post(`/twins/${lh02.id}/rename`,{name:'  LH  02  '}));
 const after=await rooms(student);assert.equal(byName(after,'LH 02').id,lh02.id,'spaces are tidied');assert.equal((await ok(student.get(`/twins/${lh02.id}/markers`))).length,1,'the cube stayed with the room');
 await ok(maintenance.post(`/twins/${lh02.id}/rename`,{name:'LH02'}));
});

test('The Models folder does not add a copy of a model that is already installed under another name',async()=>{
 const models=path.join(temporary,'Models');mkdirSync(models);
 writeFileSync(path.join(models,'LH.glb'),glb());writeFileSync(path.join(models,'CL.glb'),glb(2));
 assert.deepEqual(installDefaultRooms(models),['CL'],'LH.glb is the same model as LH01..LH06, so only CL is new');
 assert.deepEqual(installDefaultRooms(models),[],'a restart adds nothing');
 assert.equal(byName(await rooms(hod),'CL').shared,1);
});

test('Replacing the model changes every room that shares it and leaves no stray file',async()=>{
 const list=await rooms(hod);const lh01=byName(list,'LH01');const group=list.filter(r=>r.room.startsWith('LH'));assert.equal(group.length,6);
 const done=await ok(hod.post(`/twins/${lh01.id}/model`,form('LH_new.glb',glb(3))));assert.equal(done.rooms,6);
 for(const r of group)assert.deepEqual(await modelBytes(student,r.id),glb(3),`${r.room} now shows the new model`);
 assert.deepEqual(await modelBytes(student,byName(list,'CL').id),glb(2),'a room with a different model is untouched');
 assert.equal(storedFiles().length,2,'the old shared file was removed; LH and CL files remain');
 assert.equal((await rooms(student)).find(r=>r.room==='LH03').updated_at>lh01.updated_at,true,'viewers reload the new model');
 assert.equal((await hod.post(`/twins/${lh01.id}/model`,form('bad.glb',Buffer.from('nope')))).status,400);
 assert.equal((await hod.post(`/twins/${lh01.id}/model`,form('x.fbx',glb()))).status,400);
 assert.deepEqual(await modelBytes(student,lh01.id),glb(3),'a rejected upload changes nothing');
});

test('Uploading a file named after one room replaces the model for every room sharing it (and keeps the others working)',async()=>{
 const before=await rooms(hod);const group=before.filter(r=>r.room.startsWith('LH'));
 const done=await ok(hod.post('/twins',form('LH04.glb',glb(4))),200);assert.equal(done.replaced,true);
 for(const r of group)assert.deepEqual(await modelBytes(student,r.id),glb(4),r.room);
 assert.equal(storedFiles().length,2);
});

test('A room that was renamed keeps its name after the server restarts',async()=>{
 const dir=mkdtempSync(path.resolve('test-data-'));
 const tsx=path.resolve('node_modules/tsx/dist/cli.mjs');const dbUrl='file:///'+path.resolve('server/db.ts').replaceAll('\\','/');
 const runScript=(name:string,source:string)=>{const file=path.join(dir,name);writeFileSync(file,source);return execFileSync(process.execPath,[tsx,file],{env:{...process.env,DATA_DIR:dir,AI_API_KEY:''}}).toString();};
 try{
  runScript('seed.mts',`const db=await import(${JSON.stringify(dbUrl)});
   db.run("INSERT INTO departments VALUES('cse','CSE')");
   db.run("INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES('u','U','u@x','x','HOD','cse','U')");
   const room=(id:string,name:string,file:string)=>db.run("INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",id,'cse','','',name,'',file,'Classroom_Twin.glb',1,'u','2026-01-01T00:00:00Z');
   room('a','LH01','shared.glb');room('b','LH02','shared.glb');`);
  for(const start of ['first','second']){
   const rows=JSON.parse(runScript(start+'.mts',`const db=await import(${JSON.stringify(dbUrl)});console.log(JSON.stringify(db.all("SELECT id,room FROM digital_twins ORDER BY id")));`).trim().split('\n').pop()!);
   assert.deepEqual(rows.map((r:any)=>r.room),['LH01','LH02'],`${start} start: names are not reset from the file name`);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
});
