import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
export const dataDir=path.resolve(process.env.DATA_DIR || './data');
mkdirSync(path.join(dataDir,'uploads'),{recursive:true});
export const db=new DatabaseSync(path.join(dataDir,'campus.sqlite'));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS roles(name TEXT PRIMARY KEY);
INSERT OR IGNORE INTO roles VALUES ('STUDENT'),('HOD'),('MAINTENANCE_HEAD'),('TECHNICIAN'),('ADMIN');
CREATE TABLE IF NOT EXISTS departments(id TEXT PRIMARY KEY,name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,role TEXT NOT NULL REFERENCES roles(name),department_id TEXT REFERENCES departments(id),identification TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS technicians(user_id TEXT PRIMARY KEY REFERENCES users(id),specialization TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),csrf TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS complaints(id TEXT PRIMARY KEY,number INTEGER UNIQUE NOT NULL,title TEXT NOT NULL,description TEXT NOT NULL,building TEXT NOT NULL,floor TEXT NOT NULL,room TEXT NOT NULL,student_id TEXT NOT NULL REFERENCES users(id),department_id TEXT NOT NULL REFERENCES departments(id),status TEXT NOT NULL,category TEXT NOT NULL DEFAULT 'Other',final_severity TEXT,decision TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS complaint_images(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),uploader_id TEXT NOT NULL REFERENCES users(id),filename TEXT NOT NULL,mime TEXT NOT NULL,original_name TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS image_annotations(id TEXT PRIMARY KEY,image_id TEXT NOT NULL REFERENCES complaint_images(id),kind TEXT NOT NULL,x REAL NOT NULL,y REAL NOT NULL,x2 REAL,y2 REAL,note TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ai_analyses(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),status TEXT NOT NULL,result TEXT,error TEXT,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS hod_decisions(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),author_id TEXT NOT NULL REFERENCES users(id),decision TEXT NOT NULL,reason TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS clarifications(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),author_id TEXT NOT NULL REFERENCES users(id),kind TEXT NOT NULL,message TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS assignments(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),technician_id TEXT NOT NULL REFERENCES technicians(user_id),assigned_by TEXT NOT NULL REFERENCES users(id),instructions TEXT NOT NULL,accepted_at TEXT,created_at TEXT NOT NULL,UNIQUE(complaint_id,technician_id));
CREATE TABLE IF NOT EXISTS maintenance_updates(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),author_id TEXT NOT NULL REFERENCES users(id),kind TEXT NOT NULL,body TEXT NOT NULL,attachment_id TEXT REFERENCES complaint_images(id),created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS severity_assessments(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),author_id TEXT NOT NULL REFERENCES users(id),severity TEXT NOT NULL,reason TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS replacement_requests(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),author_id TEXT NOT NULL REFERENCES users(id),item TEXT NOT NULL,reason TEXT NOT NULL,quantity INTEGER NOT NULL CHECK(quantity>0),estimated_cost REAL,urgency TEXT NOT NULL,remarks TEXT NOT NULL,attachment_id TEXT REFERENCES complaint_images(id),created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),complaint_id TEXT NOT NULL REFERENCES complaints(id),message TEXT NOT NULL,read_at TEXT,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS status_history(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),actor_id TEXT REFERENCES users(id),status TEXT NOT NULL,note TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_logs(id TEXT PRIMARY KEY,complaint_id TEXT REFERENCES complaints(id),actor_id TEXT REFERENCES users(id),action TEXT NOT NULL,details TEXT NOT NULL,created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS complaint_student ON complaints(student_id);
CREATE INDEX IF NOT EXISTS complaint_department ON complaints(department_id);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id);
CREATE INDEX IF NOT EXISTS assignments_technician ON assignments(technician_id);
`);
export const id=()=>randomUUID();
export const now=()=>new Date().toISOString();
export function all(sql:string,...args:any[]):any[]{return db.prepare(sql).all(...args);}
export function one(sql:string,...args:any[]):any{return db.prepare(sql).get(...args);}
export function run(sql:string,...args:any[]){return db.prepare(sql).run(...args);}
export function transaction<T>(fn:()=>T):T{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
export function audit(cid:string|null,actor:string|null,action:string,details:unknown={}){run('INSERT INTO audit_logs VALUES(?,?,?,?,?,?)',id(),cid,actor,action,JSON.stringify(details),now());}
export type EventOptions={previous?:string|null;next?:string|null;remarks?:string;visibility?:'public'|'staff';attachments?:string[];metadata?:Record<string,unknown>;role?:string;at?:string};
/** Appends one permanent progress event. Rows are protected from UPDATE/DELETE by triggers. */
export function recordEvent(cid:string,actor:string|null,action:string,o:EventOptions={}){
 const role=o.role||(actor?one('SELECT role FROM users WHERE id=?',actor)?.role:null)||'SYSTEM';
 run('INSERT INTO progress_events(id,complaint_id,previous_status,new_status,action,actor_id,actor_role,remarks,visibility,attachment_ids,metadata,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',id(),cid,o.previous??null,o.next??null,action,actor,role,o.remarks||'',o.visibility||'public',JSON.stringify(o.attachments||[]),JSON.stringify(o.metadata||{}),o.at||now());
}
export function transition(cid:string,actor:string|null,status:string,note='',extra:Omit<EventOptions,'previous'|'next'|'remarks'>={}){
 const first=!one('SELECT 1 AS x FROM progress_events WHERE complaint_id=? LIMIT 1',cid);const previous=first?null:one('SELECT status FROM complaints WHERE id=?',cid)?.status??null;
 run('UPDATE complaints SET status=?,updated_at=? WHERE id=?',status,now(),cid);run('INSERT INTO status_history VALUES(?,?,?,?,?,?)',id(),cid,actor,status,note,now());audit(cid,actor,'status_changed',{status,note});
 recordEvent(cid,actor,first?'complaint_submitted':'status_changed',{...extra,previous,next:status,remarks:note});
}

// Additive migration preserves existing accounts and complaint relationships.
const userColumns=all('PRAGMA table_info(users)').map(c=>c.name);
if(!userColumns.includes('phone'))db.exec("ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''");
if(!userColumns.includes('active'))db.exec('ALTER TABLE users ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
// The "main HoD" may upload accounts for every department; other HoDs only for their own. Existing deployments: the seeded HoD.
if(!userColumns.includes('is_admin')){db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');db.exec("UPDATE users SET is_admin=1 WHERE role='HOD' AND lower(email)='hod@campus.test'");}
// Username logins (from the accounts sheet). Stored lowercase and unique; older accounts may still sign in by email.
if(!userColumns.includes('username'))db.exec('ALTER TABLE users ADD COLUMN username TEXT');
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username) WHERE username IS NOT NULL;
CREATE TABLE IF NOT EXISTS session_portals(token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,portal TEXT NOT NULL);`);
const complaintColumns=all('PRAGMA table_info(complaints)').map(c=>c.name);
if(!complaintColumns.includes('work_description'))db.exec("ALTER TABLE complaints ADD COLUMN work_description TEXT NOT NULL DEFAULT ''");
// Optional Digital Twin location chosen on the complaint form. Private to the complaint (unlike the shared twin markers).
if(!complaintColumns.includes('twin_id'))db.exec('ALTER TABLE complaints ADD COLUMN twin_id TEXT REFERENCES digital_twins(id)');
for(const axis of ['marker_x','marker_y','marker_z'])if(!complaintColumns.includes(axis))db.exec(`ALTER TABLE complaints ADD COLUMN ${axis} REAL`);
if(!complaintColumns.includes('marker_note'))db.exec("ALTER TABLE complaints ADD COLUMN marker_note TEXT NOT NULL DEFAULT ''"); // what is wrong at the marked spot
// Progress tracking: confirmed appointment and maintenance-committed completion date (both optional).
if(!complaintColumns.includes('scheduled_for'))db.exec('ALTER TABLE complaints ADD COLUMN scheduled_for TEXT');
if(!complaintColumns.includes('estimated_completion'))db.exec('ALTER TABLE complaints ADD COLUMN estimated_completion TEXT');
const updateColumns=all('PRAGMA table_info(maintenance_updates)').map(c=>c.name);
if(!updateColumns.includes('phase'))db.exec("ALTER TABLE maintenance_updates ADD COLUMN phase TEXT NOT NULL DEFAULT ''");
if(!updateColumns.includes('visibility'))db.exec("ALTER TABLE maintenance_updates ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'");
db.exec(`CREATE TABLE IF NOT EXISTS progress_events(
 id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),
 previous_status TEXT,new_status TEXT,action TEXT NOT NULL,
 actor_id TEXT REFERENCES users(id),actor_role TEXT NOT NULL,
 remarks TEXT NOT NULL DEFAULT '',visibility TEXT NOT NULL DEFAULT 'public' CHECK(visibility IN ('public','staff')),
 attachment_ids TEXT NOT NULL DEFAULT '[]',metadata TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS progress_events_complaint ON progress_events(complaint_id,created_at);
CREATE INDEX IF NOT EXISTS progress_events_status ON progress_events(new_status);
CREATE INDEX IF NOT EXISTS progress_events_action ON progress_events(action);
CREATE TRIGGER IF NOT EXISTS progress_events_no_update BEFORE UPDATE ON progress_events BEGIN SELECT RAISE(ABORT,'Progress history is permanent and cannot be modified.'); END;
CREATE TRIGGER IF NOT EXISTS progress_events_no_delete BEFORE DELETE ON progress_events BEGIN SELECT RAISE(ABORT,'Progress history is permanent and cannot be deleted.'); END;
CREATE TABLE IF NOT EXISTS sla_rules(department_id TEXT NOT NULL REFERENCES departments(id),key TEXT NOT NULL,hours REAL NOT NULL CHECK(hours>0),updated_by TEXT REFERENCES users(id),updated_at TEXT NOT NULL,PRIMARY KEY(department_id,key));
CREATE TABLE IF NOT EXISTS complaint_feedback(id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),student_id TEXT NOT NULL REFERENCES users(id),fixed INTEGER NOT NULL CHECK(fixed IN (0,1)),rating INTEGER CHECK(rating BETWEEN 1 AND 5),comments TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS complaint_feedback_complaint ON complaint_feedback(complaint_id);
CREATE INDEX IF NOT EXISTS maintenance_updates_complaint ON maintenance_updates(complaint_id);
CREATE INDEX IF NOT EXISTS status_history_complaint ON status_history(complaint_id);`);

// One-time backfill: rebuild the progress log for complaints created before tracking existed,
// from the records they already have. Original timestamps are kept and the rows are marked.
if(!one('SELECT 1 AS x FROM progress_events LIMIT 1')&&one('SELECT 1 AS x FROM complaints LIMIT 1'))transaction(()=>{
 const roleOf=(uid:string|null)=>uid?one('SELECT role FROM users WHERE id=?',uid)?.role||'SYSTEM':'SYSTEM';
 for(const c of all('SELECT id FROM complaints')){
  const rows:{at:string;actor:string|null;action:string;o:EventOptions}[]=[];let previous:string|null=null;
  for(const h of all('SELECT * FROM status_history WHERE complaint_id=? ORDER BY rowid',c.id)){rows.push({at:h.created_at,actor:h.actor_id,action:previous===null?'complaint_submitted':'status_changed',o:{previous,next:h.status,remarks:h.note}});previous=h.status;}
  for(const a of all("SELECT * FROM ai_analyses WHERE complaint_id=? AND status IN ('complete','unavailable')",c.id))rows.push({at:a.created_at,actor:null,action:a.status==='complete'?'ai_analysis_completed':'ai_analysis_unavailable',o:{role:'AI',remarks:a.status==='complete'?JSON.parse(a.result||'{}').summary||'':a.error||'',metadata:a.status==='complete'?{category:JSON.parse(a.result||'{}').category,severity:JSON.parse(a.result||'{}').severity}:{}}});
  for(const s of all('SELECT * FROM severity_assessments WHERE complaint_id=?',c.id))rows.push({at:s.created_at,actor:s.author_id,action:'severity_confirmed',o:{remarks:s.reason,metadata:{severity:s.severity}}});
  for(const a of all('SELECT a.*,u.name FROM assignments a JOIN users u ON u.id=a.technician_id WHERE complaint_id=?',c.id)){rows.push({at:a.created_at,actor:a.assigned_by,action:'technician_assigned',o:{metadata:{technicianId:a.technician_id,technicianName:a.name}}});if(a.instructions)rows.push({at:a.created_at,actor:a.assigned_by,action:'assignment_instructions',o:{visibility:'staff',remarks:a.instructions,metadata:{technicianId:a.technician_id}}});if(a.accepted_at)rows.push({at:a.accepted_at,actor:a.assigned_by,action:'assignment_accepted',o:{metadata:{technicianId:a.technician_id,technicianName:a.name}}});}
  for(const u of all('SELECT * FROM maintenance_updates WHERE complaint_id=?',c.id))rows.push({at:u.created_at,actor:u.author_id,action:'maintenance_update',o:{remarks:u.body,attachments:u.attachment_id?[u.attachment_id]:[],metadata:{kind:u.kind}}});
  rows.sort((a,b)=>a.at.localeCompare(b.at));
  for(const r of rows)recordEvent(c.id,r.actor,r.action,{role:r.o.role||roleOf(r.actor),...r.o,metadata:{...r.o.metadata,backfilled:true},at:r.at});
 }
});

db.exec(`CREATE TABLE IF NOT EXISTS digital_twins(
 id TEXT PRIMARY KEY,department_id TEXT NOT NULL REFERENCES departments(id),
 building TEXT NOT NULL COLLATE NOCASE,floor TEXT NOT NULL COLLATE NOCASE,room TEXT NOT NULL COLLATE NOCASE,
 description TEXT NOT NULL,filename TEXT NOT NULL,original_name TEXT NOT NULL,size INTEGER NOT NULL,
 uploader_id TEXT NOT NULL REFERENCES users(id),updated_at TEXT NOT NULL,
 UNIQUE(department_id,building,floor,room)
);`);
db.exec(`CREATE TABLE IF NOT EXISTS digital_twin_markers(
 id TEXT PRIMARY KEY,twin_id TEXT NOT NULL REFERENCES digital_twins(id) ON DELETE CASCADE,
 author_id TEXT NOT NULL REFERENCES users(id),x REAL NOT NULL,y REAL NOT NULL,z REAL NOT NULL,
 error TEXT NOT NULL,created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS digital_twin_markers_twin ON digital_twin_markers(twin_id,created_at);`);

// Cube removal by the Maintenance Head: cubes are hidden (soft-deleted), never erased, and each removal asks
// the student who placed the cube whether the issue is fixed. "Not fixed" puts the cube back.
const markerColumns=all('PRAGMA table_info(digital_twin_markers)').map(c=>c.name);
if(!markerColumns.includes('removed_at'))db.exec('ALTER TABLE digital_twin_markers ADD COLUMN removed_at TEXT');
if(!markerColumns.includes('removed_by'))db.exec('ALTER TABLE digital_twin_markers ADD COLUMN removed_by TEXT REFERENCES users(id)');
if(!all('PRAGMA table_info(complaints)').some(c=>c.name==='marker_removed_at'))db.exec('ALTER TABLE complaints ADD COLUMN marker_removed_at TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS cube_removals(
 id TEXT PRIMARY KEY,department_id TEXT NOT NULL REFERENCES departments(id),twin_id TEXT NOT NULL REFERENCES digital_twins(id),
 marker_id TEXT REFERENCES digital_twin_markers(id),complaint_id TEXT REFERENCES complaints(id),
 x REAL NOT NULL,y REAL NOT NULL,z REAL NOT NULL,marker_text TEXT NOT NULL,
 student_id TEXT REFERENCES users(id),removed_by TEXT NOT NULL REFERENCES users(id),reason TEXT NOT NULL DEFAULT '',removed_at TEXT NOT NULL,
 response TEXT CHECK(response IN ('fixed','not_fixed')),response_comment TEXT NOT NULL DEFAULT '',responded_at TEXT,reopened INTEGER NOT NULL DEFAULT 0,
 CHECK((marker_id IS NULL)<>(complaint_id IS NULL))
);
CREATE INDEX IF NOT EXISTS cube_removals_student ON cube_removals(student_id,response);
CREATE INDEX IF NOT EXISTS cube_removals_department ON cube_removals(department_id,removed_at);`);

// A complaint can mark several spots (Energon cubes) in its room. Each spot is removed and answered on its own.
// The complaint's marker_* columns keep mirroring the first spot for older views. Existing single spots are copied in once.
db.exec(`CREATE TABLE IF NOT EXISTS complaint_spots(
 id TEXT PRIMARY KEY,complaint_id TEXT NOT NULL REFERENCES complaints(id),position INTEGER NOT NULL,
 x REAL NOT NULL,y REAL NOT NULL,z REAL NOT NULL,note TEXT NOT NULL DEFAULT '',removed_at TEXT,UNIQUE(complaint_id,position)
);
CREATE INDEX IF NOT EXISTS complaint_spots_complaint ON complaint_spots(complaint_id,position);`);
if(!all('PRAGMA table_info(cube_removals)').some(c=>c.name==='spot_id'))db.exec('ALTER TABLE cube_removals ADD COLUMN spot_id TEXT REFERENCES complaint_spots(id)');
for(const c of all('SELECT id,marker_x,marker_y,marker_z,marker_note,marker_removed_at FROM complaints WHERE marker_x IS NOT NULL AND marker_y IS NOT NULL AND marker_z IS NOT NULL AND NOT EXISTS (SELECT 1 FROM complaint_spots s WHERE s.complaint_id=complaints.id)')){
 const sid=randomUUID();run('INSERT INTO complaint_spots(id,complaint_id,position,x,y,z,note,removed_at) VALUES(?,?,?,?,?,?,?,?)',sid,c.id,1,c.marker_x,c.marker_y,c.marker_z,c.marker_note||'',c.marker_removed_at);
 run('UPDATE cube_removals SET spot_id=? WHERE complaint_id=? AND spot_id IS NULL',sid,c.id);
}

// Digital Twin rooms are named after their model file and shared by everyone (no building / floor / department).
// Rooms made earlier are renamed once: Classroom_Twin.glb -> "Classroom_Twin". Complaints keep their own location text.
// Only rooms that still have a building or floor (the old way) are touched, so a room renamed later (LH01) keeps its name.
for(const t of all("SELECT id,original_name,room,building,floor FROM digital_twins WHERE building<>'' OR floor<>''")){
 const base=path.parse(path.basename(String(t.original_name||''))).name.replace(/\s+/g,' ').trim().slice(0,200);
 if(!base)continue;
 let name=base;for(let n=2;one('SELECT 1 AS x FROM digital_twins WHERE room=? AND id<>?',name,t.id);n++)name=`${base} (${n})`;
 run("UPDATE digital_twins SET room=?,building='',floor='' WHERE id=?",name,t.id);
}

// Legacy identities remain for assignments/history, but no longer have portal sessions.
run("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role NOT IN ('STUDENT','HOD','MAINTENANCE_HEAD'))");

// Severity has two levels: Minor and Major. Anything that was Medium is now Major. This runs on every start and changes nothing once done.
// (progress_events are append-only and keep what was written then; they are shown as Major wherever they are displayed.)
export function mergeMediumIntoMajor(){
 db.exec(`
  UPDATE complaints SET final_severity='Major' WHERE final_severity='Medium';
  UPDATE severity_assessments SET severity='Major' WHERE severity='Medium';
  UPDATE replacement_requests SET urgency='Major' WHERE urgency='Medium';
  UPDATE ai_analyses SET result=json_set(result,'$.severity','Major') WHERE result IS NOT NULL AND json_valid(result) AND json_extract(result,'$.severity')='Medium';
  DELETE FROM sla_rules WHERE key='work_medium';
 `);
}
mergeMediumIntoMajor();
