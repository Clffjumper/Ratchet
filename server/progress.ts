import {all,one,run,id,now,recordEvent,transaction} from './db.js';
import type {User} from './auth.js';
import {twoLevel} from './validation.js';

/**
 * Progress intelligence: derives the 11-stage tracking view, SLA delay status and
 * estimates from the permanent progress_events log. Nothing here invents progress —
 * every stage is complete only when an authorized action recorded it.
 */

export const STAGES=[
 {key:'submitted',title:'Complaint Submitted',owner:'Complainant'},
 {key:'ai',title:'AI Analysis Completed',owner:'AI Analyzer'},
 {key:'hod_review',title:'Under HoD Review',owner:'Head of Department'},
 {key:'hod_approved',title:'Approved by HoD',owner:'Head of Department'},
 {key:'forwarded',title:'Forwarded to Maintenance Department',owner:'Maintenance Department'},
 {key:'assigned',title:'Technician Assigned',owner:'Maintenance Head'},
 {key:'scheduled',title:'Work Scheduled',owner:'Maintenance Head'},
 {key:'in_progress',title:'Work In Progress',owner:'Technician'},
 {key:'completed',title:'Work Completed',owner:'Technician'},
 {key:'verification',title:'Final Verification',owner:'Maintenance Head'},
 {key:'resolved',title:'Complaint Resolved / Closed',owner:'Maintenance Head'},
] as const;
type StageKey=typeof STAGES[number]['key'];

/** Default SLA durations in hours. HoDs can override these per department. */
export const SLA_DEFAULTS:Record<string,{hours:number;label:string;responsible:string;role:string;description:string}>={
 hod_review:{hours:48,label:'HoD review',responsible:'Head of Department',role:'HOD',description:'Time for the HoD to approve, reject or ask a question after a complaint enters review.'},
 clarification:{hours:72,label:'Complainant reply',responsible:'Complainant',role:'STUDENT',description:'Time for the complainant to answer a clarification request.'},
 assignment:{hours:24,label:'Technician assignment',responsible:'Maintenance Head',role:'MAINTENANCE_HEAD',description:'Time to confirm severity and assign a technician after HoD approval.'},
 work_start:{hours:24,label:'Work start',responsible:'Maintenance Head / Technician',role:'MAINTENANCE_HEAD',description:'Time from technician assignment to work starting.'},
 work_update:{hours:48,label:'Technician update interval',responsible:'Maintenance Head / Technician',role:'MAINTENANCE_HEAD',description:'Longest acceptable gap between progress updates while work is in progress.'},
 work_major:{hours:24,label:'Work duration — Major',responsible:'Technician',role:'MAINTENANCE_HEAD',description:'Expected working time for Major severity issues (used for estimates).'},
 work_minor:{hours:120,label:'Work duration — Minor',responsible:'Technician',role:'MAINTENANCE_HEAD',description:'Expected working time for Minor severity issues (used for estimates).'},
 replacement:{hours:168,label:'Replacement wait',responsible:'Maintenance Head',role:'MAINTENANCE_HEAD',description:'Time allowed for a replacement part to be authorized and arrive.'},
 verification:{hours:24,label:'Final verification',responsible:'Maintenance Head',role:'MAINTENANCE_HEAD',description:'Time to inspect and verify after the technician reports completion.'},
};
export function slaRules(departmentId:string){
 const out:Record<string,number>={};for(const [k,v] of Object.entries(SLA_DEFAULTS))out[k]=v.hours;
 for(const r of all('SELECT key,hours FROM sla_rules WHERE department_id=?',departmentId))if(r.key in out)out[r.key]=r.hours;
 return out;
}
export function setSlaRules(departmentId:string,actor:string,rules:Partial<Record<string,number>>){
 transaction(()=>{for(const [k,h] of Object.entries(rules)){if(!(k in SLA_DEFAULTS)||h===undefined)continue;run('INSERT INTO sla_rules VALUES(?,?,?,?,?) ON CONFLICT(department_id,key) DO UPDATE SET hours=excluded.hours,updated_by=excluded.updated_by,updated_at=excluded.updated_at',departmentId,k,h,actor,now());}
  run('INSERT INTO audit_logs VALUES(?,?,?,?,?,?)',id(),null,actor,'sla_rules_updated',JSON.stringify(rules),now());});
}

export const roleLabels:Record<string,string>={STUDENT:'Complainant',HOD:'Head of Department',MAINTENANCE_HEAD:'Maintenance Head',TECHNICIAN:'Technician',ADMIN:'Administrator',AI:'AI Analyzer',SYSTEM:'System'};
const H=3600000;
const TERMINAL=['Resolved','Closed','Rejected'];
const WORK_STATUSES=['Work in Progress','Repair Required','Replacement Required','Awaiting Replacement'];
const DONE_WORK=['Pending Verification','Resolved','Closed'];

type Ev={id:string;complaint_id:string;previous_status:string|null;new_status:string|null;action:string;actor_id:string|null;actor_role:string;actor_name:string|null;remarks:string;visibility:string;attachments:string[];metadata:any;created_at:string;t:number};

function loadEvents(cid:string,staff:boolean):Ev[]{
 return all(`SELECT e.*,u.name AS actor_name FROM progress_events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.complaint_id=? ${staff?'':"AND e.visibility='public'"} ORDER BY e.created_at,e.rowid`,cid)
  .map(e=>({...e,attachments:JSON.parse(e.attachment_ids||'[]'),metadata:JSON.parse(e.metadata||'{}'),t:Date.parse(e.created_at)}));
}

/** Readable sentence for an event, shared by both portals so they read identically. */
export function describe(e:Ev){
 const m=e.metadata||{};const tech=m.technicianName?`Technician ${m.technicianName}`:'Technician';
 switch(e.action){
  case 'complaint_submitted':return 'Complaint submitted';
  case 'ai_analysis_completed':return `AI Analyzer classified the issue${m.category?` as ${m.category}`:''}${m.severity?` (${twoLevel(m.severity)} severity suggested)`:''}`;
  case 'ai_analysis_unavailable':return 'AI analysis unavailable — continued with human review';
  case 'severity_confirmed':return `Maintenance confirmed ${twoLevel(m.severity)||''} severity${m.category?` · ${m.category}`:''}`.replace('  ',' ');
  case 'technician_assigned':return `${tech} assigned`;
  case 'assignment_instructions':return 'Work instructions issued to technician';
  case 'assignment_accepted':return `${tech} accepted the assignment`;
  case 'work_scheduled':return m.scheduledFor?`Work scheduled for ${new Date(m.scheduledFor).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'})}`:'Estimated completion updated';
  case 'maintenance_update':return m.phase?`${({before:'Before-work',during:'During-work',after:'After-work'} as any)[m.phase]||''} evidence uploaded`:m.kind==='problem'?'Additional problem reported':m.kind==='materials'?'Material request recorded':'Progress update published';
  case 'work_description_updated':return 'Work description updated';
  case 'feedback_submitted':return m.fixed?`Complainant confirmed the fix${m.rating?` · rated ${m.rating}/5`:''}`:'Complainant reported the issue persists';
  case 'reopened':return 'Complaint reopened for HoD review';
  case 'spot_removed':return 'Maintenance removed the marked Energon cube';
  case 'spot_removal_answered':return m.fixed?'Complainant confirmed the issue is fixed':'Complainant says the issue is not fixed. Cube restored';
  case 'delay_flagged':return `Delay flagged: ${m.label||'SLA exceeded'}`;
  case 'status_changed':{
   const s=e.new_status;if(s==='Closed'&&m.closedBy==='complainant')return 'Complainant confirmed the fix. Complaint closed';if(s==='Closed'&&m.closedBy==='maintenance'&&m.early)return 'Maintenance Head closed the complaint early';if(m.technicianName&&s==='Work in Progress')return `${tech} ${e.previous_status==='Work in Progress'?'resumed':e.previous_status==='Pending Verification'?'returned to':'started'} work`;if(m.technicianName&&s==='Pending Verification')return `${tech} reported work completed`;
   return ({'Pending HoD Review':e.previous_status==='Additional Information Requested'?'Complainant replied with more information':'Sent for HoD review','Additional Information Requested':'HoD requested more information','HoD Approved':'HoD approved the complaint','Rejected':'HoD rejected the complaint','Awaiting Maintenance Assignment':'Forwarded to the Maintenance Department','Technician Assigned':'Technician assigned','Repair Required':'Repair decision recorded','Replacement Required':'Replacement recommended','Awaiting Replacement':'Waiting for replacement part','Work in Progress':e.previous_status==='Pending Verification'?'Returned for further work':'Work started','Pending Verification':'Work completed — awaiting verification','Resolved':'Verified and resolved','Closed':'Complaint closed'} as Record<string,string>)[s||'']||`Status changed to ${s}`;
  }
 }
 return e.action.replaceAll('_',' ');
}

type StageState='complete'|'current'|'pending'|'delayed'|'rejected'|'cancelled'|'skipped';
type Stage={index:number;key:StageKey;title:string;state:StageState;startedAt:string|null;completedAt:string|null;durationMs:number|null;responsible:string;description:string;note:string;remarks:{text:string;by:string;at:string}[];attachments:any[];events:string[]};

export function trackingFor(cid:string,user:User,opts:{full?:boolean}={}){
 const staff=user.role!=='STUDENT';
 const c=one('SELECT c.*,u.name AS student_name,u.role AS raised_by_role,d.name AS department_name FROM complaints c JOIN users u ON u.id=c.student_id JOIN departments d ON d.id=c.department_id WHERE c.id=?',cid);
 const isOwner=user.role==='STUDENT'&&c.student_id===user.id; // a CR can read a HoD's complaint but it is not "theirs": no replies, no feedback
 const ev=loadEvents(cid,staff);const allEv=staff?ev:loadEvents(cid,true); // delay/stage maths use the full log; display uses the visible one
 const sla=slaRules(c.department_id);const nowMs=Date.now();
 const analyses=all('SELECT status,result,created_at FROM ai_analyses WHERE complaint_id=? ORDER BY rowid',cid);
 const assignments=all('SELECT a.technician_id,a.created_at,a.accepted_at,a.instructions,u.name,t.specialization FROM assignments a JOIN users u ON u.id=a.technician_id JOIN technicians t ON t.user_id=a.technician_id WHERE a.complaint_id=? ORDER BY a.created_at',cid);
 const aiSeverity=(()=>{const r=analyses.filter(a=>a.result).at(-1);return r?JSON.parse(r.result).severity:null;})();
 const priority=twoLevel(c.final_severity||aiSeverity||null);

 // A reopen starts a new review cycle: stages from HoD review onwards use only that cycle's events.
 const reopen=allEv.filter(e=>e.action==='reopened').at(-1);const cycle=reopen?allEv.filter(e=>e.t>=reopen.t):allEv;
 const first=(list:Ev[],p:(e:Ev)=>boolean)=>list.find(p);const last=(list:Ev[],p:(e:Ev)=>boolean)=>list.filter(p).at(-1);
 const entered=(s:string,list=cycle)=>first(list,e=>e.new_status===s);const lastEntered=(s:string,list=cycle)=>last(list,e=>e.new_status===s);
 const status=c.status as string;const rejected=status==='Rejected';

 const raw:Record<StageKey,{start?:Ev|string|null;end?:Ev|string|null;state?:StageState;note?:string}>={} as any;
 const submittedEv=first(allEv,e=>e.action==='complaint_submitted');
 raw.submitted={start:submittedEv||c.created_at,end:submittedEv||c.created_at,state:'complete'};
 const aiEv=first(allEv,e=>e.action==='ai_analysis_completed'||e.action==='ai_analysis_unavailable');const aiPending=analyses.at(-1)?.status==='pending';
 raw.ai=aiEv?{end:aiEv,state:aiEv.action==='ai_analysis_completed'?'complete':'skipped',note:aiEv.action==='ai_analysis_completed'?'':'AI was unavailable, so the complaint went straight to human review.'}:aiPending?{state:'current',note:'Analysis running.'}:{state:'skipped',note:'No AI analysis was recorded for this complaint.'};
 const reviewStart=reopen||entered('Pending HoD Review');const decision=first(cycle,e=>e.new_status==='HoD Approved'||e.new_status==='Rejected');
 raw.hod_review={start:reviewStart,end:decision||null,note:status==='Additional Information Requested'?'The HoD asked a question. Waiting for the complainant to reply.':reopen&&!decision?'Reopened by the complainant. The HoD will review it again.':''};
 const approved=entered('HoD Approved');
 raw.hod_approved=rejected?{end:entered('Rejected')||null,state:'rejected',note:'The HoD rejected this complaint.'}:{end:approved||null};
 raw.forwarded={end:entered('Awaiting Maintenance Assignment')||null};
 raw.assigned={end:first(cycle,e=>e.action==='technician_assigned'||e.new_status==='Technician Assigned')||null};
 const workStart=entered('Work in Progress');
 const sched=first(cycle,e=>e.action==='work_scheduled'&&e.metadata?.scheduledFor)||first(cycle,e=>e.action==='assignment_accepted');
 raw.scheduled=sched?{end:sched,note:sched.action==='assignment_accepted'?'The technician accepted the job.':''}:workStart?{end:workStart,state:'skipped',note:'Work started without a separate scheduled appointment.'}:{end:null};
 const reworks=cycle.filter(e=>e.previous_status==='Pending Verification'&&e.new_status==='Work in Progress').length;
 const workDone=DONE_WORK.includes(status);const pv=lastEntered('Pending Verification');const resolvedEv=lastEntered('Resolved');const closedEv=lastEntered('Closed');
 raw.in_progress={start:workStart||null,end:workDone?pv||null:null,note:['Replacement Required','Awaiting Replacement'].includes(status)?'Waiting for a replacement part before work can continue.':reworks&&!workDone?`Returned for further work after verification (${reworks}×).`:''};
 raw.completed={end:workDone?pv||null:null};
 raw.verification={start:workDone?pv||null:null,end:['Resolved','Closed'].includes(status)?resolvedEv||null:null};
 raw.resolved={end:['Resolved','Closed'].includes(status)?resolvedEv||null:null,note:closedEv&&status==='Closed'?`Formally closed on ${new Date(closedEv.t).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'})}.`:status==='Resolved'?'Resolved. Awaiting formal closure.':''};
 if(rejected)for(const k of ['forwarded','assigned','scheduled','in_progress','completed','verification','resolved'] as StageKey[])raw[k]={state:'cancelled'};
 // Closed early because the complainant confirmed the fix: steps that never happened are shown as skipped, not completed.
 if(status==='Closed'&&closedEv){const byStudent=closedEv.metadata?.closedBy==='complainant';const when=new Date(closedEv.t).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'});
  for(const k of ['forwarded','assigned','scheduled','in_progress','completed','verification'] as StageKey[])if(!raw[k].end&&!raw[k].state)raw[k]={...raw[k],end:closedEv,state:'skipped',note:byStudent?'Not needed: the complainant confirmed the issue was fixed and the complaint was closed.':'Not done: the Maintenance Head closed the complaint early.'};
  if(!raw.resolved.end)raw.resolved={end:closedEv,note:byStudent?`Closed on ${when} after the complainant confirmed the fix.`:`Closed early by the Maintenance Head on ${when}.`};}

 const at=(x:Ev|string|null|undefined)=>!x?null:typeof x==='string'?x:x.created_at;
 const delay=evaluateDelay(c,allEv,cycle,sla,nowMs,priority);

 // Who is responsible right now, per stage.
 const hodName=decision?.actor_name||null;const techNames=assignments.map(a=>a.name).join(', ');
 const mhName=last(cycle,e=>e.actor_role==='MAINTENANCE_HEAD')?.actor_name||null;
 const responsibleFor:Record<StageKey,string>={submitted:isOwner?'You':c.student_name,ai:'AI Analyzer',hod_review:status==='Additional Information Requested'?(isOwner?'You (reply needed)':`Complainant (${c.student_name})`):hodName?`HoD · ${hodName}`:'Head of Department',hod_approved:hodName?`HoD · ${hodName}`:'Head of Department',forwarded:'Maintenance Department',assigned:mhName?`Maintenance Head · ${mhName}`:'Maintenance Head',scheduled:techNames||'Maintenance Head',in_progress:techNames||'Technician',completed:techNames||'Technician',verification:mhName?`Maintenance Head · ${mhName}`:'Maintenance Head',resolved:'Maintenance Head'};
 const descriptions:Record<StageKey,string>={submitted:`Reported at ${c.building} · ${c.floor} · ${c.room}.`,ai:'Vision AI reads the description and photos to suggest a category and severity. People make the final decision.',hod_review:'The Head of Department checks the complaint and approves it, rejects it or asks a question.',hod_approved:'The department approved the complaint for maintenance.',forwarded:'The complaint is in the Maintenance Department queue for severity assessment.',assigned:'A technician with the right skills is assigned to the job.',scheduled:'The technician accepts the job and the visit is planned.',in_progress:'Repair or replacement work is under way on site.',completed:'The technician reports the work is finished.',verification:'The Maintenance Head inspects the result before resolving.',resolved:'The issue is verified as fixed and the complaint is closed.'};

 // Attribute events to stages for the expanded view.
 const stageOfStatus:Record<string,StageKey>={'Submitted':'submitted','Pending HoD Review':'hod_review','Additional Information Requested':'hod_review','HoD Approved':'hod_approved','Rejected':'hod_approved','Awaiting Maintenance Assignment':'forwarded','Technician Assigned':'assigned','Repair Required':'in_progress','Replacement Required':'in_progress','Awaiting Replacement':'in_progress','Work in Progress':'in_progress','Pending Verification':'completed','Resolved':'verification','Closed':'resolved'};
 const stageOfAction:Record<string,StageKey>={complaint_submitted:'submitted',ai_analysis_completed:'ai',ai_analysis_unavailable:'ai',reopened:'hod_review',severity_confirmed:'forwarded',technician_assigned:'assigned',assignment_instructions:'assigned',assignment_accepted:'scheduled',work_scheduled:'scheduled',feedback_submitted:'resolved'};
 const stageEvents:Record<string,Ev[]>={};
 const startOf=(k:StageKey)=>at(raw[k].start)||null;
 for(const e of ev){
  let k:StageKey|undefined=e.action==='status_changed'?stageOfStatus[e.new_status||'']:stageOfAction[e.action];
  if(e.new_status==='Resolved'&&e.action==='status_changed')k='verification';
  if(!k){ // generic events (updates, delay flags) belong to whichever stage was active at that time
   let best:StageKey='submitted';for(const s of STAGES){const st=startOf(s.key)||at(raw[s.key].end);if(st&&Date.parse(st)<=e.t)best=s.key;}k=best;
  }
  (stageEvents[k]||=[]).push(e);
 }
 const images=Object.fromEntries(all('SELECT id,mime,original_name,created_at FROM complaint_images WHERE complaint_id=?',cid).map(i=>[i.id,i]));
 const attach=(ids:string[])=>ids.map(i=>images[i]).filter(Boolean);

 let prevEnd:string|null=null;let currentIndex=-1;
 const stages:Stage[]=STAGES.map((s,i)=>{
  const r=raw[s.key];const end=at(r.end);const start=at(r.start)||(s.key==='ai'?at(raw.submitted.end):prevEnd);
  let state:StageState=r.state||(end?'complete':'pending');
  if(state==='pending'&&!rejected&&!TERMINAL.includes(status)&&currentIndex<0){state='current';currentIndex=i;}
  if(state==='current'&&s.key!=='ai'&&currentIndex<0)currentIndex=i;
  if(state==='current'&&s.key!=='ai'&&delay.level==='delayed')state='delayed';
  if(end&&state!=='cancelled')prevEnd=end;
  const evs=stageEvents[s.key]||[];
  const startedAt=['complete','current','delayed','skipped','rejected'].includes(state)?start:null;
  const durationMs=startedAt?Math.max(0,(end?Date.parse(end):['current','delayed'].includes(state)?nowMs:Date.parse(startedAt))-Date.parse(startedAt)):null;
  return {index:i+1,key:s.key,title:s.title,state,startedAt,completedAt:['complete','skipped','rejected'].includes(state)?end:null,durationMs,responsible:responsibleFor[s.key],description:descriptions[s.key],note:r.note||'',
   remarks:evs.filter(e=>e.remarks).map(e=>({text:e.remarks,by:e.actor_name?`${e.actor_name} · ${roleLabels[e.actor_role]||e.actor_role}`:roleLabels[e.actor_role]||'System',at:e.created_at,staffOnly:e.visibility==='staff'})),
   attachments:attach(evs.flatMap(e=>e.attachments)),events:evs.map(e=>e.id)};
 });
 if(currentIndex<0&&!rejected&&!['Resolved','Closed'].includes(status)){const ai=stages.find(s=>s.key==='ai'&&s.state==='current');if(ai)currentIndex=ai.index-1;}
 const completedCount=stages.filter(s=>['complete','skipped'].includes(s.state)).length;
 const current=currentIndex>=0?stages[currentIndex]:null;
 const percent=Math.round(completedCount/STAGES.length*100);
 const resolvedAt=['Resolved','Closed'].includes(status)?resolvedEv?.created_at||c.updated_at:null;
 const estimate=estimateCompletion(c,delay,sla,priority,nowMs,status,workStart);
 const nextStep=nextStepFor(current?.key,status,user.role);
 const lastEvent=ev.at(-1)?.created_at||c.updated_at;

 const technicians=assignments.map(a=>{
  const mine=cycle.filter(e=>e.metadata?.technicianId===a.technician_id);
  const latest=[...ev].reverse().find(e=>e.remarks&&(e.metadata?.technicianId===a.technician_id||e.action==='maintenance_update'));
  const workState=DONE_WORK.includes(status)?'Work completed':status==='Work in Progress'&&a.accepted_at?'Working on site':a.accepted_at?'Accepted':'Awaiting acceptance';
  return {id:staff?a.technician_id:undefined,name:a.name,department:a.specialization,assignedAt:a.created_at,acceptedAt:a.accepted_at,workStatus:workState,latestRemarks:latest?.remarks||null,latestRemarksAt:latest?.created_at||null,instructions:staff?a.instructions:undefined,events:mine.length};
 });
 const summary={id:c.id,number:c.number,title:c.title,category:c.category,department:c.department_name,student_name:staff||!isOwner?c.student_name:undefined,raised_by_role:c.raised_by_role,building:c.building,floor:c.floor,room:c.room,status,priority,priorityConfirmed:!!c.final_severity,created_at:c.created_at,updated_at:c.updated_at,lastActivityAt:lastEvent,
  percent,completedStages:completedCount,remainingStages:rejected?0:STAGES.length-completedCount,totalStages:STAGES.length,
  current:current?{index:current.index,key:current.key,title:current.title,state:current.state,responsible:current.responsible,startedAt:current.startedAt}:null,
  technicians:technicians.map(t=>t.name),delay,estimate,resolvedAt,rejected,nextStep,reworks,
  elapsedMs:(resolvedAt?Date.parse(resolvedAt):rejected?Date.parse(c.updated_at):nowMs)-Date.parse(c.created_at),
  timeInCurrentMs:current?.startedAt?nowMs-Date.parse(current.startedAt):null};
 if(!opts.full)return summary;

 const evidence=ev.filter(e=>e.action==='maintenance_update'&&e.attachments.length).flatMap(e=>attach(e.attachments).map(a=>({...a,phase:e.metadata?.phase||'other',remarks:e.remarks,at:e.created_at,by:e.actor_name})));
 const activity=ev.map(e=>({id:e.id,at:e.created_at,actor:e.actor_name||roleLabels[e.actor_role]||'System',role:roleLabels[e.actor_role]||e.actor_role,title:describe(e),remarks:e.remarks,previous:e.previous_status,next:e.new_status,attachments:attach(e.attachments),staffOnly:e.visibility==='staff',technician:e.metadata?.recordedBy?e.metadata.technicianName||null:null,backfilled:!!e.metadata?.backfilled}));
 const feedback=all('SELECT f.*,u.name AS author FROM complaint_feedback f JOIN users u ON u.id=f.student_id WHERE complaint_id=? ORDER BY f.created_at',cid);
 const anchor=resolvedEv||closedEv;const feedbackOpen=['Resolved','Closed'].includes(status)&&!feedback.some(f=>!anchor||Date.parse(f.created_at)>=anchor.t);
 const stats=resolutionStats(c.department_id,c.category);
 return {...summary,stages,activity,technicians,evidence,feedback,canGiveFeedback:isOwner&&feedbackOpen,
  schedule:{scheduledFor:c.scheduled_for||null,estimatedCompletion:c.estimated_completion||null},averageResolution:stats,syncedAt:now()};
}

function evaluateDelay(c:any,allEv:Ev[],cycle:Ev[],sla:Record<string,number>,nowMs:number,priority:string|null){
 const status=c.status as string;
 const none={level:'none' as const,delayed:false,key:null as string|null,label:'',responsible:'',slaHours:null as number|null,since:null as string|null,dueAt:null as string|null,elapsedMs:0,overdueMs:0,ratio:0,reason:''};
 if(TERMINAL.includes(status))return none;
 const entry=[...cycle].reverse().find(e=>e.new_status===status);const since=entry?.created_at||c.updated_at;
 const workStarted=cycle.some(e=>e.new_status==='Work in Progress');
 let key:string|null=({'Pending HoD Review':'hod_review','Additional Information Requested':'clarification','HoD Approved':'assignment','Awaiting Maintenance Assignment':'assignment','Technician Assigned':'work_start','Repair Required':workStarted?'work_update':'work_start','Work in Progress':'work_update','Replacement Required':'replacement','Awaiting Replacement':'replacement','Pending Verification':'verification'} as Record<string,string>)[status]||null;
 if(!key)return none;
 let from=since;let reason='';
 if(key==='work_update'){ // technician silence: measure from the most recent human activity in this stage
  const lastActivity=[...cycle].reverse().find(e=>e.actor_role!=='SYSTEM'&&e.actor_role!=='AI'&&e.action!=='delay_flagged');
  if(lastActivity&&lastActivity.created_at>from)from=lastActivity.created_at;reason='No technician progress update';
 }
 const def=SLA_DEFAULTS[key];const hours=sla[key];const elapsed=nowMs-Date.parse(from);const ratio=elapsed/(hours*H);
 let result={level:(ratio>=1?'delayed':ratio>=.75?'at_risk':'on_track') as 'delayed'|'at_risk'|'on_track'|'none',delayed:ratio>=1,key,label:def.label,responsible:def.responsible,slaHours:hours as number|null,since:from,dueAt:new Date(Date.parse(from)+hours*H).toISOString(),elapsedMs:elapsed,overdueMs:Math.max(0,elapsed-hours*H),ratio,reason:reason||`${def.label} beyond ${hours}h SLA`};
 // Committed completion date passed (set by maintenance) — the work itself is late.
 if(c.estimated_completion&&Date.parse(c.estimated_completion)<nowMs&&['Technician Assigned','Repair Required','Work in Progress','Replacement Required','Awaiting Replacement'].includes(status)){
  const over=nowMs-Date.parse(c.estimated_completion);
  if(!result.delayed||over>result.overdueMs)result={...result,level:'delayed',delayed:true,key:'estimated_completion',label:'Past estimated completion date',responsible:'Maintenance Head / Technician',slaHours:null,since:c.estimated_completion,dueAt:c.estimated_completion,overdueMs:over,ratio:Math.max(result.ratio,1),reason:'Work has passed its estimated completion date'};
 }else if(key==='work_update'&&workStarted&&!c.estimated_completion){ // no committed date: compare against the severity work-duration SLA
  const ws=cycle.find(e=>e.new_status==='Work in Progress')!;const wh=sla['work_'+String(priority||'Major').toLowerCase()]||sla.work_major;const wElapsed=nowMs-ws.t;
  if(wElapsed>wh*H&&(!result.delayed||wElapsed-wh*H>result.overdueMs))result={...result,level:'delayed',delayed:true,key:'work_duration',label:`Work duration beyond ${wh}h (${priority||'Major'})`,responsible:'Maintenance Head / Technician',slaHours:wh,since:ws.created_at,dueAt:new Date(ws.t+wh*H).toISOString(),elapsedMs:wElapsed,overdueMs:wElapsed-wh*H,ratio:wElapsed/(wh*H),reason:'Work is taking longer than expected for its severity'};
 }
 return result;
}

function estimateCompletion(c:any,delay:any,sla:Record<string,number>,priority:string|null,nowMs:number,status:string,workStart?:Ev){
 if(TERMINAL.includes(status))return null;
 const appointment=c.scheduled_for&&Date.parse(c.scheduled_for)>nowMs?c.scheduled_for:null;
 if(c.estimated_completion)return {date:c.estimated_completion,kind:'committed',label:'Committed by Maintenance',appointment:c.scheduled_for||null,basis:'Completion date entered by the Maintenance Head.'};
 const work=sla['work_'+String(priority||'Major').toLowerCase()]||sla.work_major;
 const remaining=(k:string)=>delay.key===k&&delay.dueAt?Math.max(0,Date.parse(delay.dueAt)-nowMs):sla[k]*H;
 let ms=0;const k=delay.key;
 if(k==='clarification')ms=remaining('clarification')+sla.hod_review*H+sla.assignment*H+sla.work_start*H+work*H+sla.verification*H;
 else if(k==='hod_review')ms=remaining('hod_review')+sla.assignment*H+sla.work_start*H+work*H+sla.verification*H;
 else if(k==='assignment')ms=remaining('assignment')+sla.work_start*H+work*H+sla.verification*H;
 else if(k==='work_start')ms=(appointment?Math.max(0,Date.parse(appointment)-nowMs):remaining('work_start'))+work*H+sla.verification*H;
 else if(k==='replacement')ms=remaining('replacement')+work*H+sla.verification*H;
 else if(k==='work_update'||k==='work_duration'||k==='estimated_completion')ms=Math.max(0,(workStart?workStart.t:nowMs)+work*H-nowMs)+sla.verification*H;
 else if(k==='verification')ms=remaining('verification');
 else return null;
 return {date:new Date(nowMs+ms).toISOString(),kind:'estimate',label:'Estimated from SLA rules',appointment:appointment,basis:`Remaining SLA time for each stage, using ${priority||'Major'} severity work duration (${work}h).`};
}

function nextStepFor(key:StageKey|undefined,status:string,role:string){
 if(status==='Rejected')return 'No further action. The HoD rejected this complaint.';
 if(status==='Closed')return 'Complete. Thank you for helping improve the campus.';
 if(status==='Resolved')return role==='STUDENT'?'Confirm the issue is fixed and rate the service.':'Formal closure by the Maintenance Head.';
 if(status==='Additional Information Requested')return role==='STUDENT'?'Reply to the HoD’s question so the review can continue.':'Waiting for the complainant to reply.';
 return ({ai:'AI suggestions are being prepared for human review.',hod_review:'The HoD decides whether to approve the complaint.',hod_approved:'The complaint goes to the Maintenance Department.',forwarded:'The Maintenance Head confirms severity and assigns a technician.',assigned:'A technician is assigned to the job.',scheduled:'The technician accepts and the work is scheduled.',in_progress:['Replacement Required','Awaiting Replacement'].includes(status)?'Replacement part arrives, then work continues.':'The technician finishes the work and reports completion.',completed:'The technician reports completion.',verification:'The Maintenance Head inspects and verifies the repair.',resolved:'Final closure.'} as Record<string,string>)[key||'']||'';
}

/** Average submission→resolution time. Needs at least 3 resolved complaints to be shown. */
export function resolutionStats(departmentId:string,category?:string){
 const rows=all(`SELECT c.category,c.created_at,MAX(e.created_at) AS resolved_at FROM complaints c JOIN progress_events e ON e.complaint_id=c.id AND e.new_status='Resolved' WHERE c.department_id=? AND c.status IN ('Resolved','Closed') GROUP BY c.id`,departmentId);
 const avg=(rs:any[])=>rs.length?rs.reduce((s,r)=>s+(Date.parse(r.resolved_at)-Date.parse(r.created_at)),0)/rs.length:null;
 const cat=category?rows.filter(r=>r.category===category):[];
 if(cat.length>=3)return {ms:avg(cat),sample:cat.length,scope:`${category} complaints`};
 if(rows.length>=3)return {ms:avg(rows),sample:rows.length,scope:'department'};
 return {ms:null,sample:rows.length,scope:'insufficient'};
}

/**
 * Periodic SLA sweep: flags each delayed wait once (per stage entry) and notifies the
 * responsible role plus the department HoD. Returns the number of new flags.
 */
export function sweepDelays(onFlag:(cid:string,userIds:string[],message:string)=>void){
 let flagged=0;
 for(const c of all(`SELECT * FROM complaints WHERE status NOT IN ('Resolved','Closed','Rejected')`)){
  const allEv=loadEvents(c.id,true);const reopen=allEv.filter(e=>e.action==='reopened').at(-1);const cycle=reopen?allEv.filter(e=>e.t>=reopen.t):allEv;
  const aiSev=one("SELECT result FROM ai_analyses WHERE complaint_id=? AND result IS NOT NULL ORDER BY rowid DESC LIMIT 1",c.id);
  const d=evaluateDelay(c,allEv,cycle,slaRules(c.department_id),Date.now(),twoLevel(c.final_severity||(aiSev?JSON.parse(aiSev.result).severity:null)));
  if(!d.delayed||!d.key)continue;
  if(allEv.some(e=>e.action==='delay_flagged'&&e.metadata?.key===d.key&&e.metadata?.since===d.since))continue;
  const role=SLA_DEFAULTS[d.key]?.role||'MAINTENANCE_HEAD';
  const targets=new Set<string>(all("SELECT id FROM users WHERE role='HOD' AND department_id=? AND active=1",c.department_id).map(u=>u.id));
  if(role==='STUDENT')targets.add(c.student_id);
  else if(role==='MAINTENANCE_HEAD'&&one("SELECT 1 AS x FROM hod_decisions WHERE complaint_id=? AND decision='approve'",c.id))for(const u of all("SELECT id FROM users WHERE role='MAINTENANCE_HEAD' AND active=1"))targets.add(u.id);
  const hours=Math.round(d.elapsedMs/H);const elapsed=hours>=48?`${Math.floor(hours/24)}d ${hours%24}h`:`${hours}h`;
  const message=`Delay alert: ${d.label} — ${elapsed} elapsed${d.slaHours?` (SLA ${d.slaHours}h)`:''}. Responsible: ${d.responsible}.`;
  transaction(()=>recordEvent(c.id,null,'delay_flagged',{role:'SYSTEM',visibility:'staff',remarks:message,metadata:{key:d.key,since:d.since,label:d.label,responsible:d.responsible,slaHours:d.slaHours}}));
  onFlag(c.id,[...targets],message);flagged++;
 }
 return flagged;
}
