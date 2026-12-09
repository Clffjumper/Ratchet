import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import type {Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app,MAX_SPOTS}=await import('../server/app.js');
const {run,one,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie')!.split(';')[0];const {csrf}=await r.json() as any;
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,body)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:JSON.stringify(body)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
function form(fields:Record<string,string>){const f=new FormData();f.set('title','Several faults');f.set('description','More than one thing is broken.');f.set('building','LH');f.set('floor','2');for(const [k,v] of Object.entries(fields))f.set(k,v);return f;}
const three=JSON.stringify([{x:1,y:1,z:1,note:'Fan grinding'},{x:2,y:0.5,z:-1,note:''},{x:-3,y:2,z:4,note:'Light flickers'}]);
let student:Client,other:Client,hod:Client,maintenance:Client;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science')");
 for(const [id,role] of [['s','STUDENT'],['o','STUDENT'],['h','HOD'],['m','MAINTENANCE_HEAD']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,'cse',id.toUpperCase());
 run('INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','t1','cse','','','Classroom_Twin','','x.glb','Classroom_Twin.glb',1,'h',new Date().toISOString());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,other,hod,maintenance]=await Promise.all(['s','o','h','m'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('A complaint can mark several Energon cubes, each with its own note',async()=>{
 const {id}=await ok(student.post('/complaints',form({twinId:'t1',spots:three})),201);
 const c=await ok(student.get('/complaints/'+id));
 assert.deepEqual(c.spots.map((s:any)=>[s.position,s.x,s.y,s.z,s.note,s.removed_at]),[[1,1,1,1,'Fan grinding',null],[2,2,0.5,-1,'',null],[3,-3,2,4,'Light flickers',null]]);
 assert.deepEqual([c.marker_x,c.marker_y,c.marker_z,c.marker_note],[1,1,1,'Fan grinding'],'the first cube is mirrored for older views');
 assert.equal((await ok(hod.get('/complaints/'+id))).spots.length,3,'the HoD sees every cube');
 assert.deepEqual(await ok(other.get('/twins/t1/markers')),[],'the spots stay private to the complaint');
});

test('The older single-spot fields still work, and bad or too many spots are rejected',async()=>{
 const single=await ok(student.post('/complaints',form({twinId:'t1',markerX:'5',markerY:'6',markerZ:'7',markerNote:'Old form'})),201);
 assert.deepEqual((await ok(student.get('/complaints/'+single.id))).spots.map((s:any)=>[s.x,s.note]),[[5,'Old form']]);
 const none=await ok(student.post('/complaints',form({twinId:'t1'})),201);assert.deepEqual((await ok(student.get('/complaints/'+none.id))).spots,[]);
 const before=one('SELECT count(*) AS n FROM complaints').n;
 const bad=async(fields:Record<string,string>)=>{const r=await student.post('/complaints',form(fields));assert.equal(r.status,400,JSON.stringify(fields));return ((await r.json()) as any).error as string;};
 assert.match(await bad({twinId:'t1',spots:JSON.stringify(Array.from({length:MAX_SPOTS+1},(_,i)=>({x:i,y:0,z:0})))}),/at most 10/);
 await bad({twinId:'t1',spots:'not json'});
 await bad({twinId:'t1',spots:JSON.stringify([{x:1,y:2}])});
 await bad({twinId:'t1',spots:JSON.stringify([{x:'1e9',y:0,z:0}])});
 await bad({room:'Lab',spots:JSON.stringify([{x:1,y:1,z:1}])}); // spots need a Digital Twin room
 assert.equal(one('SELECT count(*) AS n FROM complaints').n,before,'nothing was created');
});

test('Maintenance removes cubes one at a time; "Yes" closes the complaint only after the last cube, and "No" brings that cube back',async()=>{
 const {id}=await ok(student.post('/complaints',form({twinId:'t1',spots:three})),201);await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 const spots=(await ok(maintenance.get('/complaints/'+id))).spots;
 assert.equal((await student.post(`/complaints/${id}/spots/${spots[0].id}/remove`,{})).status,403,'only the Maintenance Head removes');
 assert.equal((await maintenance.post(`/complaints/${id}/spots/does-not-exist/remove`,{})).status,400);
 // Cube 1: removed, answered "fixed" -> the complaint stays open, because cubes 2 and 3 are still there.
 assert.equal((await ok(maintenance.post(`/complaints/${id}/spots/${spots[0].id}/remove`,{reason:'Fan oiled'}))).remaining,2);
 assert.equal((await maintenance.post(`/complaints/${id}/spots/${spots[0].id}/remove`,{})).status,409);
 let c=await ok(student.get('/complaints/'+id));assert.ok(c.spots[0].removed_at);assert.equal(c.spots[1].removed_at,null);assert.equal(c.marker_removed_at,null,'not every cube is removed');
 let [ask]=await ok(student.get('/cube-removals'));assert.equal(ask.text,'Fan grinding');
 assert.equal((await ok(student.post(`/cube-removals/${ask.id}/respond`,{fixed:true}))).closed,false);
 assert.notEqual((await ok(student.get('/complaints/'+id))).status,'Closed');
 // Cube 2: removed, answered "not fixed" -> that cube comes back.
 await ok(maintenance.post(`/complaints/${id}/spots/${spots[1].id}/remove`,{}));
 [ask]=(await ok(student.get('/cube-removals'))).filter((r:any)=>r.response===null);assert.equal(ask.text,'Several faults','a cube without a note is described by the complaint title');
 assert.equal((await ok(student.post(`/cube-removals/${ask.id}/respond`,{fixed:false,comment:'Still broken'}))).restored,true);
 c=await ok(student.get('/complaints/'+id));assert.equal(c.spots[1].removed_at,null,'cube 2 is back');assert.ok(c.spots[0].removed_at,'cube 1 stays removed');
 // Cubes 2 and 3 removed; answering "fixed" for 2 while 3 still awaits an answer keeps the complaint open; answering 3 closes it.
 await ok(maintenance.post(`/complaints/${id}/spots/${spots[1].id}/remove`,{}));
 await ok(maintenance.post(`/complaints/${id}/spots/${spots[2].id}/remove`,{}));
 assert.ok((await ok(student.get('/complaints/'+id))).marker_removed_at,'every cube is removed');
 const open=(await ok(student.get('/cube-removals'))).filter((r:any)=>r.response===null);assert.equal(open.length,2);
 const two=open.find((r:any)=>r.text==='Several faults'),last=open.find((r:any)=>r.text==='Light flickers');
 assert.equal((await ok(student.post(`/cube-removals/${two.id}/respond`,{fixed:true}))).closed,false,'cube 3 is still waiting for an answer');
 assert.equal((await ok(student.post(`/cube-removals/${last.id}/respond`,{fixed:true}))).closed,true,'the last answer closes the complaint');
 assert.equal((await ok(student.get('/complaints/'+id))).status,'Closed');
});

test('Cubes marked on a complaint show in the room\'s Digital Twin, but only to people who may open that complaint',async()=>{
 run("INSERT INTO departments VALUES('ece','Electronics')");run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)','x','User x','x@campus.test',hashPassword(password),'HOD','ece','X');
 const otherHod=await login('x@campus.test');
 const seen=async(c:Client)=>((await ok(c.get('/twins/t1/complaint-spots'))) as any[]).filter(s=>s.title==='Visible cubes');
 const f=form({twinId:'t1',spots:three});f.set('title','Visible cubes');
 const {id,number}=await ok(student.post('/complaints',f),201);const code='CMP-'+String(one('SELECT number FROM complaints WHERE id=?',id).number).padStart(4,'0');
 const mine=await seen(student);assert.deepEqual(mine.map(s=>s.label),[`${code} · spot 1`,`${code} · spot 2`,`${code} · spot 3`]);
 assert.deepEqual(mine.map(s=>[s.x,s.y,s.z]),[[1,1,1],[2,0.5,-1],[-3,2,4]]);assert.equal(mine[0].error,'Fan grinding');assert.equal(mine[1].error,'Visible cubes','a cube without a note is labelled with the complaint title');
 assert.equal((await seen(hod)).length,3,'the department HoD sees them');
 assert.equal((await seen(other)).length,3,'a classmate (a CR of the same department) sees them too');
 run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)','y','User y','y@campus.test',hashPassword(password),'STUDENT','ece','Y');const otherDeptStudent=await login('y@campus.test');
 assert.equal((await seen(otherDeptStudent)).length,0,'a student of another department does not');assert.equal((await seen(otherHod)).length,0,'nor does another department\'s HoD');
 assert.equal((await seen(maintenance)).length,0,'a Maintenance Head sees them only after the HoD approves');
 await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));assert.equal((await seen(maintenance)).length,3);
 assert.deepEqual(await ok(other.get('/twins/t1/markers')),[],'they are still not shared cubes');
 // A removed cube disappears from the room view; so does a complaint that is closed or rejected.
 const spots=(await ok(maintenance.get('/complaints/'+id))).spots;await ok(maintenance.post(`/complaints/${id}/spots/${spots[0].id}/remove`,{}));
 assert.equal((await seen(student)).length,2);
 assert.equal((await student.get('/twins/nope/complaint-spots')).status,404);
 const g=form({twinId:'t1',spots:three});g.set('title','Visible cubes');const rejected=await ok(student.post('/complaints',g),201);assert.equal((await seen(student)).length,5);
 await ok(hod.post(`/complaints/${rejected.id}/hod`,{action:'reject',reason:'Duplicate'}));assert.equal((await seen(student)).length,2,'a rejected complaint\'s cubes are not shown');
});

test('Cubes from a complaint the HoD raised (as a complainant) show in the Digital Twin for the HoD and the department\'s CRs, not other departments',async()=>{
 const seenBy=async(c:Client)=>((await ok(c.get('/twins/t1/complaint-spots'))) as any[]).filter(s=>s.title==='HoD found a fault');
 const asComplainant=await ok(hod.post('/auth/portal',{portal:'STUDENT'}));assert.equal(asComplainant.user.role,'STUDENT');
 const f=form({twinId:'t1',spots:JSON.stringify([{x:4,y:1,z:2,note:'Window handle broken'}])});f.set('title','HoD found a fault');
 const {id}=await ok(hod.post('/complaints',f),201);
 // While the HoD is still in the Complainant portal, and after returning to the HoD portal: the cube is theirs either way.
 assert.equal((await seenBy(hod)).length,1,'visible to the HoD in the Complainant portal');
 await ok(hod.post('/auth/portal',{portal:'HOD'}));assert.equal((await seenBy(hod)).length,1,'and in the HoD portal');
 assert.deepEqual((await seenBy(student)).map(s=>[s.error,s.x]),[['Window handle broken',4]],'a CR of the same department sees the HoD\'s cube');
 assert.equal((await seenBy(other)).length,1,'every CR of the department does');
 const outsiderHod=await login('x@campus.test'),outsiderCr=await login('y@campus.test');
 assert.equal((await seenBy(outsiderHod)).length+(await seenBy(outsiderCr)).length,0,'people of another department do not');
 assert.equal((await seenBy(maintenance)).length,0,'a Maintenance Head only after approval');await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));assert.equal((await seenBy(maintenance)).length,1);
 assert.deepEqual(await ok(student.get('/twins/t1/markers')),[],'still not a shared cube');
});

test('The older remove route takes the first cube still showing',async()=>{
 const {id}=await ok(student.post('/complaints',form({twinId:'t1',spots:three})),201);await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 for(const remaining of [2,1,0])assert.equal((await ok(maintenance.post(`/complaints/${id}/spot/remove`,{}))).remaining,remaining);
 assert.equal((await maintenance.post(`/complaints/${id}/spot/remove`,{})).status,409);
});
