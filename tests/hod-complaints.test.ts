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
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
function form(fields:Record<string,string>){const f=new FormData();f.set('title','Fault');f.set('description','Something is broken.');f.set('building','LH');f.set('floor','1');f.set('room','LH001');for(const [k,v] of Object.entries(fields))f.set(k,v);return f;}
let student:Client,classmate:Client,hod:Client,maintenance:Client,outsiderHod:Client,outsiderCr:Client;
const ids=(list:any[])=>list.map(c=>c.title).sort();
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,dept] of [['s','STUDENT','cse'],['o','STUDENT','cse'],['h','HOD','cse'],['m','MAINTENANCE_HEAD','cse'],['x','HOD','ece'],['y','STUDENT','ece']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,dept,id.toUpperCase());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,classmate,hod,maintenance,outsiderHod,outsiderCr]=await Promise.all(['s','o','h','m','x','y'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('A HoD\'s complaint is readable by the department\'s CRs and tagged "raised by HoD"; ordinary complaints stay private to their owner',async()=>{
 await ok(hod.post('/auth/portal',{portal:'STUDENT'}));
 const {id}=await ok(hod.post('/complaints',form({title:'HoD found a fault',description:'The projector has no signal.'})),201);
 await ok(hod.post('/auth/portal',{portal:'HOD'}));
 const mine=await ok(student.post('/complaints',form({title:'CR fault'})),201);
 const listed=async(c:Client)=>(await ok(c.get('/complaints'))) as any[];
 // The CR and the classmate see the HoD's complaint (and their own), tagged with who raised it.
 const crList=await listed(student);assert.deepEqual(ids(crList),['CR fault','HoD found a fault']);
 assert.equal(crList.find(c=>c.title==='HoD found a fault').raised_by_role,'HOD');assert.equal(crList.find(c=>c.title==='CR fault').raised_by_role,'STUDENT');
 assert.deepEqual(ids(await listed(classmate)),['HoD found a fault'],'a classmate sees the HoD\'s complaint but not the CR\'s');
 assert.deepEqual(ids(await listed(hod)),['CR fault','HoD found a fault'],'the HoD sees both');
 assert.deepEqual(ids(await listed(outsiderCr)),[],'another department\'s CR sees nothing');assert.deepEqual(ids(await listed(outsiderHod)),[]);
 // The CR can open it and read everything the complainant could.
 const detail=await ok(classmate.get('/complaints/'+id));assert.equal(detail.raised_by_role,'HOD');assert.equal(detail.description,'The projector has no signal.');assert.equal(detail.student_name,'User h');
 assert.equal((await classmate.get('/complaints/'+mine.id)).status,404,'but not another CR\'s complaint');
 assert.equal((await outsiderCr.get('/complaints/'+id)).status,404);
 const tracking=(await ok(classmate.get('/tracking'))).items;assert.deepEqual(ids(tracking),['HoD found a fault']);assert.equal(tracking[0].raised_by_role,'HOD');assert.equal(tracking[0].student_name,'User h','the tracking page names the HoD');
 assert.equal((await ok(classmate.get(`/complaints/${id}/tracking`))).raised_by_role,'HOD');
});

test('A CR can read a HoD\'s complaint but cannot reply, give feedback or answer for it',async()=>{
 const {id}=(await ok(hod.get('/complaints'))).find((c:any)=>c.title==='HoD found a fault');
 // The HoD (reviewing their own complaint) asks a question; only the person who raised the complaint may reply.
 await ok(hod.post(`/complaints/${id}/hod`,{action:'clarify',reason:'Which projector?'}));
 const reply=()=>{const f=new FormData();f.set('message','The one in the front.');return f;};
 const refused=await classmate.post(`/complaints/${id}/clarifications`,reply());assert.equal(refused.status,403);assert.match(((await refused.json()) as any).error,/Only the person who raised/);
 assert.equal(one('SELECT count(*) AS n FROM clarifications WHERE complaint_id=? AND kind=?',id,'answer').n,0,'nothing was recorded');
 await ok(hod.post('/auth/portal',{portal:'STUDENT'}));await ok(hod.post(`/complaints/${id}/clarifications`,reply()));await ok(hod.post('/auth/portal',{portal:'HOD'}));
 // Feedback after the complaint is resolved: the owner is offered it, the CR is not and is refused.
 run("UPDATE complaints SET status='Resolved' WHERE id=?",id);
 assert.equal((await ok(classmate.get(`/complaints/${id}/tracking`))).canGiveFeedback,false);
 const feedback=await classmate.post(`/complaints/${id}/feedback`,{fixed:true,rating:5,comments:''});assert.equal(feedback.status,403);
 await ok(hod.post('/auth/portal',{portal:'STUDENT'}));assert.equal((await ok(hod.get(`/complaints/${id}/tracking`))).canGiveFeedback,true,'the HoD who raised it can');
 await ok(hod.post(`/complaints/${id}/feedback`,{fixed:true,rating:5,comments:''}));await ok(hod.post('/auth/portal',{portal:'HOD'}));
 assert.equal(one('SELECT count(*) AS n FROM complaint_feedback WHERE complaint_id=?',id).n,1,'only the owner\'s feedback is recorded');
});

test('A complaint a Maintenance Head raised is tagged, and is not opened up to the CRs',async()=>{
 await ok(maintenance.post('/auth/portal',{portal:'STUDENT'}));
 const {id}=await ok(maintenance.post('/complaints',form({title:'MH found a fault',department:'cse'})),201);await ok(maintenance.post('/auth/portal',{portal:'MAINTENANCE_HEAD'}));
 assert.equal((await ok(hod.get('/complaints'))).find((c:any)=>c.title==='MH found a fault').raised_by_role,'MAINTENANCE_HEAD','the HoD sees the tag');
 assert.equal((await classmate.get('/complaints/'+id)).status,404);assert.ok(!(await ok(classmate.get('/complaints'))).some((c:any)=>c.title==='MH found a fault'));
});
