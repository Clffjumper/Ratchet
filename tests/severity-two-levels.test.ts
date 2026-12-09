import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import type {Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app}=await import('../server/app.js');
const {run,one,all,db,id,now,recordEvent,mergeMediumIntoMajor}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
const {twoLevel,severity,aiSchema}=await import('../server/validation.js');
const {mapMlResult,draftSchema}=await import('../server/draft-analysis.js');
const {SLA_DEFAULTS}=await import('../server/progress.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function signIn(email:string):Promise<Client>{
 const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});const body:any=await r.json();const cookie=r.headers.get('set-cookie')!.split(';')[0];const csrf=body.csrf;
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};
}
let student:Client,hod:Client,maintenance:Client,complaintId:string;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('maintenance','Campus Maintenance')");
 for(const [uid,role,d] of [['s','STUDENT','cse'],['h','HOD','cse'],['m','MAINTENANCE_HEAD','maintenance']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',uid,'User '+uid,uid+'@campus.test',hashPassword(password),role,d,uid.toUpperCase());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,hod,maintenance]=await Promise.all(['s','h','m'].map(u=>signIn(u+'@campus.test')));
 const f=new FormData();f.set('title','Tap leaking');f.set('description','The tap keeps leaking.');f.set('building','A');f.set('floor','1');f.set('room','R1');
 complaintId=((await (await student.post('/complaints',f)).json()) as any).id;
 await hod.post(`/complaints/${complaintId}/hod`,{action:'approve'});
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('Severity has exactly two levels, and people can only choose one of them',async()=>{
 assert.deepEqual(severity.options,['Minor','Major']);
 const rejected=await maintenance.post(`/complaints/${complaintId}/severity`,{severity:'Medium',category:'Plumbing'});assert.equal(rejected.status,400,'Medium is refused');
 assert.equal(one('SELECT final_severity FROM complaints WHERE id=?',complaintId).final_severity,null,'nothing was saved');
 for(const level of ['Minor','Major']){assert.equal((await maintenance.post(`/complaints/${complaintId}/severity`,{severity:level,category:'Plumbing'})).status,200,level);assert.equal(one('SELECT final_severity FROM complaints WHERE id=?',complaintId).final_severity,level);}
});

test('An answer of "Medium" from an AI model or the ML service counts as Major',()=>{
 assert.equal(twoLevel('Medium'),'Major');assert.equal(twoLevel('Minor'),'Minor');assert.equal(twoLevel('Major'),'Major');assert.equal(twoLevel(null),null);
 const ml=mapMlResult({suggested_category:'Plumbing',suggested_severity:'Medium',safety_concern:{show:false},summary:'s',key_points:[],what_photos_show:'none',missing_details:[],duplicate_check:{is_duplicate:false,matching_complaint_id:null,similarity:0}});
 assert.equal(ml.severity,'Major');
 const ai={summary:'s',category:'Plumbing',severity:'Medium',keyPoints:[],photoObservations:'none',missingDetails:[],safetyConcern:false};assert.equal(draftSchema.parse(ai).severity,'Major');
 assert.equal(aiSchema.shape.severity.parse('Medium'),'Major');
 assert.throws(()=>aiSchema.shape.severity.parse('Moderate'),'an unknown level is still an error');
});

test('Existing Medium data becomes Major, once, and Minor and Major are left alone',()=>{
 const make=(n:number,sev:string|null)=>{const cid=id();run('INSERT INTO complaints(id,number,title,description,building,floor,room,student_id,department_id,status,created_at,updated_at,final_severity) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',cid,n,'old '+n,'d','A','1','R','s','cse','Closed',now(),now(),sev);return cid;};
 const a=make(901,'Medium'),b=make(902,'Minor'),c=make(903,'Major'),d=make(904,null);
 run('INSERT INTO severity_assessments VALUES(?,?,?,?,?,?)',id(),a,'m','Medium','old',now());
 run('INSERT INTO replacement_requests VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),a,'m','Fan','reason',1,null,'Medium','',null,now());
 run('INSERT INTO ai_analyses VALUES(?,?,?,?,?,?)',id(),a,'complete',JSON.stringify({category:'Other',severity:'Medium'}),null,now());
 run('INSERT INTO ai_analyses VALUES(?,?,?,?,?,?)',id(),b,'complete',JSON.stringify({category:'Other',severity:'Minor'}),null,now());
 run('INSERT INTO ai_analyses VALUES(?,?,?,?,?,?)',id(),c,'unavailable',null,'down',now());
 run("INSERT INTO sla_rules VALUES('cse','work_medium',50,'m',?)",now());run("INSERT INTO sla_rules VALUES('cse','work_minor',100,'m',?)",now());
 mergeMediumIntoMajor();mergeMediumIntoMajor(); // running it again changes nothing
 assert.deepEqual([a,b,c,d].map(x=>one('SELECT final_severity AS s FROM complaints WHERE id=?',x).s),['Major','Minor','Major',null]);
 assert.equal(one('SELECT severity FROM severity_assessments WHERE complaint_id=?',a).severity,'Major');
 assert.equal(one('SELECT urgency FROM replacement_requests WHERE complaint_id=?',a).urgency,'Major');
 assert.equal(JSON.parse(one('SELECT result FROM ai_analyses WHERE complaint_id=?',a).result).severity,'Major');
 assert.equal(JSON.parse(one('SELECT result FROM ai_analyses WHERE complaint_id=?',b).result).severity,'Minor');
 assert.equal(one('SELECT result FROM ai_analyses WHERE complaint_id=?',c).result,null,'an analysis with no result is untouched');
 assert.deepEqual(all("SELECT key FROM sla_rules ORDER BY key").map(r=>r.key),['work_minor'],'the Medium work-duration override is gone');
 assert.ok(!('work_medium' in SLA_DEFAULTS)&&'work_major' in SLA_DEFAULTS&&'work_minor' in SLA_DEFAULTS);
});

test('Old history that says Medium is shown as Major, and no list data contains Medium',async()=>{
 // History is append-only, so an event written in the three-level days still says Medium in the database; it must read as Major on screen.
 recordEvent(complaintId,'m','severity_confirmed',{metadata:{severity:'Medium',category:'Plumbing'}});
 recordEvent(complaintId,null,'ai_analysis_completed',{metadata:{severity:'Medium',category:'Plumbing'}});
 const tracking:any=await (await maintenance.get(`/complaints/${complaintId}/tracking`)).json();
 const titles:string[]=tracking.activity.map((a:any)=>a.title);
 assert.ok(titles.some(t=>/confirmed Major severity/.test(t)),'the old "confirmed Medium" line reads Major: '+titles.join(' | '));
 assert.ok(titles.some(t=>/Major severity suggested/.test(t)),'the old AI suggestion reads Major');
 assert.ok(!titles.some(t=>/Medium/.test(t)),'no timeline line says Medium');
 const list=await (await student.get('/complaints')).json() as any[];assert.ok(list.every(c=>c.final_severity!=='Medium'&&c.ai_result?.severity!=='Medium'));
 assert.ok(['Minor','Major',null].includes(tracking.priority));
});
