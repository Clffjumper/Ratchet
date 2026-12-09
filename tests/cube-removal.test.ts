import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import type {Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app}=await import('../server/app.js');
const {run,one,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie')!.split(';')[0];const {csrf}=await r.json() as any;
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,body)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:JSON.stringify(body)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
let student:Client,other:Client,hod:Client,maintenance:Client,outsider:Client;
const markers=async(c:Client)=>(await ok(c.get('/twins/t1/markers'))) as any[];
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,dept] of [['s','STUDENT','cse'],['o','STUDENT','cse'],['h','HOD','cse'],['m','MAINTENANCE_HEAD','cse'],['t','TECHNICIAN','cse'],['m2','MAINTENANCE_HEAD','ece']]){run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,dept,id.toUpperCase());if(role==='TECHNICIAN')run('INSERT INTO technicians VALUES(?,?)',id,'Electrical');}
 run('INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','t1','cse','LH','2','LH202','','x.glb','x.glb',1,'h',new Date().toISOString());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,other,hod,maintenance,outsider]=await Promise.all(['s','o','h','m','m2'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('Maintenance removes a shared cube immediately; the student who placed it answers Yes',async()=>{
 const {id}=await ok(student.post('/twins/t1/markers',{x:1,y:1,z:1,error:'Broken bench'}),201);
 assert.equal((await student.post(`/twins/t1/markers/${id}/remove`,{})).status,403,'students cannot remove');
 assert.equal((await hod.post(`/twins/t1/markers/${id}/remove`,{})).status,403,'only the Maintenance Head removes');
 assert.equal((await outsider.get('/twins/t1/markers')).status,200,'Maintenance Heads belong to no department: one with a different home department still works here');
 const removed=await ok(maintenance.post(`/twins/t1/markers/${id}/remove`,{reason:'Bench replaced'}));assert.equal(removed.studentAsked,true);
 assert.ok(!(await markers(other)).some(m=>m.id===id),'hidden for everyone straight away');
 assert.equal((await maintenance.post(`/twins/t1/markers/${id}/remove`,{})).status,409);
 assert.ok(one('SELECT removed_at FROM digital_twin_markers WHERE id=?',id).removed_at,'soft-deleted, not erased');
 const [ask]=await ok(student.get('/cube-removals'));assert.equal(ask.response,null);assert.equal(ask.reason,'Bench replaced');assert.equal(ask.kind,'shared');assert.equal(ask.text,'Broken bench');
 assert.equal((await ok(other.get('/cube-removals'))).length,0,'only the student who placed it is asked');
 assert.equal((await other.post(`/cube-removals/${ask.id}/respond`,{fixed:true})).status,404);
 assert.equal((await maintenance.post(`/cube-removals/${ask.id}/respond`,{fixed:true})).status,403);
 await ok(student.post(`/cube-removals/${ask.id}/respond`,{fixed:true}));
 assert.equal((await student.post(`/cube-removals/${ask.id}/respond`,{fixed:false})).status,409,'answered once');
 assert.ok(!(await markers(student)).some(m=>m.id===id),'Yes keeps it removed');
 assert.equal((await ok(hod.get('/cube-removals')))[0].response,'fixed','staff see the answer');
});

test('Answering No puts the shared cube back; a cube placed by staff asks nobody',async()=>{
 const {id}=await ok(student.post('/twins/t1/markers',{x:2,y:1,z:1,error:'Leaking tap'}),201);
 await ok(maintenance.post(`/twins/t1/markers/${id}/remove`,{}));
 const ask=(await ok(student.get('/cube-removals'))).find((r:any)=>r.text==='Leaking tap');
 assert.equal((await student.post(`/cube-removals/${ask.id}/respond`,{fixed:false,reopen:true,comment:'x'})).status,400,'a shared cube has no complaint to reopen');
 const answer=await ok(student.post(`/cube-removals/${ask.id}/respond`,{fixed:false,comment:'Still dripping'}));assert.equal(answer.restored,true);
 assert.ok((await markers(other)).some(m=>m.id===id),'the cube is visible again');
 const staffCube=await ok(hod.post('/twins/t1/markers',{x:3,y:1,z:1,error:'Staff note'}),201);
 const r=await ok(maintenance.post(`/twins/t1/markers/${staffCube.id}/remove`,{}));assert.equal(r.studentAsked,false);
 assert.ok(!(await ok(student.get('/cube-removals'))).some((x:any)=>x.text==='Staff note'));
});

test('A complaint spot can be removed; answering No on a resolved complaint reopens it for HoD review',async()=>{
 const f=new FormData();for(const [k,v] of Object.entries({title:'Fan dead',description:'Ceiling fan stopped.',twinId:'t1',building:'LH',floor:'2',markerX:'4',markerY:'2',markerZ:'-1',markerNote:'Fan above bench 3'}))f.set(k,v);
 const {id}=await ok(student.post('/complaints',f),201);
 assert.equal((await maintenance.post(`/complaints/${id}/spot/remove`,{})).status,404,'maintenance cannot see it before HoD approval');
 await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 await ok(maintenance.post(`/complaints/${id}/severity`,{severity:'Major',category:'Electrical'}));
 await ok(maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t']}));
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'accept'}));
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'start',note:'On it'}));
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'complete',note:'Capacitor replaced'}));
 await ok(maintenance.post(`/complaints/${id}/status`,{status:'Resolved',note:'Verified'}));
 await ok(maintenance.post(`/complaints/${id}/spot/remove`,{reason:'Fan repaired'}));
 let c=await ok(student.get('/complaints/'+id));assert.ok(c.marker_removed_at);
 const t=await ok(student.get(`/complaints/${id}/tracking`));assert.ok(t.activity.some((a:any)=>a.title==='Maintenance removed the marked Energon cube'),'visible in the permanent history');
 const ask=(await ok(student.get('/cube-removals'))).find((r:any)=>r.complaintId===id);assert.equal(ask.canReopen,true);assert.equal(ask.kind,'complaint');assert.equal(ask.text,'Fan above bench 3','the student sees their own spot note');
 assert.equal((await student.post(`/cube-removals/${ask.id}/respond`,{fixed:false,reopen:true})).status,400,'reopening needs a reason');
 const answer=await ok(student.post(`/cube-removals/${ask.id}/respond`,{fixed:false,reopen:true,comment:'Fan stopped again tonight'}));assert.equal(answer.reopened,true);
 c=await ok(student.get('/complaints/'+id));assert.equal(c.status,'Pending HoD Review','back through HoD approval');assert.equal(c.marker_removed_at,null,'spot restored');
 assert.equal((await maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t']})).status,409,'maintenance must wait for the HoD again');
});

test('"Yes, it\'s fixed" closes the complaint, even before work started; skipped stages are shown honestly',async()=>{
 const f=new FormData();for(const [k,v] of Object.entries({title:'Switch sparks',description:'Wall switch sparks.',twinId:'t1',building:'LH',floor:'2',markerX:'2',markerY:'1',markerZ:'-3'}))f.set(k,v);
 const {id}=await ok(student.post('/complaints',f),201);await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 await ok(maintenance.post(`/complaints/${id}/spot/remove`,{reason:'Switch replaced'}));
 const ask=(await ok(student.get('/cube-removals'))).find((r:any)=>r.complaintId===id);
 const answer=await ok(student.post(`/cube-removals/${ask.id}/respond`,{fixed:true}));assert.equal(answer.closed,true);
 const t=await ok(student.get(`/complaints/${id}/tracking`));
 assert.equal(t.status,'Closed');assert.equal(t.percent,100);assert.equal(t.current,null);assert.equal(t.canGiveFeedback,false,'not asked a second time');
 assert.equal(t.stages.find((s:any)=>s.key==='assigned').state,'skipped','no technician was assigned, so the stage is skipped, not completed');
 assert.equal(t.stages.find((s:any)=>s.key==='resolved').state,'complete');
 assert.ok(t.activity.some((a:any)=>a.title==='Complainant confirmed the fix. Complaint closed'));
 assert.ok((await ok(hod.get('/notifications'))).some((n:any)=>n.message.startsWith('Complaint closed')),'the HoD is told');
});

test('"Yes" in the tracking feedback form closes a resolved complaint',async()=>{
 const f=new FormData();for(const [k,v] of Object.entries({title:'Door hinge',description:'Door hinge broken.',building:'B',floor:'1',room:'R1'}))f.set(k,v);
 const {id}=await ok(student.post('/complaints',f),201);await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 await ok(maintenance.post(`/complaints/${id}/severity`,{severity:'Minor',category:'Carpentry'}));await ok(maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t']}));
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'accept'}));await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'start',note:'x'}));
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'complete',note:'Hinge replaced'}));await ok(maintenance.post(`/complaints/${id}/status`,{status:'Resolved',note:'OK'}));
 await ok(student.post(`/complaints/${id}/feedback`,{fixed:true,rating:5}));
 const t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(t.status,'Closed');assert.equal(t.percent,100);
 assert.equal(t.stages.find((s:any)=>s.key==='verification').state,'complete','real verification is still shown as completed');
});

test('The Maintenance Head can close a complaint at any active stage, with a note',async()=>{
 const f=new FormData();for(const [k,v] of Object.entries({title:'Window latch',description:'Latch broken.',building:'B',floor:'1',room:'R2'}))f.set(k,v);
 const {id}=await ok(student.post('/complaints',f),201);
 assert.equal((await maintenance.post(`/complaints/${id}/status`,{status:'Closed',note:'x'})).status,404,'not before HoD approval');
 await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));await ok(maintenance.post(`/complaints/${id}/severity`,{severity:'Minor',category:'Carpentry'}));await ok(maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t']}));
 assert.equal((await hod.post(`/complaints/${id}/status`,{status:'Closed',note:'x'})).status,403,'the HoD cannot close');
 assert.equal((await student.post(`/complaints/${id}/status`,{status:'Closed',note:'x'})).status,403,'the student cannot use this route');
 assert.equal((await maintenance.post(`/complaints/${id}/status`,{status:'Closed',note:''})).status,400,'a note is required');
 await ok(maintenance.post(`/complaints/${id}/status`,{status:'Closed',note:'Latch already fixed by the department.'}));
 const t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(t.status,'Closed');assert.equal(t.percent,100);
 assert.equal(t.stages.find((s:any)=>s.key==='in_progress').state,'skipped');assert.ok(t.activity.some((a:any)=>a.title==='Maintenance Head closed the complaint early'));
 assert.ok((await ok(student.get('/notifications'))).some((n:any)=>n.complaint_id===id&&n.message.startsWith('Complaint closed')),'the student is told');
 assert.equal((await maintenance.post(`/complaints/${id}/status`,{status:'Closed',note:'again'})).status,409,'cannot close twice');
});

test('On a complaint that is still open, No restores the spot without reopening',async()=>{
 const f=new FormData();for(const [k,v] of Object.entries({title:'Light flickers',description:'Tube light flickers.',twinId:'t1',building:'LH',floor:'2',markerX:'1',markerY:'3',markerZ:'-2'}))f.set(k,v);
 const {id}=await ok(student.post('/complaints',f),201);await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 await ok(maintenance.post(`/complaints/${id}/spot/remove`,{}));
 const ask=(await ok(student.get('/cube-removals'))).find((r:any)=>r.complaintId===id);assert.equal(ask.canReopen,false);
 assert.equal((await student.post(`/cube-removals/${ask.id}/respond`,{fixed:false,reopen:true,comment:'still'})).status,409);
 await ok(student.post(`/cube-removals/${ask.id}/respond`,{fixed:false}));
 const c=await ok(student.get('/complaints/'+id));assert.equal(c.status,'Awaiting Maintenance Assignment');assert.equal(c.marker_removed_at,null);
});
