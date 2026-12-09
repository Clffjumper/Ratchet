import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs';
import path from 'node:path';
import type {Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app}=await import('../server/app.js');
const {installDefaultRooms,roomsFromSpec}=await import('../server/twins.js');
const {run,one,all,db}=await import('../server/db.js');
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
const storedFiles=()=>readdirSync(path.join(temporary,'digital-twins'));
const names=()=>all('SELECT room FROM digital_twins ORDER BY room COLLATE NOCASE').map(r=>r.room as string);
/** Captures console.warn while a function runs. */
function warnings<T>(fn:()=>T){const warn=console.warn;let text='';console.warn=(m:string)=>{text+=m+'\n';};try{return {result:fn(),text};}finally{console.warn=warn;}}
let student:Client,hod:Client;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science')");
 for(const [id,role] of [['s','STUDENT'],['h','HOD']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,'cse',id.toUpperCase());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,hod]=await Promise.all(['s','h'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('rooms.json entries become room names: a numbered range or a list',()=>{
 assert.deepEqual(roomsFromSpec({prefix:'LH',from:1,to:8,digits:3}),['LH001','LH002','LH003','LH004','LH005','LH006','LH007','LH008']);
 assert.deepEqual(roomsFromSpec({prefix:'CL',from:9,to:11}),['CL09','CL10','CL11'],'two digits by default');
 assert.deepEqual(roomsFromSpec(['Seminar Hall','  Lab   2 ','Seminar Hall']),['Seminar Hall','Lab 2'],'tidied, repeats removed');
 for(const bad of [{prefix:'LH',from:5,to:2},{prefix:'LH',from:1,to:600},{prefix:'LH',from:1,to:3,extra:true},{from:1,to:3},[],[''],'LH',null,{prefix:'LH',from:1.5,to:3}])assert.throws(()=>roomsFromSpec(bad),Error,JSON.stringify(bad));
});

test('LH.glb + rooms.json installs LH001 to LH008, all sharing one model, each with its own cubes',async()=>{
 const models=path.join(temporary,'Models');mkdirSync(models);
 writeFileSync(path.join(models,'LH.glb'),glb());writeFileSync(path.join(models,'rooms.json'),JSON.stringify({'LH.glb':{prefix:'LH',from:1,to:8,digits:3}}));
 const added=installDefaultRooms(models);assert.deepEqual(added,['LH001','LH002','LH003','LH004','LH005','LH006','LH007','LH008']);
 assert.deepEqual(names(),added,'the room "LH" itself is not created: the file only provides the model');assert.equal(storedFiles().length,1,'one model file for eight rooms');
 const list=await ok(student.get('/twins'));assert.ok(list.every((r:any)=>r.shared===8));
 const lh003=list.find((r:any)=>r.room==='LH003'),lh004=list.find((r:any)=>r.room==='LH004');
 await ok(student.post(`/twins/${lh003.id}/markers`,{x:1,y:1,z:1,error:'Fan broken'}),201);
 assert.equal((await ok(student.get(`/twins/${lh003.id}/markers`))).length,1);assert.deepEqual(await ok(student.get(`/twins/${lh004.id}/markers`)),[],'the same spot in LH004 has no cube');
 for(const r of list){const m=await student.get(`/twins/${r.id}/model`);assert.equal(m.status,200);assert.deepEqual(Buffer.from(await m.arrayBuffer()),glb());}
 assert.deepEqual(installDefaultRooms(models),[],'a restart adds nothing, and the cube is still there');assert.equal((await ok(student.get(`/twins/${lh003.id}/markers`))).length,1);
});

test('Names already in use are skipped, and a new name in rooms.json adds only that room',()=>{
 const models=path.join(temporary,'Models');
 writeFileSync(path.join(models,'rooms.json'),JSON.stringify({'lh.glb':{prefix:'LH',from:1,to:10,digits:3}})); // key matches the file name in any letter case
 assert.deepEqual(installDefaultRooms(models),['LH009','LH010']);assert.equal(storedFiles().length,1,'still one file');
});

test('A model that is already installed under another room name is reused, not copied',async()=>{
 // This is the real situation: the model was installed earlier as "Classroom_Twin" (and has cubes) before rooms.json existed.
 const dir=path.join(temporary,'Second');mkdirSync(path.join(dir,'Models'),{recursive:true});
 const lh=glb(5);run("DELETE FROM digital_twin_markers");run('DELETE FROM digital_twins');for(const f of storedFiles())rmSync(path.join(temporary,'digital-twins',f));
 const first=path.join(dir,'Models','LH.glb');writeFileSync(first,lh);
 assert.deepEqual(installDefaultRooms(path.join(dir,'Models')),['LH'],'no rooms.json yet: one room named after the file');
 const old=one("SELECT id FROM digital_twins WHERE room='LH'");run("UPDATE digital_twins SET room='Classroom_Twin' WHERE id=?",old.id);
 run('INSERT INTO digital_twin_markers(id,twin_id,author_id,x,y,z,error,created_at) VALUES(?,?,?,?,?,?,?,?)','m1',old.id,'s',1,2,3,'kept',new Date().toISOString());
 writeFileSync(path.join(dir,'Models','rooms.json'),JSON.stringify({'LH.glb':{prefix:'LH',from:1,to:8,digits:3}}));
 const added=installDefaultRooms(path.join(dir,'Models'));
 assert.deepEqual(added,['LH001','LH002','LH003','LH004','LH005','LH006','LH007','LH008']);assert.equal(storedFiles().length,1,'the installed model file is shared, not copied');
 assert.ok(names().includes('Classroom_Twin'),'the earlier room is left alone');assert.equal(one("SELECT count(*) AS n FROM digital_twin_markers WHERE twin_id=?",old.id).n,1,'with its cube');
 const list=await ok(hod.get('/twins'));assert.ok(list.every((r:any)=>r.shared===9),'nine rooms use the one model');
 assert.equal((await ok(student.get(`/twins/${list.find((r:any)=>r.room==='LH001').id}/markers`))).length,0,'new rooms start without cubes');
});

test('A bad rooms.json entry or file is reported and skipped without stopping the others',()=>{
 const dir=path.join(temporary,'Third');mkdirSync(dir);run("DELETE FROM digital_twin_markers");run('DELETE FROM digital_twins');
 writeFileSync(path.join(dir,'A.glb'),glb(7));writeFileSync(path.join(dir,'B.glb'),glb(8));writeFileSync(path.join(dir,'C.glb'),glb(9));
 writeFileSync(path.join(dir,'rooms.json'),JSON.stringify({'A.glb':{prefix:'A',from:3,to:1},'B.glb':['B1','B2']}));
 const out=warnings(()=>installDefaultRooms(dir));
 assert.deepEqual(out.result,['B1','B2','C'],'A.glb is skipped (bad range); B.glb uses its list; C.glb has no entry, so it is named after the file');
 assert.match(out.text,/A\.glb was not installed.*rooms\.json entry is not valid/);
 writeFileSync(path.join(dir,'rooms.json'),'{ not json');run('DELETE FROM digital_twins');
 const broken=warnings(()=>installDefaultRooms(dir));assert.match(broken.text,/rooms\.json was ignored/);assert.deepEqual(broken.result,['A','B','C'],'a broken rooms.json falls back to one room per file');
});
