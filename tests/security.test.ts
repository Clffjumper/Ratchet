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
type Client={status:number;get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function signIn(login:string,pass=password):Promise<Client>{
 const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:login,password:pass})});const body:any=await r.json();
 const cookie=r.headers.get('set-cookie')?.split(';')[0]||'';const csrf=body.csrf;
 return {status:r.status,get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};
}
const complaintForm=()=>{const f=new FormData();f.set('title','Broken tap');f.set('description','The tap leaks.');f.set('building','Block A');f.set('floor','1');f.set('room','LH1');return f;};
let studentA:Client,studentB:Client,hodCse:Client,hodEce:Client,mainHod:Client,otherHodSameDept:Client,complaintId:string;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,d] of [['sa','STUDENT','cse'],['sb','STUDENT','cse'],['hc','HOD','cse'],['he','HOD','ece'],['hm','HOD','cse']]){run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,d,id.toUpperCase());}
 run("UPDATE users SET is_admin=1 WHERE id='hm'"); // the main HoD; 'hc' is an ordinary HoD of the same department
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [studentA,studentB,hodCse,hodEce,mainHod]=await Promise.all(['sa','sb','hc','he','hm'].map(u=>signIn(u+'@campus.test')));otherHodSameDept=hodCse;
 const created=await studentA.post('/complaints',complaintForm());assert.equal(created.status,201);complaintId=((await created.json()) as any).id;
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('Another complainant, and another department\'s HoD, cannot read or act on a complaint that is not theirs',async()=>{
 assert.equal((await studentA.get('/complaints/'+complaintId)).status,200);
 assert.equal((await studentB.get('/complaints/'+complaintId)).status,404,'a different complainant gets nothing');
 assert.equal((await hodEce.get('/complaints/'+complaintId)).status,404,'a HoD of another department gets nothing');
 assert.equal((await hodEce.post(`/complaints/${complaintId}/hod`,{action:'approve'})).status,404);
 assert.equal((await studentA.post(`/complaints/${complaintId}/hod`,{action:'approve'})).status,403,'a complainant cannot use HoD actions');
 assert.equal((await studentA.post(`/complaints/${complaintId}/status`,{status:'Closed',note:'x'})).status,403,'nor maintenance actions');
 assert.equal((await studentA.get('/audit')).status,403);assert.equal((await studentA.get('/access')).status,403);
 const list:any[]=await (await studentB.get('/complaints')).json();assert.equal(list.length,0);
});

test('Without a session, or without the CSRF token, nothing works',async()=>{
 assert.equal((await fetch(base+'/complaints')).status,401);
 const r=await signIn('sa@campus.test');const cookieOnly=await fetch(base+'/auth/me',{headers:{cookie:''}});assert.equal(cookieOnly.status,401);
 const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'sa@campus.test',password})});
 const cookie=login.headers.get('set-cookie')!.split(';')[0];
 assert.equal((await fetch(base+'/complaints/'+complaintId+'/feedback',{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:'{"fixed":true}'})).status,403,'a state-changing request needs X-CSRF-Token');
 assert.ok(r.status===200);
});

test('An ordinary HoD cannot reset, edit or disable the main HoD, but still manages their own complainants',async()=>{
 const mainId='hm',studentId='sb';
 assert.equal((await otherHodSameDept.post(`/access/users/${mainId}/password`,{password:'takeover-1234'})).status,404,'resetting the main HoD password is refused');
 assert.equal((await otherHodSameDept.post(`/access/users/${mainId}/status`,{active:false})).status,404,'so is disabling it');
 assert.equal(one('SELECT active FROM users WHERE id=?',mainId).active,1);
 assert.equal((await signIn('hm@campus.test')).status,200,'the main HoD password still works');
 assert.equal((await otherHodSameDept.post(`/access/users/${studentId}/password`,{password:'new-pass-1234'})).status,200,'an ordinary HoD can still reset a complainant of their own department');
 assert.equal((await mainHod.post(`/access/users/hc/password`,{password:'another-1234'})).status,200,'the main HoD can reset any HoD');
});

test('Repeated wrong passwords for one account are blocked, even before the per-IP limit is reached',async()=>{
 const wrong=()=>fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'he@campus.test',password:'wrong-password'})});
 for(let i=0;i<10;i++)assert.equal((await wrong()).status,401);
 assert.equal((await wrong()).status,429,'the 11th failure for that account is refused');
 assert.equal((await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'sa@campus.test',password})})).status,200,'other accounts are unaffected');
});

test('Submitting complaints too quickly is limited, with a readable message (not an empty error in the page)',async()=>{
 const burst=await Promise.all(Array.from({length:25},()=>studentA.post('/complaints',complaintForm())));
 const limited=burst.filter(r=>r.status===429);assert.ok(limited.length>=1,'the burst is limited');assert.ok(burst.some(r=>r.status===201),'the first ones still go through');
 const body:any=await limited[0].json();assert.match(body.error,/too quickly/i);
});

test('Unknown and known usernames get the same answer',async()=>{
 const send=(email:string)=>fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:'wrong-password'})});
 const a=await send('nobody@campus.test'),b=await send('sa@campus.test');assert.equal(a.status,b.status);assert.deepEqual(await a.json(),await b.json());
});
