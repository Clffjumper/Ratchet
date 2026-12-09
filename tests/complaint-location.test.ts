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
 return {get:url=>fetch(base+url,{headers:{cookie}}),post:(url,body)=>fetch(base+url,{method:'POST',headers:{cookie,'X-CSRF-Token':csrf,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:JSON.stringify(body)})};}
async function ok(response:Promise<Response>,status=200){const r=await response;const body=await r.json() as any;assert.equal(r.status,status,JSON.stringify(body));return body;}
function form(fields:Record<string,string>){const f=new FormData();f.set('title','Fan not working');f.set('description','The ceiling fan has stopped.');for(const [k,v] of Object.entries(fields))f.set(k,v);return f;}
let student:Client,other:Client,hod:Client;
before(async()=>{
 run("INSERT INTO departments VALUES('cse','Computer Science'),('ece','Electronics')");
 for(const [id,role,dept] of [['s','STUDENT','cse'],['o','STUDENT','cse'],['h','HOD','cse'],['x','HOD','ece']])run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',id,'User '+id,id+'@campus.test',hashPassword(password),role,dept,id.toUpperCase());
 const twin=(tid:string,dept:string,uploader:string,room:string)=>run('INSERT INTO digital_twins(id,department_id,building,floor,room,description,filename,original_name,size,uploader_id,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',tid,dept,'LH','2',room,'','x.glb','x.glb',1,uploader,new Date().toISOString());
 twin('t-cse','cse','h','LH202');twin('t-ece','ece','x','EC101');
 server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));base=`http://127.0.0.1:${(server.address() as any).port}/api`;
 [student,other,hod]=await Promise.all(['s','o','h'].map(s=>login(s+'@campus.test')));
});
after(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));db.close();rmSync(temporary,{recursive:true,force:true});});

test('A complaint can be tied to a Digital Twin room and an exact point; the room supplies the location text',async()=>{
 const {id}=await ok(student.post('/complaints',form({twinId:'t-cse',building:'LH',floor:'2',room:'IGNORED',markerX:'1.5',markerY:'0.8',markerZ:'-3.25'})),201);
 const c=await ok(student.get('/complaints/'+id));
 assert.deepEqual([c.building,c.floor,c.room],['LH','2','LH202'],'the room name comes from the Digital Twin (the client\'s room text is ignored); building and floor are what the complainant typed');
 assert.deepEqual([c.twin_id,c.marker_x,c.marker_y,c.marker_z],['t-cse',1.5,0.8,-3.25]);
 assert.equal((await other.get('/complaints/'+id)).status,404,'another student still cannot see it');
 // The point is private to the complaint: it is NOT published as a shared Digital Twin marker.
 assert.deepEqual(await ok(other.get('/twins/t-cse/markers')),[]);
 assert.ok((await ok(hod.get('/complaints/'+id))).marker_x===1.5,'the department HoD sees the location');
});

test('A note describing the marked spot is saved with the point, and ignored without one',async()=>{
 const withNote=await ok(student.post('/complaints',form({twinId:'t-cse',building:'LH',floor:'2',markerX:'1',markerY:'2',markerZ:'3',markerNote:'  Fan above bench 3 grinds  '})),201);
 assert.equal((await ok(student.get('/complaints/'+withNote.id))).marker_note,'Fan above bench 3 grinds');
 const noPoint=await ok(student.post('/complaints',form({twinId:'t-cse',building:'LH',floor:'2',markerNote:'orphan note'})),201);
 assert.equal((await ok(student.get('/complaints/'+noPoint.id))).marker_note,'','a note without a marked spot is not stored');
 assert.equal((await student.post('/complaints',form({twinId:'t-cse',building:'LH',floor:'2',markerX:'1',markerY:'2',markerZ:'3',markerNote:'x'.repeat(2001)}))).status,400);
});

test('The point is optional, and legacy free-text locations still work',async()=>{
 const withRoom=await ok(student.post('/complaints',form({twinId:'t-cse',building:'LH',floor:'2'})),201);
 const a=await ok(student.get('/complaints/'+withRoom.id));assert.equal(a.room,'LH202');assert.equal(a.marker_x,null);
 const legacy=await ok(student.post('/complaints',form({building:'Block A',floor:'1',room:'Lab 3'})),201);
 const b=await ok(student.get('/complaints/'+legacy.id));assert.deepEqual([b.building,b.room,b.twin_id],['Block A','Lab 3',null]);
});

test('Invalid locations are rejected and nothing is created',async()=>{
 // Rooms belong to everyone: a room that was uploaded under another department can be used by any complainant.
 assert.equal((await student.post('/complaints',form({twinId:'t-ece',building:'LH',floor:'2'}))).status,201);
 const before=one('SELECT count(*) AS n FROM complaints').n;
 const bad=async(fields:Record<string,string>,status=400)=>assert.equal((await student.post('/complaints',form(fields))).status,status,JSON.stringify(fields));
 await bad({twinId:'t-cse'});                       // building and floor are always needed
 await bad({twinId:'does-not-exist',building:'LH',floor:'2'});
 await bad({markerX:'1',markerY:'2',markerZ:'3',building:'B',floor:'1',room:'R'}); // a point without a room
 await bad({twinId:'t-cse',building:'LH',floor:'2',markerX:'1',markerY:'2'});     // incomplete point
 await bad({twinId:'t-cse',building:'LH',floor:'2',markerX:'abc',markerY:'2',markerZ:'3'});
 await bad({twinId:'t-cse',building:'LH',floor:'2',markerX:'1e9',markerY:'2',markerZ:'3'});
 await bad({});                                      // no room at all
 await bad({building:'B',floor:'1'});                // room missing
 assert.equal(one('SELECT count(*) AS n FROM complaints').n,before);
});
