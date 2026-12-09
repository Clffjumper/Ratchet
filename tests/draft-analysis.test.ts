import sharp from 'sharp';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {createServer,type Server} from 'node:http';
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
let student:Client,hod:Client;
const png=await sharp({create:{width:320,height:240,channels:3,background:'#dddddd'}}).png().toBuffer();
function draft(withImage=true){const f=new FormData();f.set('title','Fan not working');f.set('description','The ceiling fan in Classroom 204 stopped and smells burnt.');if(withImage){f.append('files',new Blob([png],{type:'image/png'}),'fan.png');f.set('annotations',JSON.stringify([[{id:'p1',kind:'pointer',x:.5,y:.4,note:'Fan 3'}]]));}return f;}
const fixture={summary:'A ceiling fan in Classroom 204 has stopped working and gives off a burnt smell.',category:'Electrical',severity:'Major',keyPoints:['Fan stopped','Burnt smell reported'],photoObservations:'One photograph with a marker on the fan.',missingDetails:['Since when the fan has been faulty'],safetyConcern:true};
const counts=()=>({complaints:one('SELECT count(*) AS n FROM complaints').n,events:one('SELECT count(*) AS n FROM progress_events').n,analyses:one('SELECT count(*) AS n FROM ai_analyses').n,files:one('SELECT count(*) AS n FROM complaint_images').n});
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science')");
 for(const [id,role] of [['s','STUDENT'],['h','HOD']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,'cse',id.toUpperCase());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,hod]=await Promise.all(['s','h'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('Draft analyser: unavailable without a provider, student-only, and never stores anything',async()=>{
 assert.equal((await fetch(base+'/complaints/analyse-draft',{method:'POST'})).status,401);
 assert.equal((await hod.post('/complaints/analyse-draft',draft())).status,403);
 assert.equal((await hod.get('/analyser/status')).status,403);
 assert.equal(((await (await student.get('/analyser/status')).json()) as any).configured,false);
 const before=counts();
 const r=await student.post('/complaints/analyse-draft',draft());assert.equal(r.status,503);assert.match(((await r.json()) as any).error,/not configured/);
 assert.equal((await student.post('/complaints/analyse-draft',new FormData())).status,400,'an empty draft is rejected');
 assert.deepEqual(counts(),before);
});

test('Draft analyser: sends title, description and annotated photos to the provider and returns a validated summary',async()=>{
 let captured:any=null;let mode:'ok'|'malformed'|'down'='ok';
 const provider=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;captured=JSON.parse(raw);res.setHeader('Content-Type','application/json');
  if(mode==='down'){res.statusCode=503;res.end('{}');return;}
  res.end(JSON.stringify({choices:[{message:{content:mode==='ok'?JSON.stringify(fixture):'{"category":"Invented","severity":"Critical"}'}}]}));});
 provider.listen(0,'127.0.0.1');await new Promise<void>(r=>provider.once('listening',r));
 process.env.AI_API_KEY='fixture-key';process.env.AI_BASE_URL=`http://127.0.0.1:${(provider.address() as any).port}`;process.env.AI_MODEL='fixture-model';
 try{
  assert.equal(((await (await student.get('/analyser/status')).json()) as any).configured,true);
  const before=counts();
  const ok=await student.post('/complaints/analyse-draft',draft());assert.equal(ok.status,200);const body=await ok.json() as any;
  assert.equal(body.summary,fixture.summary);assert.equal(body.category,'Electrical');assert.equal(body.safetyConcern,true);assert.ok(body.analysedAt);
  const user=captured.messages.find((m:any)=>m.role==='user').content;
  assert.ok(user[0].text.includes('Fan not working')&&user[0].text.includes('smells burnt'),'title and description are sent');
  assert.ok(user.filter((p:any)=>p.type==='image_url').length>=2,'original and annotated photo are sent');
  assert.ok(JSON.stringify(user).includes('Fan 3'),'annotation notes are sent');
  assert.equal(captured.model,'fixture-model');assert.equal(captured.response_format.type,'json_object');
  // Text-only drafts work without photos.
  const noPhoto=await student.post('/complaints/analyse-draft',draft(false));assert.equal(noPhoto.status,200);
  assert.equal(captured.messages.find((m:any)=>m.role==='user').content.filter((p:any)=>p.type==='image_url').length,0);
  // Invalid provider output or an outage never becomes a fabricated summary.
  mode='malformed';assert.equal((await student.post('/complaints/analyse-draft',draft())).status,502);
  mode='down';assert.equal((await student.post('/complaints/analyse-draft',draft())).status,502);
  // Bad uploads are still rejected before any provider call.
  const bad=draft(false);bad.append('files',new Blob(['not a png'],{type:'image/png'}),'fake.png');mode='ok';assert.equal((await student.post('/complaints/analyse-draft',bad)).status,400);
  assert.deepEqual(counts(),before,'analysing a draft must not create a complaint, event, analysis or file');
 }finally{delete process.env.AI_API_KEY;delete process.env.AI_BASE_URL;delete process.env.AI_MODEL;provider.closeAllConnections();await new Promise<void>(r=>provider.close(()=>r()));}
});
