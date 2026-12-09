import {Router} from 'express';
import {z} from 'zod';
import {all,one,run,id,now,transaction,audit,recordEvent,transition} from './db.js';
import {requireRole} from './auth.js';
import {emit,notify,notifyUsers} from './notifications.js';

/**
 * Energon cube removal. The Maintenance Head removes a cube straight away (it is hidden, never erased).
 * The student who placed it is then asked "Is the issue fixed?":
 *  - Yes: recorded, nothing else changes.
 *  - No: the cube comes back. A resolved/closed complaint can be reopened, which sends it to HoD review again
 *    (the normal approval path). For a shared Digital Twin cube, the portal offers a new complaint pre-filled
 *    with the same room and spot.
 * Cubes placed by staff are simply removed: there is no student to ask.
 */
export const cubeRemovalsRouter=Router();
const fail=(message:string,status=400)=>Object.assign(new Error(message),{status});
/** People of a department with the given roles. Maintenance Heads belong to no department, so they are always included campus-wide. */
const usersIn=(departmentId:string,roles:string[])=>{
 const local=roles.filter(r=>r!=='MAINTENANCE_HEAD');
 const rows=local.length?all(`SELECT id FROM users WHERE active=1 AND department_id=? AND role IN (${local.map(()=>'?').join(',')})`,departmentId,...local):[];
 const maintenance=roles.includes('MAINTENANCE_HEAD')?all("SELECT id FROM users WHERE active=1 AND role='MAINTENANCE_HEAD'"):[];
 return [...rows,...maintenance].map(u=>u.id as string);
};

type Removal={twinId:string;departmentId:string;markerId?:string|null;complaintId?:string|null;spotId?:string|null;x:number;y:number;z:number;text:string;studentId:string|null;removedBy:string;reason:string};
/** Call inside the same transaction that hides the cube. */
export function recordRemoval(r:Removal){
 const rid=id();
 run('INSERT INTO cube_removals(id,department_id,twin_id,marker_id,complaint_id,spot_id,x,y,z,marker_text,student_id,removed_by,reason,removed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',rid,r.departmentId,r.twinId,r.markerId??null,r.complaintId??null,r.spotId??null,r.x,r.y,r.z,r.text.slice(0,2000),r.studentId,r.removedBy,r.reason,now());
 audit(r.complaintId??null,r.removedBy,'energon_cube_removed',{removalId:rid,twinId:r.twinId,markerId:r.markerId??null,reason:r.reason,studentAsked:!!r.studentId});
 return rid;
}
/** Call after the transaction commits: tells the student and refreshes every open portal in the department. */
export function announceRemoval(rid:string){
 const r=one('SELECT c.*,t.room FROM cube_removals c JOIN digital_twins t ON t.id=c.twin_id WHERE c.id=?',rid);if(!r)return;
 const message=`Maintenance removed your Energon cube in ${r.room}${r.reason?`: “${r.reason}”`:''}. Is the issue fixed? Open notifications to answer.`;
 if(r.student_id&&r.complaint_id)notifyUsers(r.complaint_id,[r.student_id],message);
 else if(r.student_id)emit(r.student_id,'',message);
 for(const uid of usersIn(r.department_id,['STUDENT','HOD','MAINTENANCE_HEAD']))if(uid!==r.student_id)emit(uid,'');
}

cubeRemovalsRouter.get('/',(req,res)=>{
 const student=req.user.role==='STUDENT';const everyDepartment=req.user.role==='MAINTENANCE_HEAD'; // Maintenance Heads see removals from every department
 const rows=all(`SELECT r.*,t.room,t.building,t.floor,u.name AS removed_by_name,s.name AS student_name,c.number AS complaint_number,c.title AS complaint_title,c.status AS complaint_status
  FROM cube_removals r JOIN digital_twins t ON t.id=r.twin_id JOIN users u ON u.id=r.removed_by LEFT JOIN users s ON s.id=r.student_id LEFT JOIN complaints c ON c.id=r.complaint_id
  WHERE ${student?'r.student_id=?':everyDepartment?'?=?':'r.department_id=?'} ORDER BY r.removed_at DESC LIMIT 100`,...(everyDepartment&&!student?[1,1]:[student?req.user.id:req.user.department_id]));
 res.json(rows.map(r=>({id:r.id,kind:r.complaint_id?'complaint':'shared',twinId:r.twin_id,room:r.room,building:r.building,floor:r.floor,point:{x:r.x,y:r.y,z:r.z},text:r.marker_text,
  reason:r.reason,removedAt:r.removed_at,removedBy:r.removed_by_name,response:r.response,responseComment:r.response_comment,respondedAt:r.responded_at,reopened:!!r.reopened,
  complaintId:r.complaint_id,complaintNumber:r.complaint_number,complaintTitle:r.complaint_title,complaintStatus:r.complaint_status,
  canReopen:!!r.complaint_id&&['Resolved','Closed'].includes(r.complaint_status),studentName:student?undefined:r.student_name,asked:!!r.student_id})));
});

cubeRemovalsRouter.post('/:id/respond',(req,res)=>{
 requireRole(req,'STUDENT');
 const r=one('SELECT r.*,t.room FROM cube_removals r JOIN digital_twins t ON t.id=r.twin_id WHERE r.id=? AND r.student_id=?',req.params.id,req.user.id);
 if(!r)throw fail('This request was not found.',404);
 if(r.response)throw fail('You have already answered this.',409);
 const input=z.object({fixed:z.boolean(),comment:z.string().trim().max(3000).default(''),reopen:z.boolean().default(false)}).parse(req.body);
 const c=r.complaint_id?one('SELECT id,status,student_id FROM complaints WHERE id=?',r.complaint_id):null;
 if(input.reopen){
  if(input.fixed||!c)throw fail('Only an unfixed issue on one of your complaints can be reopened.');
  if(!['Resolved','Closed'].includes(c.status))throw fail('This complaint is still open, so it does not need reopening. Maintenance has the spot again.',409);
  if(!input.comment)throw fail('Describe what is still wrong so the HoD can review the reopen request.');
 }
 let closed=false;
 transaction(()=>{
  run('UPDATE cube_removals SET response=?,response_comment=?,responded_at=?,reopened=? WHERE id=?',input.fixed?'fixed':'not_fixed',input.comment,now(),input.reopen?1:0,r.id);
  if(!input.fixed){ // the problem is still there, so the cube comes back
   if(r.marker_id)run('UPDATE digital_twin_markers SET removed_at=NULL,removed_by=NULL WHERE id=?',r.marker_id);
   if(r.spot_id)run('UPDATE complaint_spots SET removed_at=NULL WHERE id=?',r.spot_id);
   if(c)run('UPDATE complaints SET marker_removed_at=NULL WHERE id=?',c.id);
  }
  // With several cubes on one complaint, "Yes" closes it only when this was the last one: none still showing and none still awaiting an answer.
  const outstanding=c?one('SELECT (SELECT count(*) FROM complaint_spots WHERE complaint_id=? AND removed_at IS NULL)+(SELECT count(*) FROM cube_removals WHERE complaint_id=? AND response IS NULL AND id<>?) AS n',c.id,c.id,r.id).n:0;
  if(c){
   recordEvent(c.id,req.user.id,'spot_removal_answered',{remarks:input.comment,metadata:{fixed:input.fixed,removalId:r.id}});
   // "Yes, it's fixed" closes the complaint. The feedback row (recorded after closing) stops the tracking page asking again.
   if(input.fixed&&!outstanding&&!['Closed','Rejected'].includes(c.status)){transition(c.id,req.user.id,'Closed','Complainant confirmed the issue is fixed',{metadata:{closedBy:'complainant',removalId:r.id}});run('INSERT INTO complaint_feedback VALUES(?,?,?,?,?,?,?)',id(),c.id,req.user.id,1,null,input.comment,now());closed=true;}
   // Reopening follows the existing rule: back to HoD review, never straight to maintenance.
   if(input.reopen){recordEvent(c.id,req.user.id,'reopened',{previous:c.status,remarks:input.comment});transition(c.id,req.user.id,'Pending HoD Review',`Reopened by complainant: ${input.comment}`);}
  }
  audit(c?.id??null,req.user.id,'energon_cube_removal_answered',{removalId:r.id,fixed:input.fixed,reopen:input.reopen});
 });
 const message=input.fixed?`Complainant confirmed the issue at the removed cube in ${r.room} is fixed.`:`Complainant says the issue at the removed cube in ${r.room} is NOT fixed${input.comment?`: “${input.comment}”`:''}. The cube is back.`;
 if(c){if(input.reopen)notify(c.id,'Complainant reports the issue persists. Complaint reopened for HoD review.');else if(closed)notify(c.id,'Complaint closed: the complainant confirmed the issue is fixed.');else notifyUsers(c.id,usersIn(r.department_id,['HOD','MAINTENANCE_HEAD']),message);}
 else for(const uid of usersIn(r.department_id,['HOD','MAINTENANCE_HEAD']))emit(uid,'',message);
 for(const uid of usersIn(r.department_id,['STUDENT']))emit(uid,''); // the cube may have reappeared in open room views
 res.json({ok:true,restored:!input.fixed,reopened:input.reopen,closed});
});
