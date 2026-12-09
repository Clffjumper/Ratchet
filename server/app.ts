import {twinsRouter} from './twins.js';
import {cubeRemovalsRouter,recordRemoval,announceRemoval} from './cube-removals.js';
import {accessRouter} from './access.js';
import express,{type Request,type Response,type NextFunction} from 'express';
import helmet from 'helmet';
import {rateLimit} from 'express-rate-limit';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {z} from 'zod';
import {all,one,run,id,now,transaction,transition,audit,dataDir,recordEvent} from './db.js';
import {trackingFor,slaRules,setSlaRules,SLA_DEFAULTS,resolutionStats,STAGES} from './progress.js';
import {session,createSession,verifyPassword,hashPassword,digest,canAccess,requireRole,portalRoles,portalsFor,sessionCookie,isMaintenance,type User} from './auth.js';
import {upload,validateFiles,saveFiles,cleanup} from './files.js';
import {subscribe,notify,notifyUsers,emit} from './notifications.js';
import {analyze} from './ai.js';
import {analyseDraft,draftConfigured,draftAvailable,mlAvailable,mlConfigured} from './draft-analysis.js';
import {short,bodyText,severity,categories} from './validation.js';
export const app=express();
/** How many Energon cubes one complaint can mark in its room. */
export const MAX_SPOTS=10;
app.disable('x-powered-by');
app.use(helmet({contentSecurityPolicy:{directives:{'img-src':["'self'",'blob:','data:'],'connect-src':["'self'"],'script-src':["'self'"], 'style-src':["'self'","'unsafe-inline'"]}}}));
app.use(express.json({limit:'150kb'}));
app.use('/api',(_req,res,next)=>{res.setHeader('Cache-Control','no-store');next();});
app.get('/api/health',(_req,res)=>res.json({status:'ok'}));
// Only FAILED sign-ins count towards the limit, so a classroom sharing one campus IP is not locked out, while password guessing still is.
const loginLimit=rateLimit({windowMs:15*60000,limit:30,standardHeaders:'draft-8',legacyHeaders:false,skipSuccessfulRequests:true,message:{error:'Too many failed sign-in attempts. Please wait a few minutes and try again.'}});
// A second limit per account name, so one account cannot be guessed at from many different IPs (short passwords make this matter).
const accountLoginLimit=rateLimit({windowMs:15*60000,limit:10,skipSuccessfulRequests:true,keyGenerator:req=>String(req.body?.username||req.body?.email||'').trim().toLowerCase().slice(0,200)||'none',validate:{keyGeneratorIpFallback:false},message:{error:'Too many failed sign-in attempts for this account. Please wait 15 minutes and try again.'}});
// Checked when the account does not exist, so a wrong username takes as long to reject as a wrong password.
const DUMMY_HASH=hashPassword('not-a-real-account');
// One login page for everyone: sign in with a username (from the accounts sheet) or, for older accounts, an email.
app.post('/api/auth/login',loginLimit,accountLoginLimit,(req,res)=>{
 const input=z.object({username:z.string().trim().max(200).optional(),email:z.string().trim().max(200).optional(),password:z.string().min(1).max(200)}).parse(req.body);
 const login=(input.username||input.email||'').toLowerCase();if(!login)throw Object.assign(new Error('Enter your username.'),{status:400});
 const user=one('SELECT * FROM users WHERE username=? OR lower(email)=? LIMIT 1',login,login);
 if(!user)verifyPassword(input.password,DUMMY_HASH);
 if(!user||!user.active||!verifyPassword(input.password,user.password_hash))return res.status(401).json({error:'Incorrect username or password.'});
 if(!portalRoles.includes(user.role))return res.status(403).json({error:'This account has no portal access. Technician work is managed by the Maintenance Head; portal access is managed by the HoD.'});
 const csrf=createSession(user.id,res,sessionCookie(req));audit(null,user.id,'login');const {password_hash,phone,...safe}=user;
 res.json({user:{...safe,accountRole:user.role,portals:portalsFor(user.role)},csrf});
});
app.use('/api',session);
app.use('/api/access',accessRouter);
app.use('/api/twins',twinsRouter);
app.use('/api/cube-removals',cubeRemovalsRouter);
app.get('/api/auth/me',(req,res)=>res.json({user:req.user,csrf:req.csrf}));
// Departments the user can pick from (Maintenance Heads belong to none, so they choose; everyone else has exactly one).
app.get('/api/departments',(req,res)=>res.json(isMaintenance(req.user)?all("SELECT id,name FROM departments WHERE id<>'maintenance' ORDER BY name"):all('SELECT id,name FROM departments WHERE id=?',req.user.department_id)));
// HoDs and Maintenance Heads switch between their own portal and the Complainant portal without signing in again.
app.post('/api/auth/portal',(req,res)=>{
 const {portal}=z.object({portal:z.enum(['STUDENT','HOD','MAINTENANCE_HEAD'])}).parse(req.body);
 if(!req.user.portals?.includes(portal))throw Object.assign(new Error('Your account cannot use that portal.'),{status:403});
 run('INSERT INTO session_portals(token_hash,portal) VALUES(?,?) ON CONFLICT(token_hash) DO UPDATE SET portal=excluded.portal',digest(req.sessionToken),portal);
 audit(null,req.user.id,'portal_switched',{portal});res.json({user:{...req.user,role:portal}});
});
app.post('/api/auth/logout',(req,res)=>{run('DELETE FROM sessions WHERE token_hash=?',digest(req.sessionToken));res.clearCookie(sessionCookie(req),{path:'/'});res.json({ok:true});});
app.get('/api/events',(req,res)=>{res.setHeader('Content-Type','text/event-stream');res.setHeader('Connection','keep-alive');res.setHeader('X-Accel-Buffering','no');res.flushHeaders();res.write('event: connected\ndata: {}\n\n');subscribe(req.user.id,res);const timer=setInterval(()=>{const valid=one('SELECT token_hash FROM sessions WHERE token_hash=? AND expires>?',digest(req.sessionToken),Date.now());if(!valid)return res.end();res.write(': heartbeat\n\n');},15000);req.on('close',()=>clearInterval(timer));});
app.get('/api/notifications',(req,res)=>res.json(all('SELECT n.*,c.number,c.title,c.student_id,c.department_id FROM notifications n JOIN complaints c ON c.id=n.complaint_id WHERE user_id=? ORDER BY n.created_at DESC LIMIT 100',req.user.id).filter(n=>canAccess(req.user,{id:n.complaint_id,student_id:n.student_id,department_id:n.department_id})||(req.user.role==='MAINTENANCE_HEAD'&&n.message.startsWith('Urgent:')))));
app.post('/api/notifications/read',(req,res)=>{run('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL',now(),req.user.id);res.json({ok:true});});
app.get('/api/technicians',(req,res)=>{requireRole(req,'MAINTENANCE_HEAD');res.json(all(`SELECT u.id,u.name,u.identification,t.specialization,(SELECT count(*) FROM assignments a JOIN complaints c ON c.id=a.complaint_id WHERE a.technician_id=u.id AND c.status NOT IN ('Closed','Resolved','Rejected')) AS workload FROM users u JOIN technicians t ON t.user_id=u.id ORDER BY u.name`));}); // technicians are shared: Maintenance Heads belong to no department
/** The same rule as canAccess(), written as SQL (`c` = complaints, `u` = the account that raised it), so lists load only the rows a user may see. canAccess() still runs on every row as a safety net. */
function visibleToSql(user:User):{sql:string;params:any[]}{
 if(user.role==='STUDENT')return user.department_id?{sql:"(c.student_id=? OR (c.department_id=? AND u.role='HOD'))",params:[user.id,user.department_id]}:{sql:'c.student_id=?',params:[user.id]};
 if(user.role==='HOD')return {sql:'c.department_id=?',params:[user.department_id]};
 if(user.role==='MAINTENANCE_HEAD')return {sql:"EXISTS(SELECT 1 FROM hod_decisions h WHERE h.complaint_id=c.id AND h.decision='approve')",params:[]};
 return {sql:'0',params:[]};
}
app.get('/api/complaints',(req,res)=>{const visible=visibleToSql(req.user);res.json(all(`SELECT c.*,u.name AS student_name,u.role AS raised_by_role,d.name AS department_name,(SELECT result FROM ai_analyses WHERE complaint_id=c.id ORDER BY rowid DESC LIMIT 1) AS ai_result FROM complaints c JOIN users u ON u.id=c.student_id JOIN departments d ON d.id=c.department_id WHERE ${visible.sql} ORDER BY c.created_at DESC`,...visible.params).filter(c=>canAccess(req.user,c)).map(c=>({...c,ai_result:c.ai_result?JSON.parse(c.ai_result):null,technician_ids:all('SELECT technician_id FROM assignments WHERE complaint_id=?',c.id).map(a=>a.technician_id)})));});
app.post('/api/complaints',rateLimit({windowMs:60000,limit:Number(process.env.COMPLAINT_RATE_LIMIT)||20,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'You are submitting complaints too quickly. Please wait a minute and try again.'}}),upload,async(req,res)=>{
 requireRole(req,'STUDENT');
 const coordinate=z.coerce.number().finite().min(-1000000).max(1000000).optional();
 const input=z.object({title:short,description:bodyText,building:short.optional(),floor:short.optional(),room:short.optional(),twinId:z.string().max(100).optional(),markerX:coordinate,markerY:coordinate,markerZ:coordinate,markerNote:z.string().trim().max(2000).optional(),department:z.string().trim().max(100).optional()}).parse(req.body);
 // A room chosen from the Digital Twin list supplies the building, floor and room name itself, so they can never disagree with it.
 let place={building:input.building,floor:input.floor,room:input.room};
 const twin=input.twinId?one('SELECT id,room FROM digital_twins WHERE id=?',input.twinId):null;
 // Digital Twin rooms are campus-wide and carry only a name: the room text is that name, while building and floor are what the complainant typed.
 if(input.twinId){if(!twin)throw Object.assign(new Error('Choose a room from the list.'),{status:400});place={building:input.building,floor:input.floor,room:twin.room};}
 // The complaint belongs to the complainant's department. A Maintenance Head (who has none) raising a complaint as a complainant must name one.
 let deptId:string=req.user.department_id;
 if(isMaintenance(req.user)){const d=one("SELECT id FROM departments WHERE id=? AND id<>'maintenance'",input.department||'');if(!d)throw Object.assign(new Error('Choose the department this complaint is for.'),{status:400});deptId=d.id;}
 // Marked spots: "spots" (JSON list, from the form) or the older single markerX/Y/Z + markerNote.
 const point=[input.markerX,input.markerY,input.markerZ];
 if(point.some(v=>v!==undefined)&&point.some(v=>v===undefined))throw Object.assign(new Error('A marked location needs a room and all three coordinates.'),{status:400});
 let spots:{x:number;y:number;z:number;note:string}[];
 try{spots=z.array(z.object({x:z.number().finite().min(-1000000).max(1000000),y:z.number().finite().min(-1000000).max(1000000),z:z.number().finite().min(-1000000).max(1000000),note:z.string().trim().max(2000).default('')})).max(MAX_SPOTS,`Mark at most ${MAX_SPOTS} spots.`).parse(req.body.spots===undefined||req.body.spots===''?[]:JSON.parse(String(req.body.spots)));}
 catch(e:any){throw Object.assign(new Error(e instanceof z.ZodError?(e.issues[0]?.message.startsWith('Mark at most')?e.issues[0].message:'A marked spot is invalid. Place the cube again.'):'A marked spot is invalid. Place the cube again.'),{status:400});}
 if(input.markerX!==undefined)spots.unshift({x:input.markerX,y:input.markerY!,z:input.markerZ!,note:input.markerNote||''});
 if(spots.length>MAX_SPOTS)throw Object.assign(new Error(`Mark at most ${MAX_SPOTS} spots.`),{status:400});
 if(spots.length&&!twin)throw Object.assign(new Error('A marked location needs a room and all three coordinates.'),{status:400});
 const first=spots[0];
 if(!place.building||!place.floor||!place.room)throw Object.assign(new Error('Enter the building and floor, and select the room.'),{status:400});
 const files=(req.files||[]) as Express.Multer.File[];const anns=await validateFiles(files,JSON.parse(req.body.annotations||'[]'),true);const cid=id();const written:string[]=[];
 try{transaction(()=>{const number=one('SELECT COALESCE(MAX(number),0)+1 AS n FROM complaints').n;run('INSERT INTO complaints(id,number,title,description,building,floor,room,student_id,department_id,status,created_at,updated_at,twin_id,marker_x,marker_y,marker_z,marker_note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',cid,number,input.title,input.description,place.building!,place.floor!,place.room!,req.user.id,deptId,'Submitted',now(),now(),twin?.id??null,first?.x??null,first?.y??null,first?.z??null,first?.note??'');spots.forEach((s,i)=>run('INSERT INTO complaint_spots(id,complaint_id,position,x,y,z,note) VALUES(?,?,?,?,?,?,?)',id(),cid,i+1,s.x,s.y,s.z,s.note));const fids=saveFiles(cid,req.user.id,files,anns,written);transition(cid,req.user.id,'Submitted','Complaint registered',{attachments:fids});transition(cid,req.user.id,'Pending HoD Review','Awaiting department review; AI recommendations do not replace inspection.');});}catch(e){cleanup(written);throw e;}
 notify(cid,'New complaint submitted for HoD review.');void analyze(cid);
 // Students of the same department see the cubes in the Digital Twin, so refresh their open pages too.
 for(const s of all("SELECT id FROM users WHERE active=1 AND role='STUDENT' AND department_id=? AND id<>?",deptId,req.user.id))emit(s.id,'');
 res.status(201).json({id:cid});
});
// Pre-submission analyser: stateless. Nothing is stored and no complaint or workflow event is created.
app.get('/api/analyser/status',async(req,res)=>{requireRole(req,'STUDENT');res.json({configured:await draftAvailable(),ai:!!process.env.AI_API_KEY,ml:await mlAvailable()});});
app.post('/api/complaints/analyse-draft',rateLimit({windowMs:60000,limit:10,standardHeaders:'draft-8',legacyHeaders:false,message:{error:'Too many analyses. Please wait a minute and try again.'}}),(req,_res,next)=>{requireRole(req,'STUDENT');next();},upload,async(req,res)=>{
 const parsed=z.object({title:z.string().trim().max(200).default(''),description:z.string().trim().max(10000).default(''),building_zone:z.string().trim().max(300).default(''),engine:z.enum(['ml','ai','auto']).default('auto')}).parse(req.body);
 const input={title:parsed.title,description:parsed.description,buildingZone:parsed.building_zone};const engine=parsed.engine;
 const files=(req.files||[]) as Express.Multer.File[];
 if(!input.title&&!input.description&&!files.length)throw Object.assign(new Error('Add a title, description or photo first.'),{status:400});
 // "ml" only ever uses our own model and "ai" only ever uses the API-key provider: one button each on the New complaint page.
 if(engine==='ml'&&!mlConfigured())throw Object.assign(new Error('The ML analyser is not set up on this server. You can still submit your complaint for HoD review.'),{status:503});
 if(engine==='ai'&&!process.env.AI_API_KEY)throw Object.assign(new Error('The AI analyser needs an API key, which is not set on this server. You can still submit your complaint for HoD review.'),{status:503});
 if(engine==='auto'&&!draftConfigured())throw Object.assign(new Error('The AI analyser is not configured on this server. You can still submit your complaint for HoD review.'),{status:503});
 const anns=await validateFiles(files,JSON.parse(req.body.annotations||'[]'),true);
 // Open complaints of the complainant's department, so the analyser can warn "this may already be reported". Only the number is ever shown back.
 const existing=req.user.department_id?all("SELECT number,title,description,building,floor,room,status FROM complaints WHERE department_id=? AND status NOT IN ('Closed','Rejected','Resolved') ORDER BY created_at DESC LIMIT 300",req.user.department_id).map(c=>({id:`CMP-${String(c.number).padStart(4,'0')}`,title:c.title,description:c.description,building_zone:[c.building,c.floor,c.room].filter(Boolean).join(', '),status:c.status})):[];
 try{res.json({...await analyseDraft({...input,existing,images:files.map((f,i)=>({buffer:f.buffer,name:path.basename(f.originalname).slice(0,200),annotations:anns[i]||[]}))},engine),analysedAt:now()});}
 catch(error){console.error(`analyse-draft (${engine}) failed:`,error instanceof Error?error.message:error);throw Object.assign(new Error(engine==='ml'?'The ML analyser is not responding. Start it with "npm run ml" and try again. You can still submit your complaint.':'The AI analyser could not complete this time. You can still submit your complaint.'),{status:502});}
});
function complaint(req:Request){const c=one('SELECT * FROM complaints WHERE id=?',req.params.id);if(!c||!canAccess(req.user,c))throw Object.assign(new Error('Complaint not found or access denied.'),{status:404});return c;}
/** For actions that belong to the person who raised the complaint (a department CR can read a HoD's complaint but not act on it). */
function ownComplaint(req:Request){const c=complaint(req);if(c.student_id!==req.user.id)throw Object.assign(new Error('Only the person who raised this complaint can do that.'),{status:403});return c;}
function allowed(c:any,statuses:string[]){if(!statuses.includes(c.status))throw Object.assign(new Error(`This action is not available while the complaint is ${c.status}. Reload to see the latest status.`),{status:409});}
const active=['Awaiting Maintenance Assignment','Technician Assigned','Work in Progress','Repair Required','Replacement Required','Awaiting Replacement'];
app.get('/api/complaints/:id',(req,res)=>{
 const c=complaint(req);const student=one('SELECT name,identification,role FROM users WHERE id=?',c.student_id);const staff=req.user.role!=='STUDENT';
 const byAuthor=(table:string)=>all(`SELECT t.*,u.name AS author_name FROM ${table} t LEFT JOIN users u ON u.id=t.author_id WHERE complaint_id=? ORDER BY t.created_at`,c.id);
 res.json({...c,student_name:student.name,raised_by_role:student.role,identification:student.identification,department_name:one('SELECT name FROM departments WHERE id=?',c.department_id).name,
 images:all('SELECT id,mime,original_name,created_at FROM complaint_images WHERE complaint_id=? ORDER BY created_at',c.id).map(i=>({...i,annotations:all('SELECT * FROM image_annotations WHERE image_id=?',i.id)})),
 spots:all('SELECT id,position,x,y,z,note,removed_at FROM complaint_spots WHERE complaint_id=? ORDER BY position',c.id),
 analyses:all('SELECT * FROM ai_analyses WHERE complaint_id=? ORDER BY rowid DESC',c.id).map(a=>({...a,result:a.result?JSON.parse(a.result):null})),
 decisions:byAuthor('hod_decisions'),clarifications:byAuthor('clarifications'),updates:byAuthor('maintenance_updates').filter(u=>staff||u.visibility!=='staff'),severity_history:byAuthor('severity_assessments'),replacements:byAuthor('replacement_requests'),
 // Complainants see who is working on the job, not internal instructions or staff IDs.
 assignments:all('SELECT a.*,u.name,t.specialization,u.identification FROM assignments a JOIN users u ON u.id=a.technician_id JOIN technicians t ON t.user_id=u.id WHERE complaint_id=?',c.id).map(a=>staff?a:{...a,instructions:'',identification:'',assigned_by:''}),
 history:all('SELECT h.*,u.name AS actor_name FROM status_history h LEFT JOIN users u ON u.id=h.actor_id WHERE complaint_id=? ORDER BY h.rowid',c.id)});
});
app.get('/api/files/:fileId',(req,res)=>{const f=one('SELECT i.*,c.student_id,c.department_id,c.id AS cid FROM complaint_images i JOIN complaints c ON c.id=i.complaint_id WHERE i.id=?',req.params.fileId);if(!f||!canAccess(req.user,{...f,id:f.cid}))return res.status(404).json({error:'Attachment not found.'});res.setHeader('Content-Type',f.mime);res.setHeader('Content-Disposition',`${f.mime.startsWith('image/')?'inline':'attachment'}; filename="${f.original_name.replace(/[^a-zA-Z0-9._-]/g,'_')}"`);res.sendFile(path.join(dataDir,'uploads',f.filename));});
app.post('/api/complaints/:id/hod',(req,res)=>{
 requireRole(req,'HOD');const c=complaint(req);allowed(c,['Pending HoD Review','Additional Information Requested']);
 const {action,reason}=z.object({action:z.enum(['approve','reject','clarify']),reason:z.string().trim().max(10000).default('')}).parse(req.body);
 if(action!=='approve'&&!reason)throw Object.assign(new Error('A reason or clarification question is required.'),{status:400});
 transaction(()=>{run('INSERT INTO hod_decisions VALUES(?,?,?,?,?,?)',id(),c.id,req.user.id,action,reason,now());if(action==='clarify'){run('INSERT INTO clarifications VALUES(?,?,?,?,?,?)',id(),c.id,req.user.id,'question',reason,now());transition(c.id,req.user.id,'Additional Information Requested',reason);}else if(action==='reject'){transition(c.id,req.user.id,'Rejected',reason);}else{transition(c.id,req.user.id,'HoD Approved',reason);transition(c.id,req.user.id,'Awaiting Maintenance Assignment','Forwarded to maintenance');}});
 notify(c.id,action==='approve'?'HoD approved the complaint.':action==='reject'?`HoD rejected the complaint: ${reason}`:`HoD requested information: ${reason}`);res.json({ok:true});
});
app.post('/api/complaints/:id/clarifications',upload,async(req,res)=>{
 requireRole(req,'STUDENT');const c=ownComplaint(req);allowed(c,['Additional Information Requested']);const message=bodyText.parse(req.body.message);const files=(req.files||[]) as Express.Multer.File[];const anns=await validateFiles(files,JSON.parse(req.body.annotations||'[]'),true);const written:string[]=[];
 try{transaction(()=>{allowed(complaint(req),['Additional Information Requested']);const fids=saveFiles(c.id,req.user.id,files,anns,written);run('INSERT INTO clarifications VALUES(?,?,?,?,?,?)',id(),c.id,req.user.id,'answer',message,now());transition(c.id,req.user.id,'Pending HoD Review',message,{attachments:fids,metadata:{clarificationReply:true}});});}catch(e){cleanup(written);throw e;}notify(c.id,'Student replied to the clarification request.');void analyze(c.id);res.json({ok:true});
});
app.post('/api/complaints/:id/severity',(req,res)=>{requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);allowed(c,[...active,'Pending Verification']);const input=z.object({severity,category:z.enum(categories),reason:z.string().trim().max(2000).default('')}).parse(req.body);transaction(()=>{run('UPDATE complaints SET final_severity=?,category=?,updated_at=? WHERE id=?',input.severity,input.category,now(),c.id);run('INSERT INTO severity_assessments VALUES(?,?,?,?,?,?)',id(),c.id,req.user.id,input.severity,input.reason,now());audit(c.id,req.user.id,'severity_confirmed',input);recordEvent(c.id,req.user.id,'severity_confirmed',{remarks:input.reason,metadata:{severity:input.severity,category:input.category}});});notify(c.id,`Maintenance confirmed severity: ${input.severity}.`,input.severity==='Major');res.json({ok:true});});
app.post('/api/complaints/:id/work-description',(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);allowed(c,[...active,'Pending Verification']);
 const {description}=z.object({description:z.string().trim().max(10000)}).parse(req.body);
 transaction(()=>{run('UPDATE complaints SET work_description=?,updated_at=? WHERE id=?',description,now(),c.id);audit(c.id,req.user.id,'work_description_updated',{description});recordEvent(c.id,req.user.id,'work_description_updated',{remarks:description});});
 notify(c.id,'Maintenance updated the work description.');res.json({ok:true});
});
app.post('/api/complaints/:id/assign',(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);allowed(c,active);if(!c.final_severity)throw Object.assign(new Error('Confirm final severity before assigning technicians.'),{status:400});
 const input=z.object({technicianIds:z.array(z.string()).min(1).max(20),instructions:z.string().trim().max(5000).default('')}).parse(req.body);
 for(const tid of input.technicianIds)if(!one('SELECT t.user_id FROM technicians t JOIN users u ON u.id=t.user_id WHERE user_id=?',tid))throw Object.assign(new Error('Technician not found.'),{status:400});
 transaction(()=>{const names:string[]=[];for(const tid of new Set(input.technicianIds)){const existing=one('SELECT id FROM assignments WHERE complaint_id=? AND technician_id=?',c.id,tid);run('INSERT INTO assignments(id,complaint_id,technician_id,assigned_by,instructions,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(complaint_id,technician_id) DO UPDATE SET instructions=excluded.instructions',id(),c.id,tid,req.user.id,input.instructions,now());const t=one('SELECT u.name,t.specialization FROM users u JOIN technicians t ON t.user_id=u.id WHERE u.id=?',tid);names.push(t.name);if(!existing)recordEvent(c.id,req.user.id,'technician_assigned',{metadata:{technicianId:tid,technicianName:t.name,specialization:t.specialization}});}
  // Instructions are internal to maintenance staff; the public status note only names the team.
  if(input.instructions)recordEvent(c.id,req.user.id,'assignment_instructions',{visibility:'staff',remarks:input.instructions,metadata:{technicianIds:input.technicianIds}});
  if(c.status==='Awaiting Maintenance Assignment'||c.status==='Technician Assigned')transition(c.id,req.user.id,'Technician Assigned',`Assigned: ${names.join(', ')}`);audit(c.id,req.user.id,'technicians_assigned',input);});notify(c.id,'Technician assignment updated.');res.json({ok:true});
});
app.post('/api/complaints/:id/updates',upload,async(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);allowed(c,[...active,'Pending Verification']);
 const entries=z.array(z.object({body:bodyText,kind:z.enum(['progress','problem','materials']).default('progress'),phase:z.enum(['','before','during','after']).default(''),visibility:z.enum(['public','staff']).default('public')})).min(1).max(50).parse(JSON.parse(req.body.entries||'[]'));const files=(req.files||[]) as Express.Multer.File[];const anns=await validateFiles(files,JSON.parse(req.body.annotations||'[]'));const written:string[]=[];
 try{transaction(()=>{allowed(complaint(req),[...active,'Pending Verification']);const fids=saveFiles(c.id,req.user.id,files,anns,written);for(const [i,e] of entries.entries()){run('INSERT INTO maintenance_updates(id,complaint_id,author_id,kind,body,attachment_id,created_at,phase,visibility) VALUES(?,?,?,?,?,?,?,?,?)',id(),c.id,req.user.id,e.kind,e.body,fids[i]||null,now(),e.phase,e.visibility);recordEvent(c.id,req.user.id,'maintenance_update',{remarks:e.body,visibility:e.visibility,attachments:fids[i]?[fids[i]]:[],metadata:{kind:e.kind,phase:e.phase||null}});}audit(c.id,req.user.id,'updates_published',{count:entries.length});});}catch(e){cleanup(written);throw e;}
 const publicCount=entries.filter(e=>e.visibility==='public').length;
 if(publicCount)notify(c.id,`${publicCount} maintenance update(s) published.`);else notifyUsers(c.id,all("SELECT id FROM users WHERE active=1 AND ((department_id=? AND role='HOD') OR role='MAINTENANCE_HEAD')",c.department_id).map(u=>u.id),'Internal maintenance note added.');res.json({ok:true});
});
app.post('/api/complaints/:id/decision',upload,async(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);allowed(c,active);
 const decision=z.enum(['Repair Required','Replacement Required']).parse(req.body.decision);
 const files=(req.files||[]) as Express.Multer.File[];const anns=await validateFiles(files,JSON.parse(req.body.annotations||'[]'),true);const written:string[]=[];
 const replacement=decision==='Replacement Required'?z.object({item:short,reason:bodyText,quantity:z.coerce.number().int().min(1).max(100000),estimatedCost:z.preprocess(v=>v===''||v===undefined?null:v,z.coerce.number().min(0).max(1e10).nullable()),urgency:severity,remarks:z.string().max(3000).default('')}).parse(req.body):null;
 try{transaction(()=>{allowed(complaint(req),active);const fids=saveFiles(c.id,req.user.id,files,anns,written);run('UPDATE complaints SET decision=? WHERE id=?',decision,c.id);if(replacement)run('INSERT INTO replacement_requests VALUES(?,?,?,?,?,?,?,?,?,?,?)',id(),c.id,req.user.id,replacement.item,replacement.reason,replacement.quantity,replacement.estimatedCost,replacement.urgency,replacement.remarks,fids[0]||null,now());transition(c.id,req.user.id,decision,replacement?'Replacement recommended; authorization and procurement are separate.':'Repair selected by maintenance',{attachments:fids,metadata:replacement?{item:replacement.item,quantity:replacement.quantity}:{}});});}catch(e){cleanup(written);throw e;}notify(c.id,decision+'.');res.json({ok:true});
});
app.post('/api/complaints/:id/work',(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);const {action,note,technicianId}=z.object({technicianId:z.string().min(1),action:z.enum(['accept','start','complete']),note:z.string().trim().max(5000).default('')}).parse(req.body);allowed(c,active);const assignment=one('SELECT * FROM assignments WHERE complaint_id=? AND technician_id=?',c.id,technicianId);
 if(!assignment)throw Object.assign(new Error('Select a technician assigned to this complaint.'),{status:400});
 if(action!=='accept'&&!assignment.accepted_at)throw Object.assign(new Error('Accept the assignment first.'),{status:400});
 if(action==='complete'&&!note)throw Object.assign(new Error('Provide a completion report for verification.'),{status:400});
 if(action==='complete'&&c.status!=='Work in Progress')throw Object.assign(new Error('Start work before reporting completion.'),{status:409});
 const technicianName=one('SELECT name FROM users WHERE id=?',technicianId)?.name;const recorded={technicianId,technicianName,recordedBy:'MAINTENANCE_HEAD'};
 const insertUpdate=(body:string)=>run("INSERT INTO maintenance_updates(id,complaint_id,author_id,kind,body,attachment_id,created_at) VALUES(?,?,?,'progress',?,NULL,?)",id(),c.id,req.user.id,body,now());
 transaction(()=>{audit(c.id,req.user.id,'technician_work_recorded',{technicianId,action,note});if(action==='accept'){if(!assignment.accepted_at)recordEvent(c.id,req.user.id,'assignment_accepted',{remarks:note,metadata:recorded});run('UPDATE assignments SET accepted_at=COALESCE(accepted_at,?) WHERE id=?',now(),assignment.id);audit(c.id,req.user.id,'assignment_accepted',{technicianId});insertUpdate('Assignment accepted.');}else{transition(c.id,req.user.id,action==='start'?'Work in Progress':'Pending Verification',note,{metadata:recorded});if(note)insertUpdate(note);}});notify(c.id,action==='complete'?'Technician reported completion. Maintenance verification required.':`Technician ${action==='accept'?'accepted the assignment':'started work'}.`);res.json({ok:true});
});
app.post('/api/complaints/:id/status',(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);const {status,note}=z.object({status:z.enum(['Awaiting Replacement','Resolved','Closed','Work in Progress']),note:bodyText}).parse(req.body);
 const from:Record<string,string[]>={'Awaiting Replacement':['Replacement Required'],'Resolved':['Pending Verification'],'Closed':['Resolved','Pending Verification',...active],'Work in Progress':['Pending Verification']};allowed(c,from[status]);
 // The Maintenance Head may close at any active stage (a note is required). Closing before "Resolved" is marked as an early close.
 transaction(()=>transition(c.id,req.user.id,status,note,status==='Closed'?{metadata:{closedBy:'maintenance',early:c.status!=='Resolved'}}:{}));notify(c.id,`Complaint ${status.toLowerCase()}: ${note}`);res.json({ok:true});
});
app.post('/api/complaints/:id/analyze',(req,res)=>{requireRole(req,'HOD','MAINTENANCE_HEAD');const c=complaint(req);allowed(c,['Pending HoD Review','Additional Information Requested',...active]);void analyze(c.id);res.status(202).json({ok:true});});
// ---------- Progress tracking & intelligence ----------
app.get('/api/tracking',(req,res)=>{
 const visible=visibleToSql(req.user);const rows=all(`SELECT c.id,c.student_id,c.department_id FROM complaints c JOIN users u ON u.id=c.student_id WHERE ${visible.sql} ORDER BY c.created_at DESC`,...visible.params).filter(c=>canAccess(req.user,c));
 res.json({items:rows.map(c=>trackingFor(c.id,req.user)),averageResolution:resolutionStats(req.user.department_id),stages:STAGES,sla:slaRules(req.user.department_id),syncedAt:now()});
});
app.get('/api/complaints/:id/tracking',(req,res)=>{const c=complaint(req);res.json(trackingFor(c.id,req.user,{full:true}));});
app.get('/api/sla',(req,res)=>{requireRole(req,'HOD','MAINTENANCE_HEAD');const values=slaRules(req.user.department_id);const meta=all('SELECT r.key,r.updated_at,u.name AS updated_by FROM sla_rules r LEFT JOIN users u ON u.id=r.updated_by WHERE r.department_id=?',req.user.department_id);
 res.json(Object.entries(SLA_DEFAULTS).map(([key,d])=>({key,label:d.label,description:d.description,responsible:d.responsible,defaultHours:d.hours,hours:values[key],updatedAt:meta.find(m=>m.key===key)?.updated_at||null,updatedBy:meta.find(m=>m.key===key)?.updated_by||null})));});
app.put('/api/sla',(req,res)=>{requireRole(req,'HOD');const rules=z.partialRecord(z.enum(Object.keys(SLA_DEFAULTS) as [string,...string[]]),z.number().min(.5).max(24*90)).parse(req.body?.rules);setSlaRules(req.user.department_id,req.user.id,rules);res.json({ok:true});});
app.post('/api/complaints/:id/schedule',(req,res)=>{
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);allowed(c,active);
 const iso=z.preprocess(v=>v===''||v===undefined?null:v,z.string().refine(v=>!Number.isNaN(Date.parse(v)),'Invalid date').nullable());
 const input=z.object({scheduledFor:iso,estimatedCompletion:iso,note:z.string().trim().max(2000).default('')}).parse(req.body);
 if(!input.scheduledFor&&!input.estimatedCompletion)throw Object.assign(new Error('Enter a scheduled visit or an estimated completion date.'),{status:400});
 if(input.scheduledFor&&input.estimatedCompletion&&Date.parse(input.estimatedCompletion)<Date.parse(input.scheduledFor))throw Object.assign(new Error('Estimated completion cannot be before the scheduled visit.'),{status:400});
 const s=input.scheduledFor?new Date(input.scheduledFor).toISOString():null;const e=input.estimatedCompletion?new Date(input.estimatedCompletion).toISOString():null;
 transaction(()=>{run('UPDATE complaints SET scheduled_for=COALESCE(?,scheduled_for),estimated_completion=COALESCE(?,estimated_completion),updated_at=? WHERE id=?',s,e,now(),c.id);recordEvent(c.id,req.user.id,'work_scheduled',{remarks:input.note,metadata:{scheduledFor:s,estimatedCompletion:e}});audit(c.id,req.user.id,'work_scheduled',input);});
 notify(c.id,s?`Work scheduled for ${new Date(s).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'})}.`:'Estimated completion date updated.');res.json({ok:true});
});
app.post('/api/complaints/:id/feedback',(req,res)=>{
 requireRole(req,'STUDENT');const c=ownComplaint(req);allowed(c,['Resolved','Closed']);
 const input=z.object({fixed:z.boolean(),rating:z.number().int().min(1).max(5).nullable().default(null),comments:z.string().trim().max(3000).default('')}).parse(req.body);
 if(!input.fixed&&!input.comments)throw Object.assign(new Error('Describe what is still wrong so the HoD can review the reopen request.'),{status:400});
 const resolved=one("SELECT created_at FROM progress_events WHERE complaint_id=? AND new_status='Resolved' ORDER BY created_at DESC,rowid DESC LIMIT 1",c.id);
 if(resolved&&one('SELECT 1 AS x FROM complaint_feedback WHERE complaint_id=? AND created_at>=?',c.id,resolved.created_at))throw Object.assign(new Error('Feedback for this resolution has already been submitted.'),{status:409});
 transaction(()=>{
  run('INSERT INTO complaint_feedback VALUES(?,?,?,?,?,?,?)',id(),c.id,req.user.id,input.fixed?1:0,input.rating,input.comments,now());
  recordEvent(c.id,req.user.id,'feedback_submitted',{remarks:input.comments,metadata:{fixed:input.fixed,rating:input.rating}});audit(c.id,req.user.id,'feedback_submitted',input);
  // A persisting issue goes back through the existing HoD approval workflow; maintenance does not get it directly.
  if(!input.fixed){recordEvent(c.id,req.user.id,'reopened',{previous:c.status,remarks:input.comments});transition(c.id,req.user.id,'Pending HoD Review',`Reopened by complainant: ${input.comments}`);}
  // "Yes, it's fixed" on a resolved complaint closes it.
  else if(c.status==='Resolved')transition(c.id,req.user.id,'Closed','Complainant confirmed the issue is fixed',{metadata:{closedBy:'complainant'}});
 });
 notify(c.id,input.fixed?`Complainant confirmed the fix${input.rating?` and rated the service ${input.rating}/5`:''}.${c.status==='Resolved'?' Complaint closed.':''}`:'Complainant reports the issue persists. Complaint reopened for HoD review.');res.json({ok:true});
});
// Maintenance Head removes one spot marked on a complaint; the complainant is then asked whether the issue there is fixed.
// complaints.marker_removed_at is set once every spot is removed (older views show the single spot as removed).
function removeSpot(req:Request,res:Response,pick:(c:any)=>any){
 requireRole(req,'MAINTENANCE_HEAD');const c=complaint(req);
 const spot=c.twin_id?pick(c):null;
 if(!spot)throw Object.assign(new Error('This complaint has no marked spot.'),{status:400});
 if(spot.removed_at)throw Object.assign(new Error('This spot has already been removed.'),{status:409});
 const {reason}=z.object({reason:z.string().trim().max(1000).default('')}).parse(req.body||{});let rid='';
 transaction(()=>{
  run('UPDATE complaint_spots SET removed_at=? WHERE id=?',now(),spot.id);
  const left=one('SELECT count(*) AS n FROM complaint_spots WHERE complaint_id=? AND removed_at IS NULL',c.id).n;
  run('UPDATE complaints SET marker_removed_at=?,updated_at=? WHERE id=?',left?null:now(),now(),c.id);
  rid=recordRemoval({twinId:c.twin_id,departmentId:c.department_id,complaintId:c.id,spotId:spot.id,x:spot.x,y:spot.y,z:spot.z,text:spot.note||c.title,studentId:c.student_id,removedBy:req.user.id,reason});
  recordEvent(c.id,req.user.id,'spot_removed',{remarks:reason,metadata:{twinId:c.twin_id,removalId:rid,spot:spot.position}});
 });
 announceRemoval(rid);res.json({ok:true,remaining:one('SELECT count(*) AS n FROM complaint_spots WHERE complaint_id=? AND removed_at IS NULL',c.id).n});
}
app.post('/api/complaints/:id/spots/:spotId/remove',(req,res)=>removeSpot(req,res,c=>one('SELECT * FROM complaint_spots WHERE id=? AND complaint_id=?',req.params.spotId,c.id)));
// Older single-spot route: removes the first spot still showing.
app.post('/api/complaints/:id/spot/remove',(req,res)=>removeSpot(req,res,c=>one('SELECT * FROM complaint_spots WHERE complaint_id=? ORDER BY removed_at IS NOT NULL,position LIMIT 1',c.id)));
app.get('/api/audit',(req,res)=>{requireRole(req,'HOD');res.json(all('SELECT a.*,u.name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id LEFT JOIN complaints c ON c.id=a.complaint_id WHERE c.department_id=? OR (a.complaint_id IS NULL AND u.department_id=?) ORDER BY a.rowid DESC LIMIT 500',req.user.department_id,req.user.department_id));});
app.use('/api',(_req,res)=>res.status(404).json({error:'API endpoint not found.'}));
if(existsSync(path.resolve('dist/index.html'))){app.use(express.static(path.resolve('dist')));app.get('/{*path}',(_req,res)=>res.sendFile(path.resolve('dist/index.html')));}
app.use((err:any,_req:Request,res:Response,_next:NextFunction)=>{const status=err instanceof z.ZodError||err instanceof SyntaxError||err.name==='MulterError'?400:err.status||500;if(status===500)console.error('Request error:',err.message);res.status(status).json({error:err instanceof z.ZodError?err.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('; '):err instanceof SyntaxError?'The request contained invalid data.':status===500?'The operation failed. Please try again.':err.message});});






