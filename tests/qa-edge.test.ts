import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import type {Server} from 'node:http';
import sharp from 'sharp';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
process.env.COMPLAINT_RATE_LIMIT='1000'; // this file submits many complaints from one address; the limit itself is tested in security.test.ts
const {app}=await import('../server/app.js');
const {run,one,all,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={status:number;cookie:string;get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function signIn(login:string,pass=password):Promise<Client>{
 const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:login,password:pass})});const body:any=await r.json();
 const cookie=r.headers.get('set-cookie')?.split(';')[0]||'';const csrf=body.csrf;
 return {status:r.status,cookie,get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};
}
const form=(fields:Record<string,string>={},files:{name:string;type:string;data:Uint8Array}[]=[])=>{const f=new FormData();f.set('title','Broken tap');f.set('description','The tap leaks.');f.set('building','Block A');f.set('floor','1');f.set('room','LH1');for(const [k,v] of Object.entries(fields))f.set(k,v);for(const x of files)f.append('files',new Blob([x.data as BlobPart],{type:x.type}),x.name);return f;};
let png:Uint8Array;
let s1:Client,s2:Client,hod:Client;
before(async()=>{
 png=new Uint8Array(await sharp({create:{width:20,height:20,channels:3,background:'#336699'}}).png().toBuffer());
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,d] of [['s1','STUDENT','cse'],['s2','STUDENT','cse'],['s3','STUDENT','cse'],['h','HOD','cse']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,d,id.toUpperCase());
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [s1,s2,hod]=await Promise.all(['s1','s2','h'].map(u=>signIn(u+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('Required fields and length limits on a new complaint',async()=>{
 for(const [label,fields] of [['empty title',{title:''}],['blank title',{title:'   '}],['title over 200',{title:'a'.repeat(201)}],['empty description',{description:''}],['description over 10000',{description:'a'.repeat(10001)}],['no building',{building:''}],['no room',{room:''}]] as const){
  const r=await s1.post('/complaints',form(fields as any));assert.equal(r.status,400,label);
 }
 assert.equal((await s1.post('/complaints',form({title:'a'.repeat(200),description:'b'.repeat(10000)}))).status,201,'exact limits are accepted');
 assert.equal(all('SELECT id FROM complaints').length,1,'rejected requests created nothing');
});

test('Unicode, quotes, HTML and SQL-looking text are stored and returned as plain text, nothing is executed',async()=>{
 const nasty=['<img src=x onerror=alert(1)>','"; DROP TABLE complaints;--',"Robert'); DROP TABLE users;--",'தமிழ் हिन्दी العربية 日本語 😀🔧','a\\b/c%00d','{{7*7}} ${7*7}'];
 for(const t of nasty){
  const r=await s1.post('/complaints',form({title:t,description:t}));assert.equal(r.status,201,t);const {id}=await r.json() as any;
  const back:any=await (await s1.get('/complaints/'+id)).json();assert.equal(back.title,t.trim());assert.equal(back.description,t.trim());
 }
 assert.ok(one("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('complaints','users')").n===2,'tables still exist');
 assert.ok(one('SELECT count(*) AS n FROM users').n>=4,'users still exist');
});

test('Duplicate and parallel submissions get distinct, gap-free numbers',async()=>{
 const before=one('SELECT COALESCE(MAX(number),0) AS n FROM complaints').n;
 const results=await Promise.all(Array.from({length:8},()=>s2.post('/complaints',form({title:'Parallel'}))));
 assert.ok(results.every(r=>r.status===201),'all eight accepted');
 const numbers=all("SELECT number FROM complaints WHERE title='Parallel' ORDER BY number").map(r=>r.number);
 assert.deepEqual(numbers,Array.from({length:8},(_,i)=>before+i+1));
});

test('Two simultaneous HoD decisions on one complaint: exactly one wins, the other is told the status changed',async()=>{
 const {id}=await (await s1.post('/complaints',form({title:'Race'}))).json() as any;
 const [a,b]=await Promise.all([hod.post(`/complaints/${id}/hod`,{action:'approve'}),hod.post(`/complaints/${id}/hod`,{action:'reject',reason:'no'})]);
 assert.deepEqual([a.status,b.status].sort(),[200,409]);
 assert.equal(one('SELECT count(*) AS n FROM hod_decisions WHERE complaint_id=?',id).n,1,'one decision recorded');
});

test('Uploads: spoofed, oversized, too many and wrong-type files are refused and leave nothing behind',async()=>{
 const exe=new TextEncoder().encode('MZ\x90\x00 this is not an image');
 const cases:[string,{name:string;type:string;data:Uint8Array}[],number][]=[
  ['exe renamed .jpg claiming image/jpeg',[{name:'a.jpg',type:'image/jpeg',data:exe}],400],
  ['png bytes claiming image/jpeg',[{name:'a.jpg',type:'image/jpeg',data:png}],400],
  ['text file',[{name:'a.txt',type:'text/plain',data:exe}],400],
  ['svg',[{name:'a.svg',type:'image/svg+xml',data:new TextEncoder().encode('<svg onload=alert(1)/>')}],400],
  ['pdf where only images are allowed',[{name:'a.pdf',type:'application/pdf',data:new TextEncoder().encode('%PDF-1.4')}],400],
  ['9 MB file',[{name:'big.png',type:'image/png',data:new Uint8Array(9*1024*1024)}],400],
  ['7 files',Array.from({length:7},(_,i)=>({name:`p${i}.png`,type:'image/png',data:png})),400],
  ['truncated png',[{name:'t.png',type:'image/png',data:png.slice(0,30)}],400],
 ];
 const files=()=>all('SELECT id FROM complaint_images').length;const before=files(),complaints=all('SELECT id FROM complaints').length;
 for(const [label,fs,status] of cases)assert.equal((await s1.post('/complaints',form({},fs))).status,status,label);
 assert.equal(files(),before);assert.equal(all('SELECT id FROM complaints').length,complaints,'no complaint was created by a refused upload');
 const good=await s1.post('/complaints',form({},[{name:'../../evil.png',type:'image/png',data:png}]));assert.equal(good.status,201,'a path in the file name is harmless');
 const {id}=await good.json() as any;const detail:any=await (await s1.get('/complaints/'+id)).json();assert.equal(detail.images[0].original_name,'evil.png','only the base name is kept');
 assert.equal((await s2.get('/files/'+detail.images[0].id)).status,404,'another complainant cannot download it');
 assert.equal((await s1.get('/files/'+detail.images[0].id)).status,200);
});

test('Extra fields cannot change who owns a complaint, its status or its department (mass assignment)',async()=>{
 const r=await s1.post('/complaints',form({student_id:'s2',status:'Closed',department:'ece',department_id:'ece',final_severity:'Major',id:'chosen-id',role:'HOD',is_admin:'1'}));assert.equal(r.status,201);
 const {id}=await r.json() as any;const row=one('SELECT * FROM complaints WHERE id=?',id);
 assert.notEqual(id,'chosen-id');assert.equal(row.student_id,'s1');assert.equal(row.department_id,'cse');assert.equal(row.status,'Pending HoD Review');assert.equal(row.final_severity,null);
 assert.equal(one("SELECT role,is_admin FROM users WHERE id='s1'").role,'STUDENT');
});

test('Sessions: expired, disabled-account and deleted sessions stop working at once',async()=>{
 const a=await signIn('s3@campus.test');assert.equal((await a.get('/complaints')).status,200);
 run('UPDATE sessions SET expires=1');assert.equal((await a.get('/complaints')).status,401,'expired session');
 const b=await signIn('s3@campus.test');assert.equal((await b.get('/complaints')).status,200);
 run("UPDATE users SET active=0 WHERE id='s3'");assert.equal((await b.get('/complaints')).status,401,'disabled account');
 assert.equal((await signIn('s3@campus.test')).status,401,'disabled account cannot sign in');
 run("UPDATE users SET active=1 WHERE id='s3'");const c=await signIn('s3@campus.test');assert.equal(c.status,200);
 await c.post('/auth/logout',{});assert.equal((await c.get('/complaints')).status,401,'logged-out cookie is dead');
 [s1,s2,hod]=await Promise.all(['s1','s2','h'].map(u=>signIn(u+'@campus.test'))); // expiring every session above also ended the shared ones
});

test('Odd requests fail safely with a clear message, never a crash',async()=>{
 const post=(url:string,body:any,headers:Record<string,string>={'Content-Type':'application/json'})=>fetch(base+url,{method:'POST',headers,body});
 for(const body of ['[]','null','123','"x"','{"email":123,"password":456}','{"email":["a"],"password":"x"}','{}']){const r=await post('/auth/login',body);assert.ok([400,401].includes(r.status),body+' -> '+r.status);}
 assert.equal((await post('/auth/login','x'.repeat(200000))).status,413,'oversized JSON');
 assert.equal((await post('/auth/login','not json')).status,400);
 assert.equal((await post('/auth/login','{"email":"a","password":"b"}',{'Content-Type':'text/plain'})).status,400,'wrong content type');
 for(const p of ["/complaints/' OR 1=1--",'/complaints/%00','/complaints/'+'a'.repeat(5000),'/files/..%2f..%2fetc%2fpasswd','/twins/x/model','/twins/%2e%2e%2f/model'])assert.equal((await s1.get(p)).status,404,p);
 assert.equal((await s1.get('/nothing-here')).status,404);
 assert.equal((await s1.post('/complaints/x/hod',{action:'approve'})).status,403,'complainants cannot use HoD routes, even on made-up ids');
 const bad=form();bad.set('annotations','{broken');assert.equal((await s1.post('/complaints',bad)).status,400,'broken annotations JSON');
 const far=form({},[{name:'a.png',type:'image/png',data:png}]);far.set('annotations',JSON.stringify([[{id:'1',kind:'pointer',x:5,y:0.5,note:'n'}]]));assert.equal((await s1.post('/complaints',far)).status,400,'annotation outside the photo');
});

test('Data is the same after signing out and back in, and one account in two places sees one set of data',async()=>{
 const {id}=await (await s1.post('/complaints',form({title:'Persisted'}))).json() as any;
 const other=await signIn('s1@campus.test');const list:any[]=await (await other.get('/complaints')).json();assert.ok(list.some(c=>c.id===id),'a second session sees it');
 await other.post('/auth/logout',{});const again=await signIn('s1@campus.test');assert.ok((await (await again.get('/complaints')).json() as any[]).some(c=>c.id===id),'and after logging in again');
 assert.equal((await s1.get('/complaints/'+id)).status,200,'the first session was not logged out by the second one ending');
});

test('Account sheets: junk files are refused cleanly',async()=>{
 const send=(name:string,data:Uint8Array)=>{const f=new FormData();f.set('file',new Blob([data as BlobPart]),name);return hod.post('/access/import-accounts',f);};
 assert.equal((await send('a.csv',new TextEncoder().encode('a,b'))).status,400,'wrong extension');
 assert.equal((await send('a.xlsx',new TextEncoder().encode('this is not a workbook'))).status,400,'not a real workbook');
 assert.equal((await send('a.xlsx',new Uint8Array(0))).status,400,'empty file');
 assert.equal((await send('a.xlsx',new Uint8Array(6*1024*1024))).status,400,'over 5 MB');
});
