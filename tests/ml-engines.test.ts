import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {createServer,type Server} from 'node:http';
import path from 'node:path';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app}=await import('../server/app.js');

const {run,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string,ml:Server,mlUrl:string;
const password='Campus-Test-Password!26';
type Client={get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie')!.split(';')[0];const {csrf}=await r.json() as any;
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
// A real 1x1 PNG, so the server's image validation accepts it.
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==','base64');
const goodAnswer={suggested_category:'Electrical',suggested_severity:'Major',safety_concern:{show:true,title:'Possible safety concern',message:'x'},summary:'The complainant reports sparks.',
 key_points:['Issue: sparks.','Photo: no cracks.'],what_photos_show:'The photo shows no cracks.',missing_details:['Exact room number'],
 duplicate_check:{is_duplicate:true,matching_complaint_id:'CMP-0001',similarity:0.81},details:{severity_reasons:['it mentions sparking']}};
let answer:any=goodAnswer,lastBody='';
function draft(fields:Record<string,string>={},photo=true){const f=new FormData();f.set('title','Sparks from socket');f.set('description','There are sparks when I plug in my charger.');for(const [k,v] of Object.entries(fields))f.set(k,v);if(photo)f.append('files',new Blob([new Uint8Array(PNG)],{type:'image/png'}),'socket.png');f.set('annotations','[[]]');return f;}
let student:Client;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,dept] of [['s','STUDENT','cse'],['y','STUDENT','ece']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,dept,id.toUpperCase());
 const add=(n:number,title:string,dept:string,student:string,status:string)=>run('INSERT INTO complaints(id,number,title,description,building,floor,room,student_id,department_id,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)','c'+n,n,title,title+' details','LH','1','LH 101',student,dept,status,new Date().toISOString(),new Date().toISOString());
 add(1,'Socket sparking in LH 101','cse','s','Pending HoD Review');add(2,'Old fixed fan','cse','s','Closed');add(3,'Secret ECE problem','ece','y','Pending HoD Review');
 ml=createServer((req,res)=>{const parts:Buffer[]=[];req.on('data',c=>parts.push(c));req.on('end',()=>{lastBody=Buffer.concat(parts).toString('latin1');
  if(req.url==='/health'){res.writeHead(200,{'Content-Type':'application/json'});res.end('{"status":"ok"}');return;}
  if(req.url!=='/analyze-report'){res.writeHead(404);res.end();return;}res.writeHead(typeof answer==='number'?answer:200,{'Content-Type':'application/json'});res.end(JSON.stringify(typeof answer==='number'?{detail:'nope'}:answer));});});
 await new Promise<void>(r=>ml.listen(0,'127.0.0.1',r));mlUrl=`http://127.0.0.1:${(ml.address() as any).port}`;
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 student=await login('s@campus.test');
});
after(async()=>{ml.closeAllConnections?.();await new Promise<void>(r=>ml.close(()=>r()));server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('The ML button and the AI (API key) button are separate: neither stands in for the other',async()=>{
 const withEngine=(engine:string)=>draft({engine});
 delete process.env.AI_API_KEY;process.env.ML_SERVICE_URL=mlUrl;answer=goodAnswer;
 // status tells the page which buttons can work
 let s=await ok(student.get('/analyser/status'));assert.equal(s.ml,true);assert.equal(s.ai,false);
 // ML button: always the local model
 const viaMl=await ok(student.post('/complaints/analyse-draft',withEngine('ml')));assert.equal(viaMl.source,'ml');
 // AI button without an API key: refused, and the ML service is NOT used instead
 lastBody='';const noKey=await student.post('/complaints/analyse-draft',withEngine('ai'));assert.equal(noKey.status,503);assert.match(((await noKey.json()) as any).error,/needs an API key/);assert.equal(lastBody,'','the ML service was not called');
 // ML button with the service stopped and a key present: an error, never a silent switch to the AI provider
 process.env.AI_API_KEY='fixture-key';process.env.AI_BASE_URL='http://127.0.0.1:9';process.env.ML_SERVICE_URL='http://127.0.0.1:9';
 s=await ok(student.get('/analyser/status'));assert.equal(s.ml,false);assert.equal(s.ai,true);
 const down=await student.post('/complaints/analyse-draft',withEngine('ml'));assert.equal(down.status,502);assert.match(((await down.json()) as any).error,/ML analyser is not responding/);
 // ML button when no ML service is configured at all
 process.env.ML_SERVICE_URL='';const unset=await student.post('/complaints/analyse-draft',withEngine('ml'));assert.equal(unset.status,503);assert.match(((await unset.json()) as any).error,/ML analyser is not set up/);
 // unknown engine names are rejected
 assert.equal((await student.post('/complaints/analyse-draft',withEngine('magic'))).status,400);
 delete process.env.AI_API_KEY;delete process.env.AI_BASE_URL;
});

