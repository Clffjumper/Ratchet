import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {ArrowLeft,ArrowRight,Ban,Building2,CalendarClock,Camera,Check,CheckCircle2,ChevronDown,ClipboardCheck,Clock3,FileText,Gauge,History,Hourglass,ListFilter,Lock,Radio,RotateCcw,Search,Send,Settings2,ShieldCheck,Sparkles,Star,Timer,TriangleAlert,UserRound,Wrench,X} from 'lucide-react';
import {api,post,number,raisedBy,type User} from './api';
import './tracking.css';

export type SyncState={mode:'live'|'reconnecting'|'polling';at:number};
type Action=(fn:()=>Promise<any>,message?:string)=>Promise<boolean>;

// ---------- formatting ----------
const MIN=60000,HOUR=3600000,DAY=86400000;
export function duration(ms:number|null|undefined){
 if(ms==null||!Number.isFinite(ms))return '—';if(ms<MIN)return '<1m';
 if(ms<HOUR)return `${Math.floor(ms/MIN)}m`;if(ms<2*DAY){const h=Math.floor(ms/HOUR),m=Math.floor(ms%HOUR/MIN);return m?`${h}h ${m}m`:`${h}h`;}
 const d=Math.floor(ms/DAY),h=Math.floor(ms%DAY/HOUR);return h?`${d}d ${h}h`:`${d}d`;
}
const when=(iso:string|null|undefined)=>iso?new Date(iso).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'—';
const day=(iso:string)=>new Date(iso).toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short',year:'numeric'});
const clock=(iso:string)=>new Date(iso).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
function relative(iso:string|null|undefined,nowMs:number){if(!iso)return '—';const d=Date.parse(iso)-nowMs;const a=Math.abs(d);const s=duration(a);return a<MIN?'just now':d<0?`${s} ago`:`in ${s}`;}
/** Re-renders periodically so elapsed times stay current between server updates. */
function useNow(ms=30000){const [n,setN]=useState(Date.now());useEffect(()=>{const t=setInterval(()=>setN(Date.now()),ms);return ()=>clearInterval(t);},[ms]);return n;}

// Per-viewer "seen" marker for the new-activity indicator. Browser storage is a convenience only.
function seenKey(u:User){return `cc-seen-${u.id}`;}
function readSeen(u:User):Record<string,string>{try{return JSON.parse(localStorage.getItem(seenKey(u))||'{}');}catch{return {};}}
export function markSeen(u:User,id:string,at:string){try{const s=readSeen(u);s[id]=at;localStorage.setItem(seenKey(u),JSON.stringify(s));}catch{}}

// ---------- shared pieces ----------
const STAGE_ICONS:Record<string,any>={submitted:FileText,ai:Sparkles,hod_review:ClipboardCheck,hod_approved:ShieldCheck,forwarded:Send,assigned:UserRound,scheduled:CalendarClock,in_progress:Wrench,completed:CheckCircle2,verification:Search,resolved:Check};
const STATE_LABEL:Record<string,string>={complete:'Completed',current:'In progress',pending:'Pending',delayed:'Delayed',rejected:'Rejected',cancelled:'Cancelled',skipped:'Skipped'};

export function ProgressRing({value,size=112,stroke=9,tone='primary',label}:{value:number;size?:number;stroke?:number;tone?:string;label?:ReactNode}){
 const r=(size-stroke)/2,c=2*Math.PI*r;const [shown,setShown]=useState(0);
 useEffect(()=>{const t=requestAnimationFrame(()=>setShown(value));return ()=>cancelAnimationFrame(t);},[value]);
 return <div className={`trk-ring tone-${tone}`} style={{width:size,height:size}} role="img" aria-label={`${value}% complete`}>
  <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}><circle className="track" cx={size/2} cy={size/2} r={r} strokeWidth={stroke}/><circle className="fill" cx={size/2} cy={size/2} r={r} strokeWidth={stroke} strokeDasharray={c} strokeDashoffset={c*(1-shown/100)} transform={`rotate(-90 ${size/2} ${size/2})`}/></svg>
  <div className="trk-ring-label">{label??<><strong>{value}%</strong><small>complete</small></>}</div></div>;
}
function ProgressBar({value,tone='primary',thin=false}:{value:number;tone?:string;thin?:boolean}){const [w,setW]=useState(0);useEffect(()=>{const t=requestAnimationFrame(()=>setW(value));return ()=>cancelAnimationFrame(t);},[value]);return <div className={`trk-bar ${thin?'thin':''} tone-${tone}`} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><span style={{width:`${w}%`}}/></div>;}
function healthOf(t:any):{tone:string;label:string;Icon:any}{
 if(t.rejected)return {tone:'danger',label:'Rejected',Icon:Ban};
 if(['Resolved','Closed'].includes(t.status))return {tone:'success',label:t.status==='Closed'?'Closed':'Resolved',Icon:CheckCircle2};
 if(t.delay?.level==='delayed')return {tone:'warning',label:'Delayed',Icon:TriangleAlert};
 if(t.delay?.level==='at_risk')return {tone:'caution',label:'At risk',Icon:Hourglass};
 return {tone:'primary',label:'On track',Icon:Gauge};
}
function Health({t}:{t:any}){const h=healthOf(t);return <span className={`trk-chip tone-${h.tone}`}><h.Icon size={13} aria-hidden/>{h.label}</span>;}
function toneFor(t:any){const h=healthOf(t).tone;return h==='caution'?'primary':h;}
function SyncBadge({sync,syncedAt}:{sync:SyncState;syncedAt?:string}){
 const n=useNow(10000);const label=sync.mode==='live'?'Live':sync.mode==='reconnecting'?'Reconnecting':'Polling every 20s';
 return <span className={`trk-sync mode-${sync.mode}`} title="Updates arrive automatically. No need to refresh."><Radio size={13} aria-hidden/>{label}<span aria-hidden>·</span>Synced {syncedAt?relative(syncedAt,n):'—'}</span>;
}
function Stat({label,value,hint,Icon,tone=''}:{label:string;value:ReactNode;hint?:ReactNode;Icon:any;tone?:string}){return <div className={`trk-stat ${tone?'tone-'+tone:''}`}><div className="trk-stat-head"><span>{label}</span><Icon size={16} aria-hidden/></div><strong>{value}</strong>{hint&&<small>{hint}</small>}</div>;}
function Loading({children}:{children:ReactNode}){return <div className="trk-loading"><span className="trk-spinner" aria-hidden/>{children}</div>;}

// ---------- 1. Student: My Complaint Tracking ----------
export function TrackingBoard({user,tick,sync,openTrack,create}:{user:User;tick:number;sync:SyncState;openTrack:(id:string)=>void;create:()=>void}){
 const [data,setData]=useState<any>(null);const [error,setError]=useState('');const [filter,setFilter]=useState('active');const n=useNow();
 useEffect(()=>{let live=true;api('/tracking').then(r=>{if(!live)return;setData(r);setError('');
  // First sighting of a complaint counts as seen, so only genuinely new activity is highlighted.
  const seen=readSeen(user);let changed=false;for(const c of r.items)if(!seen[c.id]){seen[c.id]=c.lastActivityAt;changed=true;}if(changed)try{localStorage.setItem(seenKey(user),JSON.stringify(seen));}catch{}
 }).catch(e=>live&&setError(e.message));return ()=>{live=false;};},[tick]);
 if(error)return <div className="alert error">{error}</div>;if(!data)return <Loading>Loading your complaint tracking…</Loading>;
 const seen=readSeen(user);const items=data.items as any[];
 const groups:Record<string,(t:any)=>boolean>={active:t=>!t.rejected&&!['Resolved','Closed'].includes(t.status),done:t=>['Resolved','Closed'].includes(t.status),all:()=>true};
 const shown=items.filter(groups[filter]);const active=items.filter(groups.active);
 return <div className="trk">
  <div className="page-heading"><div><span className="eyebrow">Complainant portal</span><h1>My Complaint Tracking</h1><p>Live progress for every report, from submission to resolution.</p></div><SyncBadge sync={sync} syncedAt={data.syncedAt}/></div>
  <div className="trk-stats four">
   <Stat label="Active complaints" value={active.length} Icon={Clock3} hint="In review or in maintenance"/>
   <Stat label="Average progress" value={`${active.length?Math.round(active.reduce((s,t)=>s+t.percent,0)/active.length):0}%`} Icon={Gauge} hint="Across active complaints"/>
   <Stat label="Delayed" value={active.filter(t=>t.delay?.delayed).length} Icon={TriangleAlert} tone={active.some(t=>t.delay?.delayed)?'warning':''} hint="Past the stage’s SLA"/>
   <Stat label="Resolved" value={items.filter(groups.done).length} Icon={CheckCircle2} hint="Verified as fixed"/>
  </div>
  <div className="trk-segmented" role="tablist" aria-label="Filter complaints">{[['active','Active'],['done','Resolved'],['all','All']].map(([k,l])=><button key={k} role="tab" aria-selected={filter===k} className={filter===k?'on':''} onClick={()=>setFilter(k)}>{l}<span>{items.filter(groups[k]).length}</span></button>)}</div>
  {!shown.length?<div className="trk-empty"><History size={30}/><h3>{items.length?'Nothing here yet':'No complaints to track'}</h3><p>{items.length?'Try another filter.':'Submit a complaint to follow its progress here.'}</p>{!items.length&&<button className="primary" onClick={create}>Report an issue<ArrowRight size={16}/></button>}</div>:
  <div className="trk-cards">{shown.map(t=>{const fresh=seen[t.id]&&t.lastActivityAt>seen[t.id];return <article key={t.id} className={`trk-card ${fresh?'fresh':''}`}>
   <header><div><small className="trk-id">{number(t.number)} · {t.category}</small><h3>{t.title}</h3>{raisedBy(t.raised_by_role)&&<span className="raised-tag">{raisedBy(t.raised_by_role)}</span>}</div>{fresh&&<span className="trk-new"><span aria-hidden/>New activity</span>}</header>
   <div className="trk-card-progress"><ProgressRing value={t.percent} size={74} stroke={7} tone={toneFor(t)} label={<strong>{t.percent}%</strong>}/>
    <div><span className="trk-status">{t.status}</span><p>{t.current?<>Stage {t.current.index} of {t.totalStages} · <b>{t.current.title}</b></>:t.rejected?'Review closed':'All stages complete'}</p><Health t={t}/></div></div>
   <ProgressBar value={t.percent} tone={toneFor(t)} thin/>
   <dl className="trk-facts">
    <div><dt>Submitted</dt><dd>{when(t.created_at)}</dd></div>
    <div><dt>Priority</dt><dd>{t.priority?<span className={`trk-pri p-${t.priority.toLowerCase()}`}>{t.priority}{!t.priorityConfirmed&&<em> · AI</em>}</span>:'Not assessed'}</dd></div>
    <div><dt>Technician</dt><dd>{t.technicians.length?t.technicians.join(', '):'Not yet assigned'}</dd></div>
    <div><dt>Last updated</dt><dd>{relative(t.lastActivityAt,n)}</dd></div>
    <div><dt>{t.resolvedAt?'Resolved':'Est. completion'}</dt><dd>{t.resolvedAt?when(t.resolvedAt):t.estimate?<>{when(t.estimate.date)}<em className={`trk-kind k-${t.estimate.kind}`}>{t.estimate.kind==='committed'?'Committed':'Estimate'}</em></>:'—'}</dd></div>
    <div><dt>With</dt><dd>{t.current?.responsible||'—'}</dd></div>
   </dl>
   <footer><span className="trk-loc"><Building2 size={13}/>{t.building} · {t.room}</span><button className="trk-link" onClick={()=>{markSeen(user,t.id,t.lastActivityAt);openTrack(t.id);}}>View tracking details<ArrowRight size={15}/></button></footer>
  </article>;})}</div>}
 </div>;
}

// ---------- 2. Detailed tracking view ----------
export function TrackingDetail({id,user,tick,sync,action,onBack,openRecord}:{id:string;user:User;tick:number;sync:SyncState;action:Action;onBack:()=>void;openRecord:(id:string)=>void}){
 const [t,setT]=useState<any>(null);const [error,setError]=useState('');const [open,setOpen]=useState<Record<string,boolean>>({});const known=useRef<Set<string>|null>(null);const [fresh,setFresh]=useState<Set<string>>(new Set());const n=useNow();
 useEffect(()=>{let live=true;api(`/complaints/${id}/tracking`).then(r=>{if(!live)return;
  if(known.current){const add=new Set<string>(r.activity.filter((a:any)=>!known.current!.has(a.id)).map((a:any)=>a.id));if(add.size)setFresh(add);}
  known.current=new Set(r.activity.map((a:any)=>a.id));setT(r);setError('');markSeen(user,r.id,r.lastActivityAt);
 }).catch(e=>live&&setError(e.message));return ()=>{live=false;};},[id,tick]);
 useEffect(()=>{if(!fresh.size)return;const x=setTimeout(()=>setFresh(new Set()),8000);return ()=>clearTimeout(x);},[fresh]);
 if(error)return <><button className="back" onClick={onBack}><ArrowLeft size={16}/>Back</button><div className="alert error">{error}</div></>;
 if(!t)return <Loading>Loading tracking details…</Loading>;
 const cur=t.current;const isOpen=(s:any)=>open[s.key]??(cur?s.key===cur.key:s.key==='resolved');
 const timeInStage=cur?.startedAt?n-Date.parse(cur.startedAt):null;const elapsed=t.resolvedAt||t.rejected?t.elapsedMs:n-Date.parse(t.created_at);
 const student=user.role==='STUDENT';
 return <div className="trk">
  <button className="back" onClick={onBack}><ArrowLeft size={16}/>Back</button>
  <div className="page-heading trk-detail-head"><div><span className="eyebrow">{number(t.number)} · {t.category} · {t.department}</span><h1>{t.title}</h1>{raisedBy(t.raised_by_role)&&<span className="raised-tag">{raisedBy(t.raised_by_role)}</span>}<p><Building2 size={13}/> {t.building} · {t.floor} · {t.room}{t.student_name&&<> · Reported by {t.student_name}</>} · {when(t.created_at)}</p></div>
   <div className="trk-head-actions"><SyncBadge sync={sync} syncedAt={t.syncedAt}/><button className="secondary" onClick={()=>openRecord(t.id)}><FileText size={16}/>Complaint record</button></div></div>

  <section className="trk-hero">
   <ProgressRing value={t.percent} size={132} stroke={10} tone={toneFor(t)}/>
   <div className="trk-hero-main">
    <div className="trk-hero-status"><span className="trk-status lg">{t.status}</span><Health t={t}/>{t.reworks>0&&<span className="trk-chip tone-neutral"><RotateCcw size={13}/>Reworked {t.reworks}×</span>}</div>
    <h2>{cur?<>Stage {cur.index} of {t.totalStages}: {cur.title}</>:t.rejected?'This complaint was not approved':'Every stage is complete'}</h2>
    <div className="trk-hero-grid">
     <div><span>Responsible now</span><strong>{cur?.responsible||(t.rejected?'Head of Department':'—')}</strong></div>
     <div><span>Next step</span><strong>{t.nextStep||'—'}</strong></div>
     <div><span>{t.resolvedAt?'Resolved on':'Expected completion'}</span><strong>{t.resolvedAt?when(t.resolvedAt):t.estimate?when(t.estimate.date):'—'}</strong>{!t.resolvedAt&&t.estimate&&<em className={`trk-kind k-${t.estimate.kind}`}>{t.estimate.label}</em>}</div>
    </div>
   </div>
  </section>
  {t.delay?.level==='delayed'&&<div className="trk-alert tone-warning" role="status"><TriangleAlert size={20}/><div><strong>{t.delay.label}: {duration(t.delay.overdueMs)} overdue</strong><p>{t.delay.reason}. Expected by {when(t.delay.dueAt)}{t.delay.slaHours?` (SLA ${t.delay.slaHours}h)`:''} · {duration(t.delay.elapsedMs)} elapsed. Responsible: <b>{t.delay.responsible}</b>.</p></div></div>}
  {t.delay?.level==='at_risk'&&<div className="trk-alert tone-caution"><Hourglass size={20}/><div><strong>Approaching the {t.delay.label.toLowerCase()} SLA</strong><p>{duration(Math.max(0,Date.parse(t.delay.dueAt)-n))} left before it counts as delayed. Responsible: <b>{t.delay.responsible}</b>.</p></div></div>}
  {t.rejected&&<div className="trk-alert tone-danger"><Ban size={20}/><div><strong>Rejected by the Head of Department</strong><p>{t.stages.find((s:any)=>s.key==='hod_approved')?.remarks.at(-1)?.text||'See the activity history for the reason.'}</p></div></div>}

  <div className="trk-stats">
   <Stat label="Completion" value={`${t.percent}%`} Icon={Gauge} hint={`${t.completedStages} of ${t.totalStages} stages`}/>
   <Stat label="Stages remaining" value={t.remainingStages} Icon={ListFilter} hint={t.rejected?'Workflow ended':cur?`Now: ${cur.title}`:'None'}/>
   <Stat label="Since submission" value={duration(elapsed)} Icon={Clock3} hint={t.resolvedAt?'Total resolution time':'Total elapsed'}/>
   <Stat label="Time in current stage" value={duration(timeInStage)} Icon={Timer} hint={t.delay?.slaHours&&cur?`SLA ${t.delay.slaHours}h`:'—'} tone={t.delay?.level==='delayed'?'warning':''}/>
   <Stat label="Average resolution" value={t.averageResolution?.ms?duration(t.averageResolution.ms):'—'} Icon={History} hint={t.averageResolution?.ms?`${t.averageResolution.sample} resolved · ${t.averageResolution.scope}`:`Needs 3+ resolved complaints (${t.averageResolution?.sample||0} so far)`}/>
   <Stat label="Delay status" value={({none:t.rejected?'—':'Complete',on_track:'On track',at_risk:'At risk',delayed:'Delayed'} as Record<string,string>)[t.delay?.level||'none']} Icon={t.delay?.delayed?TriangleAlert:ShieldCheck} tone={t.delay?.delayed?'warning':''} hint={t.delay?.key?t.delay.label:'No open SLA'}/>
  </div>

  <div className="trk-layout">
   <section className="trk-panel trk-timeline-panel"><div className="trk-panel-head"><h2>Progress timeline</h2><span className="trk-muted">{t.completedStages}/{t.totalStages} stages · select a stage for details</span></div>
    <ol className="trk-timeline">{t.stages.map((s:any)=>{const Icon=s.state==='complete'||s.state==='skipped'?Check:s.state==='delayed'?TriangleAlert:s.state==='rejected'?X:s.state==='cancelled'?Ban:STAGE_ICONS[s.key];const live=['current','delayed'].includes(s.state);const d=live&&s.startedAt?n-Date.parse(s.startedAt):s.durationMs;const expanded=isOpen(s);
     return <li key={s.key} className={`trk-stage st-${s.state} ${expanded?'open':''}`}>
      <span className="trk-node" aria-hidden><Icon size={15}/></span>
      <button className="trk-stage-head" aria-expanded={expanded} onClick={()=>setOpen({...open,[s.key]:!expanded})}>
       <span className="trk-stage-no">{String(s.index).padStart(2,'0')}</span>
       <span className="trk-stage-title"><strong>{s.title}</strong><small>{s.completedAt?when(s.completedAt):live&&s.startedAt?`Started ${relative(s.startedAt,n)}`:STATE_LABEL[s.state]}</small></span>
       <span className={`trk-chip tone-${({complete:'success',skipped:'neutral',current:'primary',delayed:'warning',rejected:'danger',cancelled:'neutral',pending:'neutral'} as any)[s.state]}`}>{STATE_LABEL[s.state]}</span>
       {d!=null&&s.state!=='pending'&&<span className="trk-stage-dur" title="Time spent in this stage"><Timer size={12}/>{duration(d)}</span>}
       <ChevronDown size={16} className="trk-caret"/>
      </button>
      {expanded&&<div className="trk-stage-body">
       <p>{s.description}</p>{s.note&&<p className="trk-note">{s.note}</p>}
       <dl className="trk-facts compact"><div><dt>Responsible</dt><dd>{s.responsible}</dd></div><div><dt>Started</dt><dd>{when(s.startedAt)}</dd></div><div><dt>Completed</dt><dd>{when(s.completedAt)}</dd></div><div><dt>Duration</dt><dd>{s.state==='pending'?'—':duration(d)}</dd></div></dl>
       {s.remarks.length>0&&<div className="trk-remarks"><h4>Remarks</h4>{s.remarks.map((r:any,i:number)=><blockquote key={i} className={r.staffOnly?'staff':''}>{r.staffOnly&&<span className="trk-chip tone-neutral"><Lock size={11}/>Staff only</span>}<p className="pre-wrap">{r.text}</p><small>{r.by} · {when(r.at)}</small></blockquote>)}</div>}
       {s.attachments.length>0&&<div className="trk-thumbs">{s.attachments.map((a:any)=><Attachment key={a.id} a={a}/>)}</div>}
       {!s.remarks.length&&!s.attachments.length&&s.state==='pending'&&<p className="trk-muted">This stage hasn’t started yet.</p>}
      </div>}
     </li>;})}</ol>
   </section>

   <aside className="trk-side">
    <section className="trk-panel"><div className="trk-panel-head"><h3>Technician</h3><Wrench size={16}/></div>
     {t.technicians.length?t.technicians.map((x:any)=><div className="trk-tech" key={x.name}><span className="trk-avatar">{x.name.split(' ').map((w:string)=>w[0]).slice(0,2).join('')}</span><div><strong>{x.name}</strong><small>{x.department}</small></div><span className={`trk-chip tone-${x.workStatus==='Work completed'?'success':x.workStatus==='Working on site'?'primary':'neutral'}`}>{x.workStatus}</span>
      <dl className="trk-facts compact"><div><dt>Assigned</dt><dd>{when(x.assignedAt)}</dd></div><div><dt>Accepted</dt><dd>{when(x.acceptedAt)}</dd></div></dl>
      {x.latestRemarks&&<blockquote><p className="pre-wrap">{x.latestRemarks}</p><small>Latest remark · {when(x.latestRemarksAt)}</small></blockquote>}
      {!student&&x.instructions&&<p className="trk-note"><Lock size={12}/> Instructions: {x.instructions}</p>}</div>)
     :<p className="trk-muted">A technician appears here once the Maintenance Head assigns one.</p>}
    </section>
    <section className="trk-panel"><div className="trk-panel-head"><h3>Schedule</h3><CalendarClock size={16}/></div>
     <div className="trk-sched"><div><span>Appointment</span><strong>{t.schedule.scheduledFor?when(t.schedule.scheduledFor):'Not scheduled'}</strong>{t.schedule.scheduledFor&&<em className="trk-kind k-committed">Confirmed visit</em>}</div>
     <div><span>{t.resolvedAt?'Resolved':'Completion'}</span><strong>{t.resolvedAt?when(t.resolvedAt):t.estimate?when(t.estimate.date):'—'}</strong>{!t.resolvedAt&&t.estimate&&<em className={`trk-kind k-${t.estimate.kind}`}>{t.estimate.kind==='committed'?'Committed by Maintenance':'SLA estimate'}</em>}</div></div>
     {!t.resolvedAt&&t.estimate&&<p className="trk-muted small">{t.estimate.basis}</p>}
    </section>
    <Evidence items={t.evidence}/>
    {t.canGiveFeedback&&<FeedbackForm t={t} action={action}/>}
    {t.feedback.length>0&&<section className="trk-panel"><div className="trk-panel-head"><h3>Resolution feedback</h3><Star size={16}/></div>{t.feedback.map((f:any)=><div className="trk-feedback" key={f.id}><span className={`trk-chip tone-${f.fixed?'success':'warning'}`}>{f.fixed?<><CheckCircle2 size={12}/>Fixed</>:<><RotateCcw size={12}/>Issue persists</>}</span>{f.rating&&<span className="trk-stars" aria-label={`${f.rating} of 5`}>{[1,2,3,4,5].map(i=><Star key={i} size={13} className={i<=f.rating?'on':''}/>)}</span>}{f.comments&&<p className="pre-wrap">{f.comments}</p>}<small>{f.author} · {when(f.created_at)}</small></div>)}</section>}
   </aside>
  </div>
  <ActivityHistory items={t.activity} fresh={fresh} staff={!student}/>
 </div>;
}
function Attachment({a}:{a:any}){return a.mime?.startsWith('image/')?<a className="trk-thumb" href={'/api/files/'+a.id} target="_blank" rel="noreferrer" title={a.original_name}><img src={'/api/files/'+a.id} alt={a.original_name} loading="lazy"/></a>:<a className="trk-file" href={'/api/files/'+a.id}><FileText size={14}/>{a.original_name}</a>;}
function Evidence({items}:{items:any[]}){
 const phases=[['before','Before'],['during','During'],['after','After'],['other','Other']] as const;const has=phases.filter(([k])=>items.some(i=>i.phase===k));const [tab,setTab]=useState<string>('');const active=tab||has[0]?.[0]||'';
 return <section className="trk-panel"><div className="trk-panel-head"><h3>Work evidence</h3><Camera size={16}/></div>
  {!items.length?<p className="trk-muted">Before, during and after photos from the technician appear here.</p>:<>
  <div className="trk-segmented small">{has.map(([k,l])=><button key={k} className={active===k?'on':''} onClick={()=>setTab(k)}>{l}<span>{items.filter(i=>i.phase===k).length}</span></button>)}</div>
  <div className="trk-gallery">{items.filter(i=>i.phase===active).map(i=><figure key={i.id}><Attachment a={i}/><figcaption>{i.remarks}<small>{when(i.at)}</small></figcaption></figure>)}</div></>}
 </section>;
}
function FeedbackForm({t,action}:{t:any;action:Action}){
 const [fixed,setFixed]=useState<boolean|null>(null);const [rating,setRating]=useState(0);const [comments,setComments]=useState('');const [busy,setBusy]=useState(false);
 return <section className="trk-panel trk-feedback-form"><div className="trk-panel-head"><h3>Is the issue fixed?</h3><Star size={16}/></div>
  <form onSubmit={async e=>{e.preventDefault();if(fixed===null)return;setBusy(true);try{await action(()=>post(`/complaints/${t.id}/feedback`,{fixed,rating:rating||null,comments}),fixed?(t.status==='Resolved'?'Thanks! Your complaint is now closed.':'Thanks for your feedback.'):'Reopen request sent to your HoD.');}finally{setBusy(false);}}}>
   <div className="trk-choice" role="radiogroup" aria-label="Is the issue fixed?"><button type="button" role="radio" aria-checked={fixed===true} className={fixed===true?'on yes':''} onClick={()=>setFixed(true)}><CheckCircle2 size={16}/>Yes, it’s fixed</button><button type="button" role="radio" aria-checked={fixed===false} className={fixed===false?'on no':''} onClick={()=>setFixed(false)}><RotateCcw size={16}/>No, still a problem</button></div>
   <div className="trk-rate"><span>Rate the service</span><div role="radiogroup" aria-label="Rating">{[1,2,3,4,5].map(i=><button type="button" key={i} role="radio" aria-checked={rating===i} aria-label={`${i} star${i>1?'s':''}`} className={i<=rating?'on':''} onClick={()=>setRating(i===rating?0:i)}><Star size={20}/></button>)}</div></div>
   <label className="field"><span>{fixed===false?'What is still wrong? (required)':'Comments (optional)'}</span><textarea rows={3} maxLength={3000} required={fixed===false} value={comments} onChange={e=>setComments(e.target.value)}/></label>
   {fixed===false&&<p className="trk-note">Your HoD reviews reopen requests before maintenance takes the complaint again.</p>}
   <button className="primary" disabled={busy||fixed===null}>{busy?'Sending…':fixed===false?'Request reopen':'Submit feedback'}</button>
  </form></section>;
}
function ActivityHistory({items,fresh,staff}:{items:any[];fresh:Set<string>;staff:boolean}){
 const [kind,setKind]=useState('all');const [order,setOrder]=useState<'asc'|'desc'>('asc');
 const kinds:Record<string,(a:any)=>boolean>={all:()=>true,status:a=>!!a.next,updates:a=>!a.next&&!a.attachments.length,evidence:a=>a.attachments.length>0,...(staff?{internal:(a:any)=>a.staffOnly}:{})};
 const list=items.filter(kinds[kind]);const sorted=order==='asc'?list:[...list].reverse();
 const byDay:[string,any[]][]=[];for(const a of sorted){const d=day(a.at);const g=byDay.at(-1);if(g&&g[0]===d)g[1].push(a);else byDay.push([d,[a]]);}
 return <section className="trk-panel trk-history"><div className="trk-panel-head"><div><h2>Complete Activity History</h2><span className="trk-muted"><Lock size={12}/> Permanent record. It can’t be edited or deleted.</span></div>
  <div className="trk-history-tools"><div className="trk-segmented small">{Object.keys(kinds).map(k=><button key={k} className={kind===k?'on':''} onClick={()=>setKind(k)}>{({all:'All',status:'Status',updates:'Updates',evidence:'Evidence',internal:'Internal'} as any)[k]}<span>{items.filter(kinds[k]).length}</span></button>)}</div><button className="trk-link" onClick={()=>setOrder(order==='asc'?'desc':'asc')}>{order==='asc'?'Oldest first':'Newest first'}</button></div></div>
  {!sorted.length?<p className="trk-muted">No activity of this type.</p>:byDay.map(([d,rows])=><div className="trk-day" key={d}><h4>{d}</h4><ol>{rows.map(a=><li key={a.id} className={`${fresh.has(a.id)?'fresh':''} ${a.staffOnly?'staff':''}`}>
   <time dateTime={a.at}>{clock(a.at)}</time>
   <div><p className="trk-act"><strong>{a.title}</strong>{a.staffOnly&&<span className="trk-chip tone-neutral"><Lock size={11}/>Staff only</span>}{fresh.has(a.id)&&<span className="trk-chip tone-primary">New</span>}</p>
    <small className="trk-who">{a.actor}{a.role!==a.actor?` · ${a.role}`:''}{a.technician&&a.role!=='Technician'?` · on behalf of ${a.technician}`:''}{a.previous&&a.next&&a.previous!==a.next?` · ${a.previous} → ${a.next}`:''}</small>
    {a.remarks&&<p className="pre-wrap trk-remark">{a.remarks}</p>}{a.attachments.length>0&&<div className="trk-thumbs">{a.attachments.map((x:any)=><Attachment key={x.id} a={x}/>)}</div>}</div>
  </li>)}</ol></div>)}
 </section>;
}

// ---------- 3. HoD: Progress Intelligence Dashboard ----------
const STATUS_ORDER=['Pending HoD Review','Additional Information Requested','HoD Approved','Awaiting Maintenance Assignment','Technician Assigned','Repair Required','Work in Progress','Replacement Required','Awaiting Replacement','Pending Verification','Resolved','Closed','Rejected'];
const isDone=(t:any)=>['Resolved','Closed'].includes(t.status);
const isWork=(t:any)=>['Work in Progress','Repair Required','Replacement Required','Awaiting Replacement'].includes(t.status);
export function ProgressIntelligence({user,tick,sync,openTrack}:{user:User;tick:number;sync:SyncState;openTrack:(id:string)=>void}){
 const [data,setData]=useState<any>(null);const [error,setError]=useState('');const [showSla,setShowSla]=useState(false);const n=useNow();
 const [f,setF]=useState({q:'',category:'',status:'',priority:'',from:'',to:'',technician:'',only:'',sort:'attention'});
 useEffect(()=>{let live=true;api('/tracking').then(r=>{if(live){setData(r);setError('');}}).catch(e=>live&&setError(e.message));return ()=>{live=false;};},[tick]);
 const items:any[]=data?.items||[];
 const filtered=useMemo(()=>{const q=f.q.trim().toLowerCase().replace(/^cmp-?0*/,'');
  const rows=items.filter(t=>(!q||String(t.number)===q||number(t.number).toLowerCase().includes(f.q.trim().toLowerCase())||t.title.toLowerCase().includes(q))&&(!f.category||t.category===f.category)&&(!f.status||t.status===f.status)&&(!f.priority||t.priority===f.priority)&&(!f.technician||t.technicians.includes(f.technician))&&(!f.from||t.created_at.slice(0,10)>=f.from)&&(!f.to||t.created_at.slice(0,10)<=f.to)&&(f.only!=='delayed'||t.delay?.delayed)&&(f.only!=='completed'||isDone(t))&&(f.only!=='at_risk'||t.delay?.level==='at_risk'));
  const score=(t:any)=>t.delay?.delayed?2e15+t.delay.overdueMs:t.delay?.level==='at_risk'?1e15+t.delay.ratio:isDone(t)||t.rejected?-1:0;
  return [...rows].sort(f.sort==='newest'?(a,b)=>b.created_at.localeCompare(a.created_at):f.sort==='progress'?(a,b)=>a.percent-b.percent:(a,b)=>score(b)-score(a)||a.created_at.localeCompare(b.created_at));
 },[items,f]);
 if(error)return <div className="alert error">{error}</div>;if(!data)return <Loading>Loading progress intelligence…</Loading>;
 const set=(k:string,v:string)=>setF({...f,[k]:v});const open=items.filter(t=>!isDone(t)&&!t.rejected);
 const delayed=open.filter(t=>t.delay?.delayed);const approved=items.filter(t=>!t.rejected&&t.completedStages>=4);
 const tiles=[
  {label:'Total complaints',value:items.length,Icon:FileText,hint:`${open.length} open`,only:''},
  {label:'Awaiting HoD approval',value:items.filter(t=>['Pending HoD Review','Additional Information Requested'].includes(t.status)).length,Icon:ClipboardCheck,hint:'Your review queue',status:'Pending HoD Review'},
  {label:'Approved',value:approved.length,Icon:ShieldCheck,hint:'Forwarded to maintenance'},
  {label:'Technician assigned',value:items.filter(t=>t.status==='Technician Assigned').length,Icon:UserRound,hint:'Awaiting work start',status:'Technician Assigned'},
  {label:'Work in progress',value:items.filter(isWork).length,Icon:Wrench,hint:'Including replacement waits',status:'Work in Progress'},
  {label:'Completed',value:items.filter(isDone).length,Icon:CheckCircle2,hint:'Resolved or closed',only:'completed'},
  {label:'Delayed',value:delayed.length,Icon:TriangleAlert,hint:'Past the current stage’s SLA',only:'delayed',tone:delayed.length?'warning':''},
 ];
 const technicians=[...new Set(items.flatMap(t=>t.technicians))].sort();const categories=[...new Set(items.map(t=>t.category))].sort();
 const attention=delayed.sort((a,b)=>b.delay.overdueMs-a.delay.overdueMs).slice(0,5);
 return <div className="trk">
  <div className="page-heading"><div><span className="eyebrow">HoD portal · {user.name}</span><h1>Progress Intelligence</h1><p>Every complaint’s lifecycle in one view. See what’s moving and what’s stuck without calling maintenance.</p></div><div className="trk-head-actions"><SyncBadge sync={sync} syncedAt={data.syncedAt}/><button className="secondary" onClick={()=>setShowSla(!showSla)} aria-expanded={showSla}><Settings2 size={16}/>SLA rules</button></div></div>
  {showSla&&<SlaSettings onClose={()=>setShowSla(false)}/>}
  <div className="trk-stats seven">{tiles.map(x=><button key={x.label} className={`trk-stat as-button ${x.tone?'tone-'+x.tone:''}`} onClick={()=>setF({...f,status:x.status||'',only:x.only||''})} title="Filter the list below"><div className="trk-stat-head"><span>{x.label}</span><x.Icon size={16} aria-hidden/></div><strong>{x.value}</strong><small>{x.hint}</small></button>)}</div>
  {attention.length>0&&<section className="trk-panel trk-attention"><div className="trk-panel-head"><h3><TriangleAlert size={16}/> Needs attention</h3><span className="trk-muted">Longest overdue first</span></div><ul>{attention.map(t=><li key={t.id}><button onClick={()=>openTrack(t.id)}><span className="trk-id">{number(t.number)}</span><strong>{t.title}</strong><span>{t.delay.label}</span><span className="trk-chip tone-warning">{duration(t.delay.overdueMs)} overdue</span><span className="trk-muted">{t.delay.responsible}</span><ArrowRight size={14}/></button></li>)}</ul></section>}
  <Charts items={items} avg={data.averageResolution}/>
  <section className="trk-panel trk-monitor"><div className="trk-panel-head"><div><h2>Complaint progress monitor</h2><span className="trk-muted">{filtered.length} of {items.length} complaints</span></div></div>
   <div className="trk-filters">
    <label className="trk-search"><Search size={15}/><input aria-label="Search by complaint ID or title" placeholder="Complaint ID or title…" value={f.q} onChange={e=>set('q',e.target.value)}/></label>
    <select aria-label="Category" value={f.category} onChange={e=>set('category',e.target.value)}><option value="">All categories</option>{categories.map(c=><option key={c}>{c}</option>)}</select>
    <select aria-label="Status" value={f.status} onChange={e=>set('status',e.target.value)}><option value="">All statuses</option>{STATUS_ORDER.filter(s=>items.some(t=>t.status===s)).map(s=><option key={s}>{s}</option>)}</select>
    <select aria-label="Priority" value={f.priority} onChange={e=>set('priority',e.target.value)}><option value="">All priorities</option>{['Major','Minor'].map(s=><option key={s}>{s}</option>)}</select>
    <select aria-label="Technician" value={f.technician} onChange={e=>set('technician',e.target.value)}><option value="">All technicians</option>{technicians.map(s=><option key={s}>{s}</option>)}</select>
    <label className="trk-date">From<input type="date" value={f.from} max={f.to||undefined} onChange={e=>set('from',e.target.value)}/></label>
    <label className="trk-date">To<input type="date" value={f.to} min={f.from||undefined} onChange={e=>set('to',e.target.value)}/></label>
    <select aria-label="Progress health" value={f.only} onChange={e=>set('only',e.target.value)}><option value="">Any health</option><option value="delayed">Delayed only</option><option value="at_risk">At risk only</option><option value="completed">Completed only</option></select>
    <select aria-label="Sort" value={f.sort} onChange={e=>set('sort',e.target.value)}><option value="attention">Needs attention first</option><option value="newest">Newest first</option><option value="progress">Least progress first</option></select>
    <button className="trk-link" onClick={()=>setF({q:'',category:'',status:'',priority:'',from:'',to:'',technician:'',only:'',sort:'attention'})}>Clear</button>
   </div>
   {filtered.length?<div className="trk-table-wrap"><table className="trk-table"><thead><tr><th>Complaint</th><th>Current stage</th><th>Progress</th><th>Responsible</th><th>Health</th><th>In stage</th><th>Est. completion</th><th aria-label="Open"/></tr></thead><tbody>
    {filtered.map(t=><tr key={t.id} className={t.delay?.delayed?'is-delayed':''} onClick={()=>openTrack(t.id)}>
     <td><small className="trk-id">{number(t.number)} · {t.category}{t.priority&&<> · <span className={`trk-pri p-${t.priority.toLowerCase()}`}>{t.priority}</span></>}</small><strong>{t.title}</strong><small>{t.student_name} · {new Date(t.created_at).toLocaleDateString()}</small></td>
     <td>{t.current?<><span className="trk-stage-pill">{t.current.index}/{t.totalStages}</span> {t.current.title}<small>{t.status}</small></>:<span className="trk-muted">{t.status}</span>}</td>
     <td className="trk-col-progress"><ProgressBar value={t.percent} tone={toneFor(t)} thin/><small>{t.percent}%</small></td>
     <td>{t.current?.responsible||'—'}{t.technicians.length>0&&<small>{t.technicians.join(', ')}</small>}</td>
     <td><Health t={t}/>{t.delay?.delayed&&<small>{duration(t.delay.overdueMs)} over</small>}</td>
     <td className="num">{t.current?.startedAt?duration(n-Date.parse(t.current.startedAt)):'—'}</td>
     <td>{t.resolvedAt?<small>Resolved {new Date(t.resolvedAt).toLocaleDateString()}</small>:t.estimate?<>{new Date(t.estimate.date).toLocaleDateString()}<em className={`trk-kind k-${t.estimate.kind}`}>{t.estimate.kind==='committed'?'Committed':'Estimate'}</em></>:'—'}</td>
     <td><button className="trk-icon-btn" aria-label={`Open tracking for ${number(t.number)}`} onClick={e=>{e.stopPropagation();openTrack(t.id);}}><ArrowRight size={16}/></button></td>
    </tr>)}</tbody></table></div>:<div className="trk-empty"><ListFilter size={28}/><h3>No complaints match</h3><p>Change or clear the filters.</p></div>}
  </section>
 </div>;
}

// Charts — plain HTML/CSS marks, hover/focus tooltips, and a table view for each.
function ChartCard({title,sub,children,table}:{title:string;sub?:string;children:ReactNode;table:{head:string[];rows:(string|number)[][]}}){
 const [asTable,setAsTable]=useState(false);
 return <section className="trk-panel trk-chart"><div className="trk-panel-head"><div><h3>{title}</h3>{sub&&<span className="trk-muted">{sub}</span>}</div><button className="trk-link" onClick={()=>setAsTable(!asTable)}>{asTable?'Chart':'Table'}</button></div>
  {asTable?<table className="trk-table mini"><thead><tr>{table.head.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{table.rows.map((r,i)=><tr key={i}>{r.map((c,j)=><td key={j} className={j?'num':''}>{c}</td>)}</tr>)}</tbody></table>:children}</section>;
}
function BarList({rows,format=(v:number)=>String(v)}:{rows:{label:string;value:number;tip?:string}[];format?:(v:number)=>string}){
 const max=Math.max(1,...rows.map(r=>r.value));
 if(!rows.length)return <p className="trk-muted">No data yet.</p>;
 return <div className="trk-barlist">{rows.map(r=><div key={r.label} className="trk-barrow" tabIndex={0} data-tip={r.tip||`${r.label}: ${format(r.value)}`}><span className="lbl">{r.label}</span><span className="track"><span className="mark" style={{width:`${r.value/max*100}%`}}/></span><span className="val">{format(r.value)}</span></div>)}</div>;
}
function Charts({items,avg}:{items:any[];avg:any}){
 // Status distribution
 const statusRows=STATUS_ORDER.map(s=>({label:s,value:items.filter(t=>t.status===s).length})).filter(r=>r.value);
 // Monthly trend: last 6 months, submitted vs resolved
 const months:{key:string;label:string}[]=[];const d=new Date();d.setDate(1);for(let i=5;i>=0;i--){const m=new Date(d.getFullYear(),d.getMonth()-i,1);months.push({key:`${m.getFullYear()}-${String(m.getMonth()+1).padStart(2,'0')}`,label:m.toLocaleDateString(undefined,{month:'short'})});}
 const mk=(iso:string)=>{const x=new Date(iso);return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}`;};
 const trend=months.map(m=>({...m,submitted:items.filter(t=>mk(t.created_at)===m.key).length,resolved:items.filter(t=>t.resolvedAt&&mk(t.resolvedAt)===m.key).length}));
 const tmax=Math.max(1,...trend.flatMap(t=>[t.submitted,t.resolved]));
 // Resolution time by category
 const resolved=items.filter(t=>t.resolvedAt);const cats=[...new Set(resolved.map(t=>t.category))];
 const resRows=cats.map(c=>{const rs=resolved.filter(t=>t.category===c);const ms=rs.reduce((s,t)=>s+Date.parse(t.resolvedAt)-Date.parse(t.created_at),0)/rs.length;return {label:c,value:ms,n:rs.length};}).sort((a,b)=>b.value-a.value);
 // Category volume
 const catRows=[...new Set(items.map(t=>t.category))].map(c=>({label:c,value:items.filter(t=>t.category===c).length})).sort((a,b)=>b.value-a.value);
 // Pending vs completed
 const parts=[{label:'Awaiting review',value:items.filter(t=>['Pending HoD Review','Additional Information Requested'].includes(t.status)).length,cls:'s1'},{label:'In maintenance',value:items.filter(t=>!t.rejected&&!isDone(t)&&!['Pending HoD Review','Additional Information Requested'].includes(t.status)).length,cls:'s2'},{label:'Completed',value:items.filter(isDone).length,cls:'s3'},{label:'Rejected',value:items.filter(t=>t.rejected).length,cls:'s4'}];
 const total=parts.reduce((s,p)=>s+p.value,0)||1;
 return <div className="trk-charts">
  <ChartCard title="Pending vs completed" sub={`${items.length} complaints`} table={{head:['Group','Complaints','Share'],rows:parts.map(p=>[p.label,p.value,`${Math.round(p.value/total*100)}%`])}}>
   <div className="trk-seg" role="img" aria-label={parts.map(p=>`${p.label} ${p.value}`).join(', ')}>{parts.filter(p=>p.value).map(p=>{const pct=Math.round(p.value/total*100);return <span key={p.label} className={p.cls} style={{flexGrow:p.value}} tabIndex={0} data-tip={`${p.label}: ${p.value} (${pct}%)`}>{pct>=12&&`${pct}%`}</span>;})}</div>
   <ul className="trk-legend">{parts.map(p=><li key={p.label}><i className={p.cls}/>{p.label}<b>{p.value}</b></li>)}</ul>
  </ChartCard>
  <ChartCard title="Monthly resolution trend" sub="Submitted vs resolved, last 6 months" table={{head:['Month','Submitted','Resolved'],rows:trend.map(t=>[t.label,t.submitted,t.resolved])}}>
   <div className="trk-columns">{trend.map(t=><div key={t.key} className="grp"><div className="bars"><span className="col s1" style={{height:`${t.submitted/tmax*100}%`}} tabIndex={0} data-tip={`${t.label}: ${t.submitted} submitted`}/><span className="col s2" style={{height:`${t.resolved/tmax*100}%`}} tabIndex={0} data-tip={`${t.label}: ${t.resolved} resolved`}/></div><small>{t.label}</small></div>)}</div>
   <ul className="trk-legend"><li><i className="s1"/>Submitted</li><li><i className="s2"/>Resolved</li></ul>
  </ChartCard>
  <ChartCard title="Average resolution time" sub={avg?.ms?`${duration(avg.ms)} overall · ${avg.sample} resolved`:`Needs 3+ resolved complaints (${avg?.sample||0} so far)`} table={{head:['Category','Average','Resolved'],rows:resRows.map(r=>[r.label,duration(r.value),r.n])}}>
   <BarList rows={resRows.map(r=>({label:r.label,value:r.value,tip:`${r.label}: ${duration(r.value)} average over ${r.n} complaint${r.n>1?'s':''}${r.n<3?' (indicative)':''}`}))} format={duration}/>
  </ChartCard>
  <ChartCard title="Complaints by category" table={{head:['Category','Complaints'],rows:catRows.map(r=>[r.label,r.value])}}><BarList rows={catRows}/></ChartCard>
  <ChartCard title="Status distribution" sub="Current workflow status" table={{head:['Status','Complaints'],rows:statusRows.map(r=>[r.label,r.value])}}><BarList rows={statusRows}/></ChartCard>
 </div>;
}

function SlaSettings({onClose}:{onClose:()=>void}){
 const [rules,setRules]=useState<any[]|null>(null);const [draft,setDraft]=useState<Record<string,string>>({});const [msg,setMsg]=useState('');const [busy,setBusy]=useState(false);
 const load=()=>api('/sla').then(r=>{setRules(r);setDraft(Object.fromEntries(r.map((x:any)=>[x.key,String(x.hours)])));}).catch(e=>setMsg(e.message));
 useEffect(()=>{load();},[]);
 return <section className="trk-panel trk-sla"><div className="trk-panel-head"><div><h3>SLA rules</h3><span className="trk-muted">A complaint counts as delayed only when it stays in its current stage longer than these limits. Values are in hours, for your department.</span></div><button className="trk-icon-btn" aria-label="Close SLA rules" onClick={onClose}><X size={16}/></button></div>
  {!rules?<Loading>Loading SLA rules…</Loading>:<form onSubmit={async e=>{e.preventDefault();setBusy(true);setMsg('');try{await api('/sla',{method:'PUT',body:JSON.stringify({rules:Object.fromEntries(Object.entries(draft).map(([k,v])=>[k,Number(v)]))})});setMsg('SLA rules saved. Delay status updates immediately.');await load();}catch(err:any){setMsg(err.message);}finally{setBusy(false);}}}>
   <div className="trk-sla-grid">{rules.map(r=><label key={r.key} className="trk-sla-row"><span><strong>{r.label}</strong><small>{r.description} Responsible: {r.responsible}.</small>{r.updatedAt&&<small>Changed by {r.updatedBy} · {when(r.updatedAt)}</small>}</span><span className="trk-sla-input"><input type="number" min={0.5} max={2160} step={0.5} required value={draft[r.key]??''} onChange={e=>setDraft({...draft,[r.key]:e.target.value})}/>h{Number(draft[r.key])!==r.defaultHours&&<button type="button" className="trk-link" onClick={()=>setDraft({...draft,[r.key]:String(r.defaultHours)})}>Default {r.defaultHours}h</button>}</span></label>)}</div>
   <div className="trk-sla-foot">{msg&&<span className="trk-muted">{msg}</span>}<button className="primary" disabled={busy}>{busy?'Saving…':'Save SLA rules'}</button></div>
  </form>}
 </section>;
}
