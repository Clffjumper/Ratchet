import sharp from 'sharp';
import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import {createServer,type Server} from 'node:http';
const temporary=mkdtempSync(path.resolve('test-data-'));
// Empty (not deleted): dotenv never overrides an existing variable, so a real key in .env can't leak into tests or trigger live AI calls.
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL='';
const {app}=await import('../server/app.js');
const {run,one,all,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={cookie:string;csrf:string;get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function login(email:string):Promise<Client>{const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(response.status,200);const cookie=response.headers.get('set-cookie')!.split(';')[0];const {csrf}=await response.json() as any;return {cookie,csrf,get:url=>fetch(base+url,{headers:{cookie}}),post:(url,body)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:JSON.stringify(body)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
let student:Client,hod:Client,maintenance:Client,other:Client,outsider:Client;
const png=await sharp({create:{width:640,height:480,channels:3,background:'#eeeeee'}}).png().toBuffer();
function complaint(withImage=true){const f=new FormData();f.set('title','Ceiling fan in Classroom 204');f.set('description','The ceiling fan is making a loud noise and is not working properly.');f.set('building','Academic Block A');f.set('floor','2');f.set('room','Classroom 204');if(withImage){f.append('files',new Blob([png],{type:'image/png'}),'fan.png');f.set('annotations',JSON.stringify([[{id:'pin1',kind:'pointer',x:.6,y:.3,note:'Fan number 3 is not functioning.'}]]));}return f;}
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,dept] of [['s','STUDENT','cse'],['h','HOD','cse'],['m','MAINTENANCE_HEAD','cse'],['t','TECHNICIAN','cse'],['o','STUDENT','cse'],['x','HOD','ece'],['t2','TECHNICIAN','ece'],['a','ADMIN','cse']]){run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,id,id+'@campus.test',hashPassword(password),role,dept,id.toUpperCase());if(role==='TECHNICIAN')run('INSERT INTO technicians VALUES(?,?)',id,'Electrical');}
 server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,hod,maintenance,other,outsider]=await Promise.all(['s','h','m','o','x'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));db.close();rmSync(temporary,{recursive:true,force:true});});
test('Complete complaint workflow, private evidence, audit history and replacement verification',async()=>{
 const {id}=await ok(student.post('/complaints',complaint()),201);let c=await ok(student.get('/complaints/'+id));assert.equal(c.status,'Pending HoD Review');assert.equal(c.analyses[0].status,'unavailable');assert.equal(c.images[0].annotations[0].note,'Fan number 3 is not functioning.');
 const file=c.images[0].id;assert.equal((await other.get('/files/'+file)).status,404);assert.equal((await student.get('/files/'+file)).status,200);
 assert.equal((await other.get('/complaints/'+id)).status,404);assert.equal((await outsider.get('/complaints/'+id)).status,404);assert.equal((await maintenance.get('/complaints/'+id)).status,404);
 assert.equal((await student.post(`/complaints/${id}/hod`,{action:'approve'})).status,403);
 await ok(hod.post(`/complaints/${id}/hod`,{action:'clarify',reason:'Is the fan completely stopped or rotating slowly?'}));
 const reply=new FormData();reply.set('message','It rotates slowly and makes a grinding noise.');reply.append('files',new Blob([png],{type:'image/png'}),'more-evidence.png');reply.set('annotations','[]');await ok(student.post(`/complaints/${id}/clarifications`,reply));
 c=await ok(hod.get('/complaints/'+id));assert.equal(c.clarifications.length,2);assert.equal(c.images.length,2);assert.equal(c.status,'Pending HoD Review');
 await ok(hod.post(`/complaints/${id}/hod`,{action:'approve',reason:'Forwarding for inspection.'}));
 assert.equal((await maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t']})).status,400);
 await ok(maintenance.post(`/complaints/${id}/severity`,{severity:'Major',category:'Electrical',reason:'Human assessment of reported appliance malfunction.'}));
 assert.equal((await maintenance.post(`/complaints/${id}/assign`,{technicianIds:['nobody']})).status,400,'an unknown technician is rejected (technicians are shared across departments)');
 await ok(maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t'],instructions:'Inspect fan number 3.'}));
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'accept'}));await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'start',note:'Inspecting the classroom fan.'}));
 const update=new FormData();update.set('entries',JSON.stringify([{kind:'problem',body:'Inspected fan: repair is not economical.'}]));await ok(maintenance.post(`/complaints/${id}/updates`,update));
 const replacement=new FormData();for(const [k,v] of Object.entries({decision:'Replacement Required',item:'Ceiling fan',reason:'Repair is not economical.',quantity:'1',estimatedCost:'2400',urgency:'Major',remarks:'Authorization to be obtained separately.'}))replacement.set(k,v);await ok(maintenance.post(`/complaints/${id}/decision`,replacement));
 await ok(maintenance.post(`/complaints/${id}/status`,{status:'Awaiting Replacement',note:'Waiting for separate replacement authorization.'}));
 const updates=new FormData();updates.set('entries',JSON.stringify(['Technician assigned.','Fan inspected.','Replacement recommended.'].map(body=>({body,kind:'progress'}))));await ok(maintenance.post(`/complaints/${id}/updates`,updates));
 for(const client of [student,hod,maintenance]){const current=await ok(client.get('/complaints/'+id));assert.equal(current.replacements.length,1);assert.ok(current.updates.some((u:any)=>u.body==='Replacement recommended.'));}
 // The Maintenance Head may now close at any stage, but never without a note.
 assert.equal((await maintenance.post(`/complaints/${id}/status`,{status:'Closed',note:''})).status,400);
 await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'start',note:'Authorization confirmed externally; beginning installation.'}));await ok(maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'complete',note:'Authorized replacement installed and operational check completed.'}));
 assert.equal((await hod.post(`/complaints/${id}/status`,{status:'Resolved',note:'Self verification'})).status,403);
 await ok(maintenance.post(`/complaints/${id}/status`,{status:'Resolved',note:'Inspected installation and confirmed safe operation.'}));await ok(maintenance.post(`/complaints/${id}/status`,{status:'Closed',note:'Verification complete; complaint closed.'}));
 c=await ok(student.get('/complaints/'+id));assert.equal(c.status,'Closed');assert.ok(c.history.some((h:any)=>h.status==='Pending Verification'));assert.ok(c.history.every((h:any)=>h.actor_id&&h.created_at));assert.equal(one('SELECT count(*) AS n FROM replacement_requests WHERE complaint_id=?',id).n,1);assert.ok(all('SELECT * FROM audit_logs WHERE complaint_id=?',id).length>10);const notifications=await ok(student.get('/notifications'));assert.ok(notifications.some((n:any)=>n.message.includes('closed')));
 await ok(student.post('/notifications/read',{}));assert.ok((await ok(student.get('/notifications'))).every((n:any)=>n.read_at));
});
test('Rejection reason is required and rejected complaints never reach maintenance',async()=>{const {id}=await ok(student.post('/complaints',complaint(false)),201);assert.equal((await hod.post(`/complaints/${id}/hod`,{action:'reject',reason:''})).status,400);await ok(hod.post(`/complaints/${id}/hod`,{action:'reject',reason:'Duplicate report; original is being handled.'}));assert.equal((await ok(student.get('/complaints/'+id))).status,'Rejected');assert.equal((await maintenance.get('/complaints/'+id)).status,404);assert.equal((await hod.post(`/complaints/${id}/hod`,{action:'approve'})).status,409);});
test('Security: authentication, CSRF, malformed uploads, annotation bounds, invalid decisions',async()=>{
 assert.equal((await fetch(base+'/complaints')).status,401);
 assert.equal((await fetch(base+'/complaints',{method:'POST',headers:{cookie:student.cookie,'Content-Type':'application/json'},body:'{}'})).status,403);
 const f=complaint(false);f.append('files',new Blob(['not a real png'],{type:'image/png'}),'fake.png');assert.equal((await student.post('/complaints',f)).status,400);
 const invalid=complaint();invalid.set('annotations',JSON.stringify([[{id:'bad',kind:'pointer',x:2,y:0,note:'out of bounds'}]]));assert.equal((await student.post('/complaints',invalid)).status,400);
 assert.equal((await student.get('/technicians')).status,403);
});
test('Vision provider contract receives images and normalized notes; structured result and outages are handled',async()=>{
 let captured:any;const fixture={category:'Electrical',severity:'Medium',identifiedObject:'Ceiling Fan',reportedIssue:'Grinding noise and slow rotation reported.',visualEvidence:'Test fixture image; no damage established.',inferences:'Inspection needed to identify cause.',recommendedDepartment:'Electrical Maintenance',summary:'Electrical appliance requires inspection.',uncertainty:'Still image cannot confirm noise or operation.',confidence:.7,needsMoreInformation:false,questions:[],safetyWarning:false};
 const provider=createServer(async(req,res)=>{let raw='';for await(const part of req)raw+=part;captured=JSON.parse(raw);res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(fixture)}}]}));});provider.listen(0,'127.0.0.1');await new Promise<void>(resolve=>provider.once('listening',resolve));
 process.env.AI_API_KEY='test-fixture-key';process.env.AI_BASE_URL=`http://127.0.0.1:${(provider.address() as any).port}`;process.env.AI_MODEL='fixture-vision-model';
 try{const {id}=await ok(student.post('/complaints',complaint()),201);let c:any;for(let i=0;i<100;i++){c=await ok(student.get('/complaints/'+id));if(c.analyses[0]?.status!=='pending')break;await new Promise(r=>setTimeout(r,20));}assert.equal(c.analyses[0].status,'complete');assert.equal(c.analyses[0].result.category,'Electrical');assert.equal(c.final_severity,null);assert.ok(captured.messages[1].content.some((x:any)=>x.type==='image_url'));assert.ok(captured.messages[1].content.some((x:any)=>x.text?.includes('Fan number 3')));
 }finally{delete process.env.AI_API_KEY;delete process.env.AI_BASE_URL;provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));}
});


test('Live events reach authorized subscribers and persisted records survive a fresh database connection',async()=>{
 const controller=new AbortController();const response=await fetch(base+'/events',{headers:{cookie:student.cookie},signal:controller.signal});assert.equal(response.status,200);const reader=response.body!.getReader();const first=await reader.read();assert.ok(new TextDecoder().decode(first.value).includes('connected'));
 const {id}=await ok(student.post('/complaints',complaint(false)),201);
 const event=await Promise.race([reader.read(),new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(new Error('Live update not delivered')),3000);timer.unref();})]);assert.ok(new TextDecoder().decode(event.value).includes(id));controller.abort();await reader.cancel().catch(()=>{});
 const {DatabaseSync}=await import('node:sqlite');const secondConnection=new DatabaseSync(path.join(temporary,'campus.sqlite'),{readOnly:true});try{const stored=secondConnection.prepare('SELECT title,status FROM complaints WHERE id=?').get(id) as any;assert.equal(stored.title,'Ceiling fan in Classroom 204');assert.equal(stored.status,'Pending HoD Review');}finally{secondConnection.close();}
});

test('Malformed AI output and provider errors preserve human review instead of creating false analysis',async()=>{
 let malformed=true;const provider=createServer((_req,res)=>{res.setHeader('Content-Type','application/json');if(!malformed){res.statusCode=503;res.end('{}');return;}res.end(JSON.stringify({choices:[{message:{content:'{"category":"Invented category","severity":"Critical"}'}}]}));});provider.listen(0,'127.0.0.1');await new Promise<void>(resolve=>provider.once('listening',resolve));process.env.AI_API_KEY='fixture';process.env.AI_BASE_URL=`http://127.0.0.1:${(provider.address() as any).port}`;
 try{for(const variant of [true,false]){malformed=variant;const {id}=await ok(student.post('/complaints',complaint(false)),201);let c:any;for(let i=0;i<100;i++){c=await ok(student.get('/complaints/'+id));if(c.analyses[0]?.status!=='pending')break;await new Promise(r=>setTimeout(r,20));}assert.equal(c.analyses[0].status,'unavailable');assert.equal(c.status,'Pending HoD Review');assert.equal(c.analyses[0].result,null);}}
 finally{delete process.env.AI_API_KEY;delete process.env.AI_BASE_URL;provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));}
});


test('HoD Excel import provisions portal users with phone passwords and enforces access changes',async()=>{
 const ExcelJS=(await import('exceljs')).default;
 async function workbook(rows:any[][],includeRole=true){const wb=new ExcelJS.Workbook();const sheet=wb.addWorksheet('Users');sheet.addRow(includeRole?['Name','Email','Phone','Role','Department','Active']:['Name','Email','Phone','Department','Active']);rows.forEach(row=>sheet.addRow(includeRole?row:row.filter((_,i)=>i!==3)));const data=await wb.xlsx.writeBuffer();const f=new FormData();f.set('file',new Blob([new Uint8Array(data)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}),'users.xlsx');return f;}
 async function phoneLogin(email:string,password:string){return fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});}
 run("UPDATE users SET is_admin=1 WHERE id='h'"); // creating and updating Maintenance Head accounts is the main HoD's job
 const rows=[['New Student','excelstudent@campus.test','09876543210','STUDENT','cse','Yes'],['New HoD','excelhod@campus.test','9876543211','HOD','cse','Yes'],['New Maintenance','excelmaintenance@campus.test','9876543212','Maintenance Head','cse','Yes']];
 assert.equal((await student.get('/access')).status,403);assert.equal((await maintenance.post('/access/import/STUDENT',await workbook(rows))).status,403);
 for(const row of rows){const portal=row[3].toUpperCase().replaceAll(' ','_');const result=await ok(hod.post('/access/import/'+portal,await workbook([row])));assert.equal(result.created,1);}
 for(const row of rows){const login=await phoneLogin(row[1],row[2]);assert.equal(login.status,200);const data:any=await login.json();assert.equal(data.user.name,row[0]);assert.equal(data.user.phone,undefined);}
 assert.equal((await hod.post('/access/import/STUDENT',await workbook(rows))).status,400);
 const listing=await ok(hod.get('/access'));const target=listing.users.find((u:any)=>u.email==='excelstudent@campus.test');assert.equal(target.phone,'09876543210');assert.equal(one('SELECT password_hash FROM users WHERE id=?',target.id).password_hash.includes('09876543210'),false);
 const signed=await phoneLogin(target.email,target.phone);const cookie=signed.headers.get('set-cookie')!.split(';')[0];await ok(hod.post(`/access/users/${target.id}/status`,{active:false}));assert.equal((await phoneLogin(target.email,target.phone)).status,401);assert.equal((await fetch(base+'/complaints',{headers:{cookie}})).status,401);
 await ok(hod.post(`/access/users/${target.id}`,{name:'Updated Student',email:target.email,phone:'9876543299',role:'STUDENT',department:'cse',active:true}));assert.equal((await phoneLogin(target.email,'9876543299')).status,200);assert.equal((await phoneLogin(target.email,target.phone)).status,401);
 rows[0][2]='9876543288';for(const row of rows){const portal=row[3].toUpperCase().replaceAll(' ','_');const imported=await ok(hod.post('/access/import/'+portal,await workbook([row])));assert.equal(imported.updated,1);assert.equal(imported.created,0);}assert.equal((await phoneLogin(target.email,'9876543288')).status,200);
 run("UPDATE users SET is_admin=0 WHERE id='h'"); // from here on, behave as an ordinary department HoD
 const invalid=[['Valid','shouldnotexist@campus.test','9876543200','STUDENT','cse','Yes'],['Invalid','bad@campus.test','oops','STUDENT','cse','Yes']];assert.equal((await hod.post('/access/import/STUDENT',await workbook(invalid))).status,400);assert.equal(one('SELECT id FROM users WHERE email=?','shouldnotexist@campus.test'),undefined);
 assert.equal((await hod.post('/access/import/STUDENT',await workbook([['Outside','outside@campus.test','9876543201','STUDENT','ece','Yes']]))).status,403);
 assert.equal((await outsider.post(`/access/users/${target.id}/status`,{active:false})).status,404);
 assert.equal((await hod.post('/access/import/STUDENT',await workbook([rows[0],rows[0]]))).status,400);
 assert.equal((await hod.post('/access/import/STUDENT',await workbook([['Admin','newadmin@campus.test','9876543201','ADMIN','cse','Yes']]))).status,400);
 assert.equal((await hod.post('/access/users/h/status',{active:false})).status,400);
 const scoped=await ok(hod.post('/access/import/STUDENT',await workbook([['Scoped Student','scoped@campus.test','9876543205','STUDENT','cse','Yes']],false)));assert.equal(scoped.created,1);assert.equal(one('SELECT role FROM users WHERE email=?','scoped@campus.test').role,'STUDENT');
 assert.equal((await hod.post('/access/import/HOD',await workbook([rows[0]],false))).status,400);assert.equal(one('SELECT role FROM users WHERE email=?',rows[0][1]).role,'STUDENT');
 assert.equal((await hod.post('/access/import',await workbook([rows[0]]))).status,404);
});



test('Digital twins share room models across authorized portals, persist replacements, and protect uploads',async()=>{
 function glb(external=false){
  const document={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{byteLength:36,...(external?{uri:'https://example.test/private.bin'}:{})}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36,target:34962}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]}]};
  const raw=Buffer.from(JSON.stringify(document));const json=Buffer.alloc(Math.ceil(raw.length/4)*4,32);raw.copy(json);const bin=Buffer.from(new Float32Array([0,0,0,1,0,0,0,1,0]).buffer);const buffer=Buffer.alloc(12+8+json.length+8+bin.length);buffer.writeUInt32LE(0x46546c67,0);buffer.writeUInt32LE(2,4);buffer.writeUInt32LE(buffer.length,8);buffer.writeUInt32LE(json.length,12);buffer.writeUInt32LE(0x4e4f534a,16);json.copy(buffer,20);buffer.writeUInt32LE(bin.length,20+json.length);buffer.writeUInt32LE(0x004e4942,24+json.length);bin.copy(buffer,28+json.length);return buffer;
 }
 const binary=glb();
 // A room is named after its model FILE, so the file is named after the room: 'Classroom 204' -> Classroom_204.glb -> the room "Classroom_204".
 function upload(bytes=binary,room='Classroom 204'){const form=new FormData();form.set('description','Room model for inspection.');form.set('model',new Blob([new Uint8Array(bytes)],{type:'model/gltf-binary'}),room.replaceAll(' ','_')+'.glb');return form;}
 assert.equal((await student.post('/twins',upload())).status,403);
 const created=await ok(hod.post('/twins',upload()),201);
 for(const client of [student,hod,maintenance]){const list=await ok(client.get('/twins'));assert.ok(list.some((r:any)=>r.id===created.id&&r.room==='Classroom_204'),'the room is named after its file');assert.equal(list[0].filename,undefined);const response=await client.get(`/twins/${created.id}/model`);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),binary);}
 assert.equal((await outsider.get(`/twins/${created.id}/model`)).status,200,'rooms belong to everyone: another department\'s HoD can open them too');assert.ok((await ok(outsider.get('/twins'))).some((r:any)=>r.id===created.id));assert.equal((await fetch(base+`/twins/${created.id}/model`)).status,401);
 const replacement=await ok(maintenance.post('/twins',upload()));assert.equal(replacement.id,created.id);assert.equal(replacement.replaced,true);assert.equal(one('SELECT count(*) AS count FROM digital_twins WHERE id=?',created.id).count,1);assert.equal(one('SELECT uploader_id FROM digital_twins WHERE id=?',created.id).uploader_id,'m');
 await ok(hod.post('/twins',upload(binary,'Classroom 205')),201);assert.equal((await ok(student.get('/twins'))).length,2);
 assert.equal((await hod.post('/twins',upload(Buffer.from('not a model')))).status,400);assert.equal((await hod.post('/twins',upload(glb(true)))).status,400);
 const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');const {Box3}=await import('three');const scene=await new GLTFLoader().parseAsync(new Uint8Array(binary).buffer,'');assert.equal(new Box3().setFromObject(scene.scene).isEmpty(),false);
});

test('Exactly three portal roles: legacy credentials and sessions cannot enter portals',async()=>{
 const {digest}=await import('../server/auth.js');
 for(const uid of ['t','a']){
  const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:uid+'@campus.test',password})});assert.equal(response.status,403);
  const token='legacy-token-'+uid;run('INSERT INTO sessions VALUES(?,?,?,?)',digest(token),uid,'legacy-csrf',Date.now()+60000);
  assert.equal((await fetch(base+'/auth/me',{headers:{cookie:'campus_session='+token}})).status,401);
 }
 assert.ok(one('SELECT user_id FROM technicians WHERE user_id=?','t'));
 assert.equal((await student.get('/audit')).status,403);assert.equal((await maintenance.get('/audit')).status,403);
 assert.ok((await ok(hod.get('/audit'))).length>0);
 const foreignAudit=await ok(outsider.get('/audit'));assert.ok(foreignAudit.every((a:any)=>!a.complaint_id));
});
test('Unified queue excludes unapproved reports and requires an assigned technician for work',async()=>{
 const {id}=await ok(student.post('/complaints',complaint(false)),201);
 assert.ok(!(await ok(maintenance.get('/complaints'))).some((c:any)=>c.id===id));
 await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 assert.ok((await ok(maintenance.get('/complaints'))).some((c:any)=>c.id===id));
 await ok(maintenance.post(`/complaints/${id}/severity`,{severity:'Minor',category:'Civil Maintenance'}));
 assert.equal((await maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'start'})).status,400);
 await ok(maintenance.post(`/complaints/${id}/assign`,{technicianIds:['t']}));
 assert.equal((await maintenance.post(`/complaints/${id}/work`,{technicianId:'t2',action:'accept'})).status,400);
 assert.equal((await maintenance.post(`/complaints/${id}/work`,{technicianId:'t',action:'start'})).status,400);
 assert.equal((await student.post(`/complaints/${id}/work`,{technicianId:'t',action:'accept'})).status,403);
 assert.equal((await hod.post(`/complaints/${id}/work`,{technicianId:'t',action:'accept'})).status,403);
});
test('Maintenance changes stream to both Complainant and HoD portals',async()=>{
 const {id}=await ok(student.post('/complaints',complaint(false)),201);await ok(hod.post(`/complaints/${id}/hod`,{action:'approve'}));
 const controllers=[new AbortController(),new AbortController()];
 const readers=await Promise.all([student,hod].map(async(client,i)=>{const r=await fetch(base+'/events',{headers:{cookie:client.cookie},signal:controllers[i].signal});const reader=r.body!.getReader();await reader.read();return reader;}));
 try{await ok(maintenance.post(`/complaints/${id}/severity`,{severity:'Major',category:'Plumbing'}));for(const reader of readers){const event=await Promise.race([reader.read(),new Promise<never>((_,reject)=>{setTimeout(()=>reject(new Error('No maintenance event')),3000).unref();})]);assert.ok(new TextDecoder().decode(event.value).includes(id));}for(const client of [student,hod])assert.equal((await ok(client.get('/complaints/'+id))).final_severity,'Major');}
 finally{controllers.forEach(c=>c.abort());await Promise.all(readers.map(r=>r.cancel().catch(()=>{})));}
});

test('One app address: every role signs in on the same page with one session cookie; logout ends it',async()=>{
 for(const [user,role] of [['s','STUDENT'],['h','HOD'],['m','MAINTENANCE_HEAD']] as const){
  const response=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:user+'@campus.test',password})});assert.equal(response.status,200);
  assert.ok(response.headers.get('set-cookie')!.startsWith('campus_session='),'a single cookie name for all portals');
  const body:any=await response.json();assert.equal(body.user.role,role,'opens in the account\'s own portal');
  const cookie=response.headers.get('set-cookie')!.split(';')[0];
  const logout=await fetch(base+'/auth/logout',{method:'POST',headers:{cookie,'X-CSRF-Token':body.csrf}});assert.equal(logout.status,200);
  assert.equal((await fetch(base+'/auth/me',{headers:{cookie}})).status,401);
 }
});
