import sharp from 'sharp';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {createServer,type Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
process.env.COMPLAINT_RATE_LIMIT='1000';
const {app}=await import('../server/app.js');
const {run,one,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
const {hazardsIn}=await import('../server/hazards.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={post:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});const cookie=r.headers.get('set-cookie')!.split(';')[0];const {csrf}=await r.json() as any;
 return {post:(url,body)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:JSON.stringify(body)})};}
let student:Client;
const png=await sharp({create:{width:320,height:240,channels:3,background:'#dddddd'}}).png().toBuffer();
function draft(title:string,description:string,note?:string){const f=new FormData();f.set('title',title);f.set('description',description);f.set('engine','ai');
 if(note){f.append('files',new Blob([png],{type:'image/png'}),'p.png');f.set('annotations',JSON.stringify([[{id:'p1',kind:'pointer',x:.5,y:.4,note}]]));}return f;}
// What a model might answer for the pre-submit card, and for the automatic analysis after submission.
const draftAnswer=(severity:string,safetyConcern:boolean)=>({summary:'A socket problem near the whiteboard.',category:'Electrical',severity,keyPoints:['Socket problem reported'],photoObservations:'No photographs attached.',missingDetails:[],safetyConcern});
const fullAnswer=(severity:string,safetyWarning:boolean)=>({category:'Electrical',severity,identifiedObject:'Socket',reportedIssue:'A problem with a socket.',visualEvidence:'None.',inferences:'None.',recommendedDepartment:'Electrical',summary:'A socket problem.',uncertainty:'Not inspected.',confidence:0.6,needsMoreInformation:false,questions:[],safetyWarning});
let answer:any=draftAnswer('Minor',false);let provider:Server;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science')");
 run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)','s','User s','s@campus.test',hashPassword(password),'STUDENT','cse','S');
 provider=createServer(async(req,res)=>{for await(const _ of req);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(answer)}}]}));});
 provider.listen(0,'127.0.0.1');await new Promise<void>(r=>provider.once('listening',r));
 process.env.AI_API_KEY='fixture-key';process.env.AI_BASE_URL=`http://127.0.0.1:${(provider.address() as any).port}`;process.env.AI_MODEL='fixture-model';
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 student=await login('s@campus.test');
});
after(async()=>{delete process.env.AI_API_KEY;delete process.env.AI_BASE_URL;delete process.env.AI_MODEL;provider.closeAllConnections();await new Promise<void>(r=>provider.close(()=>r()));server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('The shared hazard rules find real hazards and ignore denials',()=>{
 assert.deepEqual(hazardsIn('Sparks and a burning smell from the socket near the whiteboard'),['sparking','burning smell']);
 assert.ok(hazardsIn('Bare wires hanging out of the switch board').includes('exposed or live wires'));
 assert.ok(hazardsIn('Water is leaking onto the socket in the lab').includes('water near electrics'));
 assert.ok(hazardsIn('The ceiling may fall on the students').includes('structural failure'));
 assert.ok(hazardsIn('Gas smell in the chemistry lab').includes('gas leak'));
 for(const calm of ['There are no sparks or smell, just a loose plate','The projector is not working','Bench leg is loose','The wire is not exposed','Tap leaking, not dangerous at all'])assert.deepEqual(hazardsIn(calm),[],calm);
});

test('AI card: a hazard in the complainant\'s words makes it Major with a safety warning, even if the model said Minor',async()=>{
 answer=draftAnswer('Minor',false);
 const r=await student.post('/complaints/analyse-draft',draft('Socket','Sparks and a burning smell from the socket near the whiteboard'));assert.equal(r.status,200);const body:any=await r.json();
 assert.equal(body.severity,'Major');assert.equal(body.safetyConcern,true);assert.equal(body.source,'ai');
 assert.match(body.keyPoints[0],/Safety rule: it mentions sparking, burning smell/);assert.deepEqual(body.severityReasons,['it mentions sparking, burning smell']);
 assert.equal(body.keyPoints.length,2,'the rule adds one key point and keeps the model\'s');assert.equal(body.category,'Electrical','nothing else the model said is changed');
});

test('AI card: no hazard means the model\'s answer is left exactly as it was, and a denial is not a hazard',async()=>{
 answer=draftAnswer('Minor',false);
 const r=await student.post('/complaints/analyse-draft',draft('Socket plate','There are no sparks or smell, only the cover plate is loose.'));const body:any=await r.json();
 assert.equal(body.severity,'Minor');assert.equal(body.safetyConcern,false);assert.deepEqual(body.keyPoints,['Socket problem reported']);assert.equal(body.severityReasons,undefined);
});

test('AI card: the rule only raises severity, and does not repeat itself when the model already got it right',async()=>{
 answer=draftAnswer('Major',true);
 const hazard:any=await (await student.post('/complaints/analyse-draft',draft('Socket','Sparks from the socket'))).json();
 assert.equal(hazard.severity,'Major');assert.deepEqual(hazard.keyPoints,['Socket problem reported'],'already Major with a warning: unchanged');
 const plain:any=await (await student.post('/complaints/analyse-draft',draft('Socket','The cover plate is loose'))).json();
 assert.equal(plain.severity,'Major','a Major answer from the model is never lowered');
});

test('AI card: a hazard written only in a photo note counts too',async()=>{
 answer=draftAnswer('Minor',false);
 const body:any=await (await student.post('/complaints/analyse-draft',draft('Socket','Please check this','exposed wires here'))).json();
 assert.equal(body.severity,'Major');assert.equal(body.safetyConcern,true);
});

test('Analysis after submission uses the same rules: a Minor answer for a hazard is stored as Major with a safety warning',async()=>{
 answer=fullAnswer('Minor',false);
 const f=new FormData();for(const [k,v] of Object.entries({title:'Socket sparking',description:'Sparks and a burning smell from the socket',building:'A',floor:'1',room:'R1'}))f.set(k,v);
 const created=await student.post('/complaints',f);assert.equal(created.status,201);const {id}=await created.json() as any;
 let row:any;for(let i=0;i<50;i++){row=one("SELECT status,result FROM ai_analyses WHERE complaint_id=? AND status='complete'",id);if(row)break;await new Promise(r=>setTimeout(r,100));}
 assert.ok(row,'the analysis completed');const result=JSON.parse(row.result);
 assert.equal(result.severity,'Major');assert.equal(result.safetyWarning,true);assert.match(result.summary,/^Safety rule: it mentions sparking, burning smell/);
 // and a calm complaint is left alone
 const g=new FormData();for(const [k,v] of Object.entries({title:'Loose plate',description:'The cover plate of a switch is loose.',building:'A',floor:'1',room:'R2'}))g.set(k,v);
 const calm=await student.post('/complaints',g);const calmId=(await calm.json() as any).id;
 let calmRow:any;for(let i=0;i<50;i++){calmRow=one("SELECT result FROM ai_analyses WHERE complaint_id=? AND status='complete'",calmId);if(calmRow)break;await new Promise(r=>setTimeout(r,100));}
 const calmResult=JSON.parse(calmRow.result);assert.equal(calmResult.severity,'Minor');assert.equal(calmResult.safetyWarning,false);assert.equal(calmResult.summary,'A socket problem.');
});
