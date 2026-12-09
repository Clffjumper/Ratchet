import {useEffect,useState} from 'react';
import {Box,CheckCircle2,PlusCircle,RotateCcw,Trash2} from 'lucide-react';
import {api,post,date,number} from './api';

export type CubeRemoval={id:string;kind:'shared'|'complaint';twinId:string;room:string;building:string;floor:string;point:{x:number;y:number;z:number};text:string;reason:string;removedAt:string;removedBy:string;
 response:'fixed'|'not_fixed'|null;responseComment:string;respondedAt:string|null;reopened:boolean;complaintId:string|null;complaintNumber:number|null;complaintTitle:string|null;complaintStatus:string|null;canReopen:boolean;studentName?:string;asked:boolean};
export type RaisePrefill={twinId:string;point:{x:number;y:number;z:number};description:string};
type Action=(fn:()=>Promise<any>,message?:string)=>Promise<boolean>;

/** Maintenance Head control: remove a cube now, with an optional reason the student will see. */
export function RemoveCubeForm({onRemove,what='cube'}:{onRemove:(reason:string)=>Promise<boolean>;what?:string}){
 const [open,setOpen]=useState(false);const [reason,setReason]=useState('');const [busy,setBusy]=useState(false);
 if(!open)return <button type="button" className="secondary cube-remove-btn" onClick={()=>setOpen(true)}><Trash2 size={16}/>Remove {what}</button>;
 return <div className="cube-remove">
  <label className="field"><span>Reason (optional, shown to the student)</span><textarea rows={2} maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)} placeholder="e.g. Fan replaced and tested." autoFocus/></label>
  <p className="hint">The cube disappears for everyone straight away. The student who placed it is asked whether the issue is fixed. If they say no, the cube comes back.</p>
  <div className="form-actions"><button type="button" className="secondary" disabled={busy} onClick={()=>{setOpen(false);setReason('');}}>Cancel</button>
   <button type="button" className="danger" disabled={busy} onClick={async()=>{setBusy(true);try{if(await onRemove(reason.trim())){setOpen(false);setReason('');}}finally{setBusy(false);}}}><Trash2 size={16}/>{busy?'Removing…':`Remove ${what}`}</button></div>
 </div>;
}

/** Student inbox (top of the notification panel): answer "Is the issue fixed?" for each removed cube. */
export function RemovalInbox({items,action,onRaise,openComplaint}:{items:CubeRemoval[];action:Action;onRaise:(p:RaisePrefill)=>void;openComplaint:(id:string)=>void}){
 const pending=items.filter(r=>!r.response);
 const followUps=items.filter(r=>r.response==='not_fixed'&&r.kind==='shared').slice(0,3);
 if(!pending.length&&!followUps.length)return null;
 return <section className="cube-inbox" aria-label="Removed Energon cubes">
  {pending.length>0&&<h3>Action needed <span className="nav-count">{pending.length}</span></h3>}
  {pending.map(r=><RemovalQuestion key={r.id} r={r} action={action}/>)}
  {followUps.length>0&&<><h3>Raise again</h3>{followUps.map(r=><article key={r.id} className="cube-ask answered"><div className="cube-ask-head"><Box size={16}/><strong>{r.room}</strong><small>{date(r.respondedAt||r.removedAt)}</small></div>
   <p>You said the issue is still there, so the cube was put back. Raise a complaint so maintenance can fix it properly.</p><blockquote>{r.text}</blockquote>
   <button className="primary" onClick={()=>onRaise({twinId:r.twinId,point:r.point,description:r.text})}><PlusCircle size={16}/>Raise a new complaint</button></article>)}</>}
  {items.some(r=>r.reopened)&&<p className="hint">{items.filter(r=>r.reopened).slice(0,2).map(r=><button key={r.id} className="text-button" onClick={()=>r.complaintId&&openComplaint(r.complaintId)}>{number(r.complaintNumber!)} reopened for HoD review →</button>)}</p>}
 </section>;
}
function RemovalQuestion({r,action}:{r:CubeRemoval;action:Action}){
 const [step,setStep]=useState<'ask'|'no'>('ask');const [comment,setComment]=useState('');const [busy,setBusy]=useState(false);
 const send=async(fixed:boolean,reopen=false)=>{setBusy(true);try{await action(()=>post(`/cube-removals/${r.id}/respond`,{fixed,comment:comment.trim(),reopen}),fixed?(r.kind==='complaint'?'Thanks! Your complaint is now closed.':'Thanks! Marked as fixed.'):reopen?'Complaint reopened for HoD review. The cube is back.':'Thanks. Maintenance has been told and the cube is back.');}finally{setBusy(false);}};
 return <article className="cube-ask">
  <div className="cube-ask-head"><Box size={16}/><strong>{r.room}</strong><small>{date(r.removedAt)}</small></div>
  <p>{r.removedBy} (Maintenance) removed your Energon cube{r.kind==='complaint'&&r.complaintNumber?` on ${number(r.complaintNumber)}`:''}.{r.reason&&<> Reason: “{r.reason}”</>}</p>
  <blockquote>{r.text}</blockquote>
  {step==='ask'?<><p className="cube-q">Is the issue fixed?</p><div className="cube-yesno">
   <button className="primary" disabled={busy} onClick={()=>send(true)}><CheckCircle2 size={16}/>Yes, it’s fixed</button>
   <button className="secondary" disabled={busy} onClick={()=>setStep('no')}><RotateCcw size={16}/>No, still a problem</button></div>
   {r.kind==='complaint'&&r.complaintNumber&&r.complaintStatus!=='Closed'&&<p className="hint">“Yes” closes {number(r.complaintNumber)}. It moves to Closed complaints.</p>}</>
  :<div className="cube-no">
   <label className="field"><span>{r.canReopen?'What is still wrong? (needed to reopen)':'What is still wrong? (optional)'}</span><textarea rows={2} maxLength={3000} value={comment} onChange={e=>setComment(e.target.value)} autoFocus/></label>
   {r.canReopen?<><button className="primary" disabled={busy||!comment.trim()} onClick={()=>send(false,true)}><RotateCcw size={16}/>Reopen my complaint</button>
     <button className="text-button" disabled={busy} onClick={()=>send(false)}>Don’t reopen, just tell maintenance</button><p className="hint">Reopened complaints go to your HoD for review first.</p></>
    :<><button className="primary" disabled={busy} onClick={()=>send(false)}>Send</button><p className="hint">{r.kind==='shared'?'The cube comes back, and you can then raise a complaint with the same room and spot.':'Your complaint is still open. The cube comes back and maintenance is told.'}</p></>}
   <button className="text-button" disabled={busy} onClick={()=>{setStep('ask');setComment('');}}>Back</button>
  </div>}
 </article>;
}

/** Staff view in the Digital Twin section: recent removals in this room and how students answered. */
export function RemovalHistory({twinId,tick}:{twinId:string;tick:number}){
 const [items,setItems]=useState<CubeRemoval[]>([]);
 useEffect(()=>{let live=true;api<CubeRemoval[]>('/cube-removals').then(list=>{if(live)setItems(list.filter(r=>r.twinId===twinId).slice(0,10));}).catch(()=>{});return ()=>{live=false;};},[twinId,tick]);
 if(!items.length)return null;
 const status=(r:CubeRemoval)=>!r.asked?['Removed (placed by staff)','neutral']:!r.response?['Waiting for the student','pending']:r.response==='fixed'?['Student: fixed','fixed']:[r.reopened?'Student: not fixed. Complaint reopened':'Student: not fixed. Cube restored','notfixed'];
 return <section className="cube-history"><h3>Removed cubes in this room</h3><ul>{items.map(r=>{const [label,tone]=status(r);return <li key={r.id}><span className={`cube-chip ${tone}`}>{label}</span><strong>{r.kind==='complaint'&&r.complaintNumber?`${number(r.complaintNumber)} · `:''}{r.text}</strong>
  <small>Removed by {r.removedBy} · {date(r.removedAt)}{r.studentName?` · placed by ${r.studentName}`:''}{r.reason?` · “${r.reason}”`:''}</small>{r.responseComment&&<small>Student: “{r.responseComment}”</small>}</li>;})}</ul></section>;
}
