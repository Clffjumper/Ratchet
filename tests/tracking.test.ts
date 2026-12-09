import sharp from 'sharp';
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
const {sweepDelays}=await import('../server/progress.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>;put:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie')!.split(';')[0];const {csrf}=await r.json() as any;
 const send=(method:string)=>(url:string,body:any)=>fetch(base+url,{method,headers:{cookie,'X-CSRF-Token':csrf,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:JSON.stringify(body)});
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:send('POST'),put:send('PUT')};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
let student:Client,hod:Client,maintenance:Client,other:Client;
const png=await sharp({create:{width:320,height:240,channels:3,background:'#dddddd'}}).png().toBuffer();
function complaint(){const f=new FormData();f.set('title','Flickering tube light');f.set('description','The tube light in Lab 3 flickers constantly.');f.set('building','Block B');f.set('floor','1');f.set('room','Lab 3');return f;}
const stage=(t:any,key:string)=>t.stages.find((s:any)=>s.key===key);
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science')");
 for(const [id,role] of [['s','STUDENT'],['h','HOD'],['m','MAINTENANCE_HEAD'],['t','TECHNICIAN'],['o','STUDENT']]){run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,'cse',id.toUpperCase());if(role==='TECHNICIAN')run('INSERT INTO technicians VALUES(?,?)',id,'Electrical');}
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,hod,maintenance,other]=await Promise.all(['s','h','m','o'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('Tracking follows real workflow stages, hides internal remarks and supports feedback/reopen through HoD',async()=>{
 const {id}=await ok(student.post('/complaints',complaint()),201);
 await new Promise(r=>setTimeout(r,50)); // AI (unconfigured) records its outcome asynchronously
 let t=await ok(student.get(`/complaints/${id}/tracking`));
 assert.equal(t.stages.length,11);assert.equal(stage(t,'submitted').state,'complete');assert.equal(stage(t,'ai').state,'skipped');
 assert.equal(t.current.key,'hod_review');assert.equal(t.percent,Math.round(2/11*100));assert.equal(t.estimate.kind,'estimate');
 assert.equal((await other.get(`/complaints/${id}/tracking`)).status,404);assert.equal((await maintenance.get(`/complaints/${id}/tracking`)).status,404);

 await ok(hod.post(`/complaints/${id}/hod`,{action:'approve',reason:'Approved.'}));
 await ok(maintenance.post(`/complaints/${id}/severity`,{severity:'Minor',category:'Electrical',reason:'Tube replacement.'}));
 await ok(maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t'],instructions:'SECRET: master key in cabinet 4.'}));
 t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(t.current.key,'scheduled');assert.equal(stage(t,'assigned').state,'complete');
 assert.ok(!JSON.stringify(t).includes('SECRET'),'internal instructions must not reach the complainant');
 assert.ok(!JSON.stringify(await ok(student.get('/complaints/'+id))).includes('SECRET'));
 assert.ok(JSON.stringify(await ok(hod.get(`/complaints/${id}/tracking`))).includes('SECRET'));
 assert.equal(t.technicians[0].name,'User t');assert.equal(t.technicians[0].id,undefined);

 assert.equal((await student.post(`/complaints/${id}/schedule`,{scheduledFor:new Date(Date.now()+86400000).toISOString()})).status,403);
 const visit=new Date(Date.now()+3600000).toISOString();const due=new Date(Date.now()+2*86400000).toISOString();
 await ok(maintenance.post(`/complaints/${id}/schedule`,{scheduledFor:visit,estimatedCompletion:due,note:'Visit after lab hours.'}));
 t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(stage(t,'scheduled').state,'complete');assert.equal(t.estimate.kind,'committed');assert.equal(t.schedule.scheduledFor,visit);
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'accept'}));
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'start',note:'On site.'}));
 const evidence=new FormData();evidence.set('entries',JSON.stringify([{body:'Before: tube blackened at ends.',phase:'before'},{body:'INTERNAL: invoice pending',visibility:'staff'}]));evidence.append('files',new Blob([png],{type:'image/png'}),'before.png');evidence.set('annotations','[]');
 await ok(maintenance.post(`/complaints/${id}/updates`,evidence));
 t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(t.current.key,'in_progress');assert.equal(t.evidence[0].phase,'before');
 assert.ok(!JSON.stringify(t).includes('INTERNAL'));assert.ok(!JSON.stringify(await ok(student.get('/complaints/'+id))).includes('INTERNAL'));
 const staffView=await ok(hod.get(`/complaints/${id}/tracking`));assert.ok(staffView.activity.some((a:any)=>a.staffOnly&&a.remarks.includes('INTERNAL')));
 assert.ok(t.activity.some((a:any)=>a.title==='Technician User t started work'&&a.role==='Maintenance Head'));

 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'complete',note:'Tube and starter replaced.'}));
 t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(t.current.key,'verification');assert.equal(stage(t,'completed').state,'complete');
 await ok(maintenance.post(`/complaints/${id}/status`,{status:'Resolved',note:'Light verified steady.'}));
 t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(t.percent,100);assert.equal(t.current,null);assert.equal(t.delay.level,'none');assert.ok(t.canGiveFeedback);
 assert.equal((await hod.post(`/complaints/${id}/feedback`,{fixed:true})).status,403);
 assert.equal((await student.post(`/complaints/${id}/feedback`,{fixed:false})).status,400);
 await ok(student.post(`/complaints/${id}/feedback`,{fixed:false,rating:2,comments:'Still flickers in the evening.'}));
 t=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(t.status,'Pending HoD Review');assert.equal(t.current.key,'hod_review');assert.equal(stage(t,'hod_approved').state,'pending');assert.equal(t.percent,Math.round(2/11*100));
 assert.equal((await student.post(`/complaints/${id}/feedback`,{fixed:true})).status,409);
 assert.ok(t.activity.some((a:any)=>a.title==='Complaint reopened for HoD review'));
 // A reopened complaint must go through HoD approval again before maintenance can continue.
 assert.equal((await maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t']})).status,409);
});

test('Progress history is permanent, list endpoint is role-scoped, SLA is HoD-configurable',async()=>{
 const {id}=await ok(student.post('/complaints',complaint()),201);
 assert.throws(()=>run('DELETE FROM progress_events WHERE complaint_id=?',id),/permanent/);
 assert.throws(()=>run("UPDATE progress_events SET remarks='x' WHERE complaint_id=?",id),/permanent/);
 const mine=await ok(student.get('/tracking'));assert.ok(mine.items.every((c:any)=>c.student_name===undefined));
 assert.equal((await ok(other.get('/tracking'))).items.length,0);assert.ok((await ok(hod.get('/tracking'))).items.length>=2);
 assert.equal((await student.put('/sla',{rules:{hod_review:1}})).status,403);assert.equal((await maintenance.put('/sla',{rules:{hod_review:1}})).status,403);
 assert.equal((await hod.put('/sla',{rules:{hod_review:0}})).status,400);
 await ok(hod.put('/sla',{rules:{hod_review:2}}));assert.equal((await ok(hod.get('/sla'))).find((r:any)=>r.key==='hod_review').hours,2);
});

test('Delay detection evaluates the current stage against its SLA and flags each delay once',async()=>{
 const {id}=await ok(student.post('/complaints',complaint()),201);
 let t=await ok(hod.get(`/complaints/${id}/tracking`));assert.equal(t.delay.level,'on_track');assert.equal(t.delay.responsible,'Head of Department');
 const realNow=Date.now;Date.now=()=>realNow()+3*3600000; // HoD review SLA was set to 2h above
 try{
  t=await ok(hod.get(`/complaints/${id}/tracking`));assert.equal(t.delay.level,'delayed');assert.equal(stage(t,'hod_review').state,'delayed');assert.ok(t.delay.overdueMs>0);
  const sent:any[]=[];const n=sweepDelays((cid,users,message)=>sent.push({cid,users,message}));
  assert.ok(n>=1);const mine=sent.find(s=>s.cid===id);assert.ok(mine.users.includes('h'));assert.ok(!mine.users.includes('m'),'maintenance cannot be alerted before approval');
  assert.equal(sweepDelays(()=>{}),0,'a delay is flagged only once per stage entry');
  const s=await ok(student.get(`/complaints/${id}/tracking`));assert.equal(s.delay.level,'delayed');assert.ok(!s.activity.some((a:any)=>a.title.startsWith('Delay flagged')),'system flags are staff-only');
 }finally{Date.now=realNow;}
 // Elapsed time alone is not a delay: once approved the new stage starts its own clock.
 await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 t=await ok(hod.get(`/complaints/${id}/tracking`));assert.equal(t.delay.key,'assignment');assert.equal(t.delay.level,'on_track');
 assert.ok(one("SELECT count(*) AS n FROM progress_events WHERE complaint_id=? AND action='delay_flagged'",id).n===1);
});
