import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import type {Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app}=await import('../server/app.js');
const {installDefaultRooms,roomNameFromFile}=await import('../server/twins.js');
const {run,one,all,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie')!.split(';')[0];const {csrf}=await r.json() as any;
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
/** A minimal valid self-contained GLB. */
function glb(size=1){ // a different size gives a different file (identical files are treated as one model)
 const document={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{byteLength:36}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36,target:34962}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[size,size,0]}]};
 const raw=Buffer.from(JSON.stringify(document));const json=Buffer.alloc(Math.ceil(raw.length/4)*4,32);raw.copy(json);const bin=Buffer.from(new Float32Array([0,0,0,size,0,0,0,size,0]).buffer);const buffer=Buffer.alloc(12+8+json.length+8+bin.length);
 buffer.writeUInt32LE(0x46546c67,0);buffer.writeUInt32LE(2,4);buffer.writeUInt32LE(buffer.length,8);buffer.writeUInt32LE(json.length,12);buffer.writeUInt32LE(0x4e4f534a,16);json.copy(buffer,20);buffer.writeUInt32LE(bin.length,20+json.length);buffer.writeUInt32LE(0x004e4942,24+json.length);bin.copy(buffer,28+json.length);return buffer;
}
let ai:Client,csbs:Client,hod:Client,maintenance:Client;
before(async()=>{
 run("INSERT INTO departments VALUES('ai','AI'),('csbs','CSBS'),('cse','Computer Science')");
 for(const [id,role,d] of [['a','STUDENT','ai'],['c','STUDENT','csbs'],['h','HOD','cse'],['m','MAINTENANCE_HEAD','cse']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,d,id.toUpperCase());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [ai,csbs,hod,maintenance]=await Promise.all(['a','c','h','m'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('A room is named after its model file',()=>{
 assert.equal(roomNameFromFile('Classroom_Twin.glb'),'Classroom_Twin');
 assert.equal(roomNameFromFile('My   Lab  2.GLB'),'My Lab 2');
 assert.equal(roomNameFromFile('C:/models/Seminar_Hall.glb'),'Seminar_Hall');
});

test('Every .glb in the Models folder becomes a built-in room for everyone; other files are ignored; nothing is overwritten',async()=>{
 const models=path.join(temporary,'Models');mkdirSync(models);
 writeFileSync(path.join(models,'Classroom_Twin.glb'),glb());writeFileSync(path.join(models,'Lab 2.glb'),glb(2));
 writeFileSync(path.join(models,'broken.glb'),Buffer.from('not a model'));writeFileSync(path.join(models,'notes.txt'),'hello');writeFileSync(path.join(models,'scene.fbx'),'fbx');
 const warn=console.warn;let warned='';console.warn=(m:string)=>{warned+=m;};
 const added=installDefaultRooms(models);console.warn=warn;
 assert.deepEqual(added,['Classroom_Twin','Lab 2'],'only valid GLB files, named after the file');assert.match(warned,/broken\.glb was not installed/);
 for(const [who,client] of [['AI student',ai],['CSBS student',csbs],['HoD',hod],['Maintenance Head',maintenance]] as const){
  const rooms=await ok(client.get('/twins'));assert.deepEqual(rooms.map((r:any)=>r.room),['Classroom_Twin','Lab 2'],`${who} sees both built-in rooms`);
  const model=await client.get(`/twins/${rooms[0].id}/model`);assert.equal(model.status,200);assert.deepEqual(Buffer.from(await model.arrayBuffer()),glb(),'the served model is the file from Models');
 }
 assert.deepEqual(installDefaultRooms(models),[],'a second start adds nothing');assert.equal(one('SELECT count(*) AS n FROM digital_twins').n,2);
 // The built-in uploader is an inactive account: it cannot sign in and never shows up as a user.
 const sys=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'system@ratchet.local',password})});assert.equal(sys.status,401);
 assert.ok(!(await ok(hod.get('/twins'))).some((r:any)=>r.uploaded_by==='User h'),'(built-in rooms are credited to the built-in account)');
});

test('Uploading replaces a room by its file name, takes only the file, and rejects other formats',async()=>{
 const form=(name:string,bytes:Buffer=glb())=>{const f=new FormData();f.set('model',new Blob([new Uint8Array(bytes)]),name);return f;};
 const before=(await ok(hod.get('/twins'))).find((r:any)=>r.room==='Classroom_Twin');
 const replaced=await ok(hod.post('/twins',form('Classroom_Twin.glb')));assert.equal(replaced.replaced,true);assert.equal(replaced.id,before.id);assert.equal(replaced.name,'Classroom_Twin');
 assert.equal(one('SELECT count(*) AS n FROM digital_twins WHERE room=?','Classroom_Twin').n,1,'no duplicate room');
 const fresh=await ok(maintenance.post('/twins',form('Seminar_Hall.glb')),201);assert.equal(fresh.name,'Seminar_Hall');
 assert.ok((await ok(csbs.get('/twins'))).some((r:any)=>r.room==='Seminar_Hall'),'a room uploaded by anyone is available to everyone');
 assert.equal((await ai.post('/twins',form('Student_Room.glb'))).status,403,'students cannot upload');
 const fbx=await hod.post('/twins',form('Hall.fbx'));assert.equal(fbx.status,400);assert.match(((await fbx.json()) as any).error,/converted to GLB/);
 assert.equal((await hod.post('/twins',form('Bad.glb',Buffer.from('nope')))).status,400);
});

test('Cubes placed in a shared room are visible to everyone using it; removals are filed under the department of whoever placed the cube',async()=>{
 const room=(await ok(ai.get('/twins')))[0];
 const {id}=await ok(ai.post(`/twins/${room.id}/markers`,{x:1,y:1,z:1,error:'Projector broken'}),201);
 assert.ok((await ok(csbs.get(`/twins/${room.id}/markers`))).some((m:any)=>m.id===id),'any department can see cubes in a shared room');
 await ok(maintenance.post(`/twins/${room.id}/markers/${id}/remove`,{reason:'Fixed'}));
 assert.equal(one('SELECT department_id FROM cube_removals WHERE marker_id=?',id).department_id,'ai','filed under the AI student\'s department, not the room\'s');
 assert.equal((await ok(ai.get('/cube-removals'))).length,1,'the AI student is asked');assert.equal((await ok(csbs.get('/cube-removals'))).length,0);
});

test('Rooms that existed before are renamed from their file name once, without losing any data',async()=>{
 const dir=mkdtempSync(path.resolve('test-data-'));
 const tsx=path.resolve('node_modules/tsx/dist/cli.mjs');const dbUrl='file:///'+path.resolve('server/db.ts').replaceAll('\\','/');
 const runScript=(name:string,source:string)=>{const file=path.join(dir,name);writeFileSync(file,source);return execFileSync(process.execPath,[tsx,file],{env:{...process.env,DATA_DIR:dir,AI_API_KEY:''}}).toString();};
 try{
  // 1. The database as it was before: rooms named by building / floor / room.
  runScript('old.mts',`const db=await import(${JSON.stringify(dbUrl)});
   db.run("INSERT INTO departments VALUES('cse','CSE'),('ece','ECE')");
   db.run("INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES('u','U','u@x','x','HOD','cse','U')");
   const room=(id:string,dept:string,b:string,f:string,r:string,file:string)=>db.run("INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",id,dept,b,f,r,'desc',id+'.glb',file,1,'u','2026-01-01T00:00:00Z');
   room('old1','cse','LH','2','LH202','Classroom_Twin.glb');room('old2','cse','Block','1','Lab','Lab Model.glb');room('old3','ece','X','1','Y','Classroom_Twin.glb');
   db.run("INSERT INTO digital_twin_markers(id,twin_id,author_id,x,y,z,error,created_at) VALUES('m1','old1','u',1,2,3,'kept','2026-01-01T00:00:00Z')");`);
  // 2. Starting the app again runs the migration.
  const rows=JSON.parse(runScript('new.mts',`const db=await import(${JSON.stringify(dbUrl)});
   console.log(JSON.stringify({rooms:db.all("SELECT id,room,building,floor,description FROM digital_twins ORDER BY id"),markers:db.all("SELECT twin_id,error FROM digital_twin_markers")}));`).trim().split('\n').pop()!);
  assert.deepEqual(rows.rooms.map((r:any)=>[r.id,r.room,r.building,r.floor,r.description]),[['old1','Classroom_Twin','','','desc'],['old2','Lab Model','','','desc'],['old3','Classroom_Twin (2)','','','desc']],'renamed from the file name; same-named rooms get a number; descriptions kept');
  assert.deepEqual(rows.markers,[{twin_id:'old1',error:'kept'}],'cubes stay attached to their room');
  // 3. A third start changes nothing.
  const again=JSON.parse(runScript('again.mts',`const db=await import(${JSON.stringify(dbUrl)});console.log(JSON.stringify(db.all("SELECT id,room FROM digital_twins ORDER BY id")));`).trim().split('\n').pop()!);
  assert.deepEqual(again.map((r:any)=>r.room),['Classroom_Twin','Lab Model','Classroom_Twin (2)']);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
