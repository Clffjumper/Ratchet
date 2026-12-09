import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import path from 'node:path';
import type {Server} from 'node:http';
import ExcelJS from 'exceljs';
const temporary=mkdtempSync(path.resolve('test-data-'));
process.env.DATA_DIR=temporary;process.env.AI_API_KEY='';process.env.ML_SERVICE_URL=''; // empty, not deleted: keeps a real .env key out of tests
const {app}=await import('../server/app.js');
const {departmentCode}=await import('../server/access.js');
const {run,one,all,db}=await import('../server/db.js');
const {hashPassword}=await import('../server/auth.js');
let server:Server,base:string;
const password='Campus-Test-Password!26';
type Client={cookie:string;csrf:string;status:number;user:any;get:(url:string)=>Promise<Response>;post:(url:string,body:any)=>Promise<Response>};
async function signIn(login:{username?:string;email?:string},pass:string):Promise<Client>{
 const r=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...login,password:pass})});const body:any=await r.json();
 const cookie=r.headers.get('set-cookie')?.split(';')[0]||'';const csrf=body.csrf;
 return {cookie,csrf,status:r.status,user:body.user,get:url=>fetch(base+url,{headers:{cookie}}),post:(url,b)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(b instanceof FormData?{}:{'Content-Type':'application/json'})},body:b instanceof FormData?b:JSON.stringify(b)})};
}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
const HEAD=['Username','Password','HoDUsername','HoDPassword','MHUsername','MHPassword'];
const link=(v:string)=>({text:v,hyperlink:'mailto:'+v}); // typing text with an @ in Excel turns it into a hyperlink cell
async function sheet(rows:any[][],head:string[]=HEAD){const wb=new ExcelJS.Workbook();const ws=wb.addWorksheet('Accounts');ws.addRow(head);rows.forEach(r=>ws.addRow(r));const data=await wb.xlsx.writeBuffer();const f=new FormData();f.set('file',new Blob([new Uint8Array(data)]),'accounts.xlsx');return f;}
const complaintForm=(fields:Record<string,string>)=>{const f=new FormData();f.set('title','Issue '+Math.random().toString(36).slice(2,7));f.set('description','Something is broken.');for(const [k,v] of Object.entries(fields))f.set(k,v);return f;};
const dept=(u:string)=>one('SELECT department_id,role FROM users WHERE username=?',u);
const idOf=(u:string)=>one('SELECT id FROM users WHERE username=?',u).id as string;
let hod:Client,maintenance:Client,student:Client;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,d] of [['s','STUDENT','cse'],['h','HOD','cse'],['m','MAINTENANCE_HEAD','cse'],['t','TECHNICIAN','cse'],['t2','TECHNICIAN','ece']]){run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,d,id.toUpperCase());if(role==='TECHNICIAN')run('INSERT INTO technicians VALUES(?,?)',id,'Electrical');}
 run("UPDATE users SET is_admin=1 WHERE id='h'"); // the main HoD
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [hod,maintenance,student]=await Promise.all(['h','m','s'].map(u=>signIn({email:u+'@campus.test'},password)));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('A username spells its department: leading letters, minus a CR / HoD tag',()=>{
 for(const [name,code] of [['AICR01','ai'],['AIHoD','ai'],['aicr02','ai'],['CSBS23','csbs'],['CSBSCR02','csbs'],['CSBSHoD','csbs'],['cse12','cse'],['ab.cd','ab'],['AIML1','aiml']] as const)assert.equal(departmentCode(name),code,name);
 for(const name of ['Rishabh','cr01','hod','a1','123','x_y','-ai1'])assert.equal(departmentCode(name),null,name+' has no department code');
});

test('The main HoD uploads one 6-column sheet; every username gets its department from its letters',async()=>{
 assert.equal((await student.post('/access/import-accounts',await sheet([['AICR01','1234','','','','']]))).status,403);
 assert.equal((await maintenance.post('/access/import-accounts',await sheet([['AICR01','1234','','','','']]))).status,403);
 const template=await hod.get('/access/accounts-template');assert.equal(template.status,200);
 const tpl=new ExcelJS.Workbook();await tpl.xlsx.load(Buffer.from(await template.arrayBuffer()) as any);assert.deepEqual((tpl.worksheets[0].getRow(1).values as any[]).slice(1),HEAD,'the template has the 6 columns and no Department');
 const r=await ok(hod.post('/access/import-accounts',await sheet([
  ['AICR01',1234,'AIHoD',link('AIHoD@123'),'MH1',link('MH@123')],   // numeric password cell and hyperlink cells
  ['CSBSCR01','abcd','CSBSHoD','CSBS@123','',''],
  ['aicr02','5678','','','',''],
 ])));
 assert.deepEqual(r.created,{STUDENT:3,HOD:2,MAINTENANCE_HEAD:1});assert.deepEqual(r.departmentsCreated,['AI','CSBS'],'departments appear the first time their code does');assert.deepEqual(r.byDepartment,{AI:3,CSBS:2});
 for(const [u,d,role] of [['aicr01','ai','STUDENT'],['aicr02','ai','STUDENT'],['aihod','ai','HOD'],['csbscr01','csbs','STUDENT'],['csbshod','csbs','HOD'],['mh1','maintenance','MAINTENANCE_HEAD']])assert.deepEqual({...dept(u)},{department_id:d,role},u);
 assert.equal(one('SELECT name FROM departments WHERE id=?','ai').name,'AI');assert.equal(one('SELECT name FROM departments WHERE id=?','maintenance').name,'Campus Maintenance');
 assert.ok(!one('SELECT password_hash FROM users WHERE username=?','aicr01').password_hash.includes('1234'),'passwords are hashed');
 // Uploading the same sheet again creates nothing new and no new departments.
 const again=await ok(hod.post('/access/import-accounts',await sheet([['AICR01','1234','AIHoD','AIHoD@123','MH1','MH@123']])));assert.deepEqual(again.created,{STUDENT:0,HOD:0,MAINTENANCE_HEAD:0});assert.deepEqual(again.departmentsCreated,[]);assert.equal(again.updated,3);
});

test('Each account signs in with its username and gets exactly its portals',async()=>{
 const a=await signIn({username:'AICR01'},'1234');assert.equal(a.status,200);assert.deepEqual(a.user.portals,['STUDENT']);assert.equal(a.user.role,'STUDENT');
 const h=await signIn({username:'AIHOD'},'AIHoD@123');assert.deepEqual(h.user.portals,['HOD','STUDENT']);assert.equal(h.user.role,'HOD');
 const m=await signIn({username:'mh1'},'MH@123');assert.deepEqual(m.user.portals,['MAINTENANCE_HEAD','STUDENT']);
 assert.equal((await signIn({username:'aicr01'},'nope')).status,401);
 assert.equal((await a.post('/auth/portal',{portal:'HOD'})).status,403,'a student cannot switch into the HoD portal');
 assert.equal((await m.post('/auth/portal',{portal:'HOD'})).status,403);assert.equal((await h.post('/auth/portal',{portal:'MAINTENANCE_HEAD'})).status,403);
});

test('Departments are separate: only the AI HoD sees AI complaints; Maintenance Heads see approved ones from every department',async()=>{
 const stu=await signIn({username:'aicr01'},'1234');const aiHod=await signIn({username:'aihod'},'AIHoD@123');const csbsHod=await signIn({username:'csbshod'},'CSBS@123');const mh=await signIn({username:'mh1'},'MH@123');
 const {id}=await ok(stu.post('/complaints',complaintForm({building:'AI Block',floor:'1',room:'Lab 3'})),201);
 assert.equal(one('SELECT department_id FROM complaints WHERE id=?',id).department_id,'ai','the complaint belongs to the complainant\'s department');
 assert.ok((await ok(aiHod.get('/complaints'))).some((c:any)=>c.id===id),'the AI HoD sees it');
 assert.equal((await csbsHod.get('/complaints/'+id)).status,404,'the CSBS HoD does not');assert.ok(!(await ok(csbsHod.get('/complaints'))).some((c:any)=>c.id===id));
 assert.equal((await hod.get('/complaints/'+id)).status,404,'the main HoD manages accounts but still sees only their own department\'s complaints');
 assert.equal((await csbsHod.post(`/complaints/${id}/hod`,{action:'approve'})).status,404,'another department\'s HoD cannot approve it');
 assert.equal((await mh.get('/complaints/'+id)).status,404,'Maintenance cannot see it before its HoD approves');assert.equal((await maintenance.get('/complaints/'+id)).status,404);
 await ok(aiHod.post(`/complaints/${id}/hod`,{action:'approve'}));
 for(const client of [mh,maintenance])assert.equal((await client.get('/complaints/'+id)).status,200,'after approval every Maintenance Head sees it, whatever their own department');
 assert.ok((await ok(mh.get('/complaints'))).some((c:any)=>c.id===id));assert.equal((await csbsHod.get('/complaints/'+id)).status,404);
 assert.ok((await ok(mh.get('/notifications'))).some((n:any)=>n.complaint_id===id),'every Maintenance Head is told');
 // Technicians are shared: a CSE technician can be assigned to an AI complaint, and so can an ECE one.
 const techs=await ok(mh.get('/technicians'));assert.deepEqual(techs.map((t:any)=>t.id).sort(),['t','t2']);
 await ok(mh.post(`/complaints/${id}/severity`,{severity:'Minor',category:'Electrical'}));await ok(mh.post(`/complaints/${id}/assign`,{technicianIds:['t','t2']}));
 assert.equal((await ok(stu.get('/complaints/'+id))).assignments.length,2);
});

test('Only the main HoD creates departments and HoD / Maintenance Head accounts; other HoDs add Complainants to their own department',async()=>{
 const aiHod=await signIn({username:'aihod'},'AIHoD@123');
 const upload=async(rows:any[][])=>aiHod.post('/access/import-accounts',await sheet(rows));
 const added=await ok(upload([['AICR03','9999','','','','']]));assert.deepEqual(added.created,{STUDENT:1,HOD:0,MAINTENANCE_HEAD:0});assert.deepEqual(added.departmentsCreated,[]);
 for(const [rows,why] of [[[['CSBSCR09','9999','','','','']],'another department'],[[['EEECR01','9999','','','','']],'a department that does not exist'],[[['','','AIHoD2','xxxx1','','']],'an HoD account'],[[['','','','','MH2','mmmm']],'a Maintenance Head account']] as const){
  assert.equal((await upload(rows as any)).status,403,why);
 }
 assert.equal(one('SELECT id FROM users WHERE username IN (?,?,?,?)','csbscr09','eeecr01','aihod2','mh2'),undefined,'nothing was created');
 assert.equal(one('SELECT id FROM departments WHERE id=?','eee'),undefined);
 // Managing accounts: own department only, and never Maintenance Heads.
 await ok(aiHod.post(`/access/users/${idOf('aicr03')}/password`,{password:'new1'}));assert.equal((await signIn({username:'aicr03'},'new1')).status,200);
 for(const u of ['csbscr01','mh1'])assert.equal((await aiHod.post(`/access/users/${idOf(u)}/password`,{password:'zzzz'})).status,404,'cannot reset '+u);
 assert.equal((await aiHod.post(`/access/users/${idOf('csbscr01')}/status`,{active:false})).status,404);
 await ok(hod.post(`/access/users/${idOf('csbscr01')}/password`,{password:'csb1'}));assert.equal((await signIn({username:'csbscr01'},'csb1')).status,200,'the main HoD manages every department');
 const mine=await ok(aiHod.get('/access'));assert.equal(mine.isAdmin,false);assert.ok(mine.users.length>0&&mine.users.every((u:any)=>u.department_id==='ai'&&u.role!=='MAINTENANCE_HEAD'));assert.deepEqual(mine.departments.map((d:any)=>d.id),['ai']);
 const everyone=await ok(hod.get('/access'));assert.equal(everyone.isAdmin,true);assert.ok(['ai','csbs'].every(d=>everyone.departments.some((x:any)=>x.id===d))&&!everyone.departments.some((x:any)=>x.id==='maintenance'));assert.ok(everyone.users.some((u:any)=>u.role==='MAINTENANCE_HEAD'));
});

test('Bad rows reject the whole sheet; re-uploading an existing username changes its password',async()=>{
 const before=one('SELECT count(*) AS n FROM users').n;
 const bad=async(rows:any[][],match:RegExp,head:string[]=HEAD)=>{const r=await hod.post('/access/import-accounts',await sheet(rows,head));const body=await r.json() as any;assert.equal(r.status,400,JSON.stringify(body));assert.match(body.error,match);};
 await bad([['Rishabh','1234','','','','']],/Row 2.*department code/);                       // no department letters
 await bad([['aicr10','1234','','','',''],['x','1234','','','','']],/Row 3/);                // a later row is bad
 await bad([['aicr10','123','','','','']],/at least 4/);                                     // password too short
 await bad([['aicr10','','','','','']],/must both be filled/);                               // password missing
 await bad([['bad name1','1234','','','','']],/Usernames need/);                              // space in username
 await bad([['aicr10','1234','aicr10','abcd','','']],/more than once/);                       // duplicate in the sheet
 await bad([['aihod','1234','','','','']],/already belongs to a HoD/);                        // existing username, other role
 await bad([['','','mh1','abcd','','']],/already belongs to a Maintenance Head/);             // existing username, other role
 await bad([['aicr10','1234','','','','',  'ai']],/Department column is no longer used/,[...HEAD,'Department']);
 await bad([['aicr10','1234']],/needs a matching/,['Username']);
 assert.equal(one('SELECT count(*) AS n FROM users').n,before,'nothing from a rejected sheet was imported');
 const s=await signIn({username:'aicr01'},'1234');assert.equal(s.status,200);
 const r=await ok(hod.post('/access/import-accounts',await sheet([['aicr01','newp','','','','']])));assert.equal(r.updated,1);
 assert.equal((await s.get('/auth/me')).status,401,'old sessions end when the password changes');assert.equal((await signIn({username:'aicr01'},'1234')).status,401);assert.equal((await signIn({username:'aicr01'},'newp')).status,200);
 await ok(hod.post('/access/import-accounts',await sheet([['aicr01','1234','','','','']]))); // restore for the tests below
});

test('Rooms belong to everyone; a Maintenance Head acting as a complainant picks a department; technicians are campus-wide',async()=>{
 const mh=await signIn({username:'mh1'},'MH@123');const stu=await signIn({username:'aicr01'},'1234');
 run("INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES('tw-csbs','csbs','','','CSBS_Lab','','x.glb','CSBS_Lab.glb',1,'h',?)",new Date().toISOString());
 const names=(await ok(mh.get('/departments'))).map((d:any)=>d.id);assert.ok(['ai','csbs','cse','ece'].every(d=>names.includes(d))&&!names.includes('maintenance'));
 assert.deepEqual((await ok(stu.get('/departments'))).map((d:any)=>d.id),['ai'],'everyone else has exactly one department');
 for(const [who,client] of [['Maintenance Head',mh],['AI student',stu],['CSBS HoD',await signIn({username:'csbshod'},'CSBS@123')]] as const)assert.ok((await ok(client.get('/twins'))).some((t:any)=>t.id==='tw-csbs'),`${who} sees every room, whatever department it was uploaded under`);
 await ok(mh.post('/auth/portal',{portal:'STUDENT'}));
 assert.equal((await mh.post('/complaints',complaintForm({building:'B',floor:'1',room:'R1'}))).status,400,'a department is needed');
 assert.equal((await mh.post('/complaints',complaintForm({twinId:'tw-csbs',building:'B',floor:'1'}))).status,400,'even with a room: rooms belong to no department, so the complainant names one');
 const a=await ok(mh.post('/complaints',complaintForm({building:'B',floor:'1',room:'R1',department:'ai'})),201);assert.equal(one('SELECT department_id FROM complaints WHERE id=?',a.id).department_id,'ai');
 const b=await ok(mh.post('/complaints',complaintForm({twinId:'tw-csbs',building:'B',floor:'1',department:'csbs'})),201);assert.deepEqual({...one('SELECT department_id,room FROM complaints WHERE id=?',b.id)},{department_id:'csbs',room:'CSBS_Lab'});
 assert.equal((await mh.post('/complaints',complaintForm({building:'B',floor:'1',room:'R1',department:'maintenance'}))).status,400,'the pseudo-department is not a real choice');
 const c=await ok(stu.post('/complaints',complaintForm({twinId:'tw-csbs',building:'AI Block',floor:'1'})),201);assert.equal(one('SELECT department_id FROM complaints WHERE id=?',c.id).department_id,'ai','an AI student can use any room; the complaint still belongs to AI');
 await ok(mh.post('/auth/portal',{portal:'MAINTENANCE_HEAD'}));
 const noFile=await mh.post('/twins',(()=>{const f=new FormData();f.set('description','x');return f;})());assert.equal(noFile.status,400);assert.match(((await noFile.json()) as any).error,/Choose a room model/,'uploading needs only the file; the name comes from it');
 assert.equal(all('SELECT id FROM departments WHERE id=?','maintenance').length,1);
});

test('An HoD switches to the Complainant portal, acts exactly as a complainant there, and switches back',async()=>{
 const h=await signIn({username:'aihod'},'AIHoD@123');
 const other=await signIn({username:'aicr02'},'5678');const {id:otherId}=await ok(other.post('/complaints',complaintForm({building:'B',floor:'1',room:'R1'})),201);
 assert.equal((await ok(h.post('/auth/portal',{portal:'STUDENT'}))).user.role,'STUDENT');assert.equal((await ok(h.get('/auth/me'))).user.role,'STUDENT','the choice is remembered for this session');
 assert.equal((await h.get('/access')).status,403,'HoD-only pages are closed while in the Complainant portal');
 const {id}=await ok(h.post('/complaints',complaintForm({building:'B',floor:'1',room:'R2'})),201);assert.equal(one('SELECT department_id FROM complaints WHERE id=?',id).department_id,'ai');
 const mine=await ok(h.get('/complaints'));assert.ok(mine.some((c:any)=>c.id===id));assert.ok(!mine.some((c:any)=>c.id===otherId),'only their own complaints as a complainant');
 await ok(h.post('/auth/portal',{portal:'HOD'}));const deptList=await ok(h.get('/complaints'));assert.ok(deptList.some((c:any)=>c.id===otherId)&&deptList.some((c:any)=>c.id===id),'back in the HoD portal they see the department again');
 const m=await signIn({username:'mh1'},'MH@123');await ok(m.post('/auth/portal',{portal:'STUDENT'}));assert.equal((await m.get('/technicians')).status,403,'maintenance tools are closed in the Complainant portal');
});

test('A new sheet replaces the old one: moved accounts follow their department, missing ones are disabled, nothing else is touched',async()=>{
 // An account from an older sheet that sits in the wrong department (the uploader's, as the first version of the upload did).
 run("INSERT INTO users(id,name,email,password_hash,role,department_id,identification,username) VALUES('old-hod','cbhod','cbhod@accounts.ratchet',?,'HOD','cse','X','cbhod')",hashPassword('oldpw'));
 await ok(hod.post('/access/import-accounts',await sheet([['REPCR01','1111','','','',''],['REPCR02','2222','','','',''],['REPCR03','3333','','','','']])));
 const gone=await signIn({username:'repcr02'},'2222');assert.equal(gone.status,200);
 assert.equal((await hod.post('/access/import-accounts',await sheet([['CBCR01','1234','CBHoD','5555','','']]))).status,200,'merge mode: moving an existing account to the department its username names just works');
 assert.equal(one('SELECT department_id FROM users WHERE username=?','cbhod').department_id,'cb');run("UPDATE users SET department_id='cse' WHERE username='cbhod'"); // put it back so the replace below has something to move

 const rows=[['REPCR01','4444','CBHoD','5555','','']];
 const expectedDisabled=(all("SELECT username FROM users WHERE username IS NOT NULL AND active=1 AND is_admin=0 AND username NOT IN ('repcr01','cbhod')") as any[]).map(u=>u.username).sort();
 assert.ok(expectedDisabled.includes('repcr02')&&expectedDisabled.includes('repcr03'));

 // Preview: reports everything and changes nothing.
 const preview=await ok(hod.post('/access/import-accounts?mode=replace&dryRun=1',await sheet(rows)));
 assert.equal(preview.dryRun,true);assert.deepEqual(preview.moved,[{username:'cbhod',from:'Computer Science',to:'CB'}]);assert.deepEqual(preview.disable.map((u:any)=>u.username).sort(),expectedDisabled);assert.equal(preview.updated,2);
 assert.equal(one('SELECT department_id FROM users WHERE username=?','cbhod').department_id,'cse');assert.equal(one('SELECT active FROM users WHERE username=?','repcr02').active,1);assert.equal((await signIn({username:'repcr02'},'2222')).status,200);
 // An HoD who is not the main HoD only ever replaces their own department's Complainant accounts.
 const aiHod=await signIn({username:'aihod'},'AIHoD@123');
 const scoped=await ok(aiHod.post('/access/import-accounts?mode=replace&dryRun=1',await sheet([['AICR01','1234','','','','']])));
 assert.ok(scoped.disable.length>0&&scoped.disable.every((u:any)=>u.role==='STUDENT'&&u.department==='AI'),'only AI Complainants');assert.ok(!scoped.disable.some((u:any)=>['aihod','mh1','csbscr01','csbshod'].includes(u.username)));

 // Apply.
 const done=await ok(hod.post('/access/import-accounts?mode=replace',await sheet(rows)));
 assert.equal(done.disabled,expectedDisabled.length);assert.deepEqual(done.moved,[{username:'cbhod',from:'Computer Science',to:'CB'}]);assert.deepEqual(done.departmentsCreated,[],'CB already exists from the merge step above');
 assert.equal(one('SELECT department_id FROM users WHERE username=?','cbhod').department_id,'cb','moved to the department its username names');
 assert.equal((await signIn({username:'cbhod'},'5555')).status,200);assert.equal((await signIn({username:'cbhod'},'oldpw')).status,401);assert.equal((await signIn({username:'repcr01'},'4444')).status,200);
 for(const u of ['repcr02','repcr03','aicr01','aihod','mh1'])assert.equal(one('SELECT active FROM users WHERE username=?',u).active,0,u+' was left out of the sheet, so it is disabled (not deleted)');
 assert.equal((await signIn({username:'repcr02'},'2222')).status,401,'a disabled account cannot sign in');assert.equal((await gone.get('/auth/me')).status,401,'and its open sessions end');
 for(const id of ['s','h','m','t','t2'])assert.equal(one('SELECT active FROM users WHERE id=?',id).active,1,'email-based and seeded accounts are never touched');
 assert.equal((await hod.get('/auth/me')).status,200,'the uploader stays signed in');assert.ok(one('SELECT count(*) AS n FROM complaints').n>0&&one('SELECT count(*) AS n FROM users WHERE username=?','aicr01').n===1,'history and the accounts themselves remain');
 // Putting an account back in a later sheet re-enables it, with the new password.
 const back=await ok(hod.post('/access/import-accounts?mode=replace',await sheet([...rows,['REPCR02','6666','','','','']])));assert.equal(back.updated,3);
 assert.equal((await signIn({username:'repcr02'},'6666')).status,200);assert.equal((await signIn({username:'repcr02'},'2222')).status,401);
});

test('Each dev port keeps its own session: the same login page works on every port and sessions never collide',async()=>{
 // Node's fetch normalizes Host; raw HTTP preserves the frontend Host the way Vite's proxy does.
 const portalFetch=async(url:string,options:any)=>{const {request}=await import('node:http');return new Promise<Response>((resolve,reject)=>{const req=request(url,{method:options.method||'GET',headers:options.headers},res=>{const chunks:Buffer[]=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{const headers=new Headers();for(const [k,v] of Object.entries(res.headers))if(v)headers.set(k,Array.isArray(v)?v.join(', '):v);resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers}));});});req.on('error',reject);req.end(options.body);});};
 const signInOn=async(port:number,email:string)=>{const r=await portalFetch(base+'/auth/login',{method:'POST',headers:{host:`127.0.0.1:${port}`,'Content-Type':'application/json'},body:JSON.stringify({email,password})});assert.equal(r.status,200);return {cookie:r.headers.get('set-cookie')!.split(';')[0],csrf:((await r.json()) as any).csrf};};
 const a=await signInOn(5173,'s@campus.test'),b=await signInOn(5174,'h@campus.test'),c=await signInOn(5175,'m@campus.test');
 assert.deepEqual([a,b,c].map(x=>x.cookie.split('=')[0]),['campus_session_5173','campus_session_5174','campus_session_5175'],'one cookie name per port');
 const jar=[a,b,c].map(x=>x.cookie).join('; ');
 for(const [port,role] of [[5173,'STUDENT'],[5174,'HOD'],[5175,'MAINTENANCE_HEAD']] as const){const me=await portalFetch(base+'/auth/me',{headers:{host:`127.0.0.1:${port}`,cookie:jar}});assert.equal(me.status,200);assert.equal(((await me.json()) as any).user.role,role,`port ${port} shows its own session even though the browser sends all three cookies`);}
 // Signing out on one port leaves the others signed in.
 assert.equal((await portalFetch(base+'/auth/logout',{method:'POST',headers:{host:'127.0.0.1:5174',cookie:jar,'X-CSRF-Token':b.csrf}})).status,200);
 for(const [port,expected] of [[5173,200],[5174,401],[5175,200]] as const)assert.equal((await portalFetch(base+'/auth/me',{headers:{host:`127.0.0.1:${port}`,cookie:jar}})).status,expected,`port ${port}`);
 // A port only reads its own cookie: a request to port 5175 carrying just port 5173's cookie is not signed in there.
 assert.equal((await portalFetch(base+'/auth/me',{headers:{host:'127.0.0.1:5175',cookie:a.cookie}})).status,401);
 // The same account can be signed in on two ports at once, each with its own token.
 const x1=await signInOn(5173,'h@campus.test'),x2=await signInOn(5175,'h@campus.test');assert.notEqual(x1.csrf,x2.csrf);
 // Any other address (the production port) uses a single cookie.
 const plain=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'s@campus.test',password})});assert.ok(plain.headers.get('set-cookie')!.startsWith('campus_session='));
});

test('Only failed sign-ins count towards the rate limit, so a classroom is not locked out',async()=>{
 const statuses:number[]=[];for(let i=0;i<45;i++)statuses.push((await signIn({username:'nobody'+i},'wrong')).status); // a different name each time: this checks the per-IP limit (one account name is limited separately, see security.test.ts)
 assert.ok(statuses.slice(0,15).every(s=>s===401),'ordinary wrong passwords are answered normally at first');assert.ok(statuses.includes(429),'repeated failures are eventually blocked');
});
