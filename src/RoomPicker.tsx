import {lazy,Suspense,useEffect,useId,useMemo,useRef,useState} from 'react';
import {Box,CheckCircle2,ChevronDown,MapPin,Move,Pencil,Plus,Search,Trash2,X} from 'lucide-react';
import {api,date} from './api';
import type {TwinMarker} from './RoomViewer';
import {RemoveCubeForm} from './CubeRemovals';
const RoomViewer=lazy(()=>import('./RoomViewer'));
export type Room={id:string;room:string;description:string;updated_at:string};
export type Point={x:number;y:number;z:number};
/** One Energon cube marked on the complaint form. */
export type Spot={point:Point;note:string;confirmed:boolean};
/** One marked spot as stored on a complaint. */
export type SavedSpot={id:string;position:number;x:number;y:number;z:number;note:string;removed_at:string|null};
/** Keep in step with MAX_SPOTS in server/app.ts. */
export const MAX_SPOTS=10;
const roomLabel=(r:Room)=>r.room;
const noop=()=>{};

/** Searchable dropdown (ARIA combobox): type to filter, arrow keys + Enter to choose, Esc to close. */
function RoomCombobox({rooms,value,onSelect,invalid,inputId}:{rooms:Room[];value:string;onSelect:(room:Room|null)=>void;invalid:boolean;inputId:string}){
 const [query,setQuery]=useState('');const [open,setOpen]=useState(false);const [active,setActive]=useState(0);
 const root=useRef<HTMLDivElement>(null);const listId=useId();const selected=rooms.find(r=>r.id===value);
 const results=useMemo(()=>{const tokens=query.toLowerCase().split(/\s+/).filter(Boolean);return rooms.filter(r=>{const hay=`${r.room} ${r.description}`.toLowerCase();return tokens.every(t=>hay.includes(t));});},[rooms,query]);
 useEffect(()=>{setActive(0);},[query,open]);
 useEffect(()=>{if(open)document.getElementById(`${listId}-${active}`)?.scrollIntoView({block:'nearest'});},[active,open,listId]);
 useEffect(()=>{if(!open)return;const away=(e:PointerEvent)=>{if(!root.current?.contains(e.target as Node)){setOpen(false);setQuery('');}};document.addEventListener('pointerdown',away);return ()=>document.removeEventListener('pointerdown',away);},[open]);
 function choose(room:Room){onSelect(room);setOpen(false);setQuery('');}
 function onKey(e:React.KeyboardEvent){
  if(e.key==='Enter'){e.preventDefault();if(open&&results[active])choose(results[active]);else setOpen(true);return;} // never submit the form from here
  if(e.key==='ArrowDown'){e.preventDefault();if(!open)setOpen(true);else setActive(i=>Math.min(i+1,results.length-1));}
  else if(e.key==='ArrowUp'){e.preventDefault();if(open)setActive(i=>Math.max(i-1,0));}
  else if(e.key==='Home'&&open){e.preventDefault();setActive(0);}
  else if(e.key==='End'&&open){e.preventDefault();setActive(Math.max(results.length-1,0));}
  else if(e.key==='Escape'&&open){e.preventDefault();setOpen(false);setQuery('');}
  else if(e.key==='Tab'){setOpen(false);setQuery('');}
 }
 return <div className="room-combo" ref={root}>
  <div className={`room-combo-box ${invalid?'invalid':''}`}>
   <Search size={16} aria-hidden/>
   <input id={inputId} role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list" aria-invalid={invalid||undefined} aria-activedescendant={open&&results[active]?`${listId}-${active}`:undefined} autoComplete="off" spellCheck={false}
    placeholder={selected?roomLabel(selected):'Search or choose a room…'} value={open?query:(selected?roomLabel(selected):'')}
    onFocus={()=>setOpen(true)} onClick={()=>setOpen(true)} onChange={e=>{setQuery(e.target.value);setOpen(true);}} onKeyDown={onKey}/>
   {selected&&<button type="button" className="room-combo-icon" aria-label="Clear selected room" onClick={()=>{onSelect(null);setQuery('');document.getElementById(inputId)?.focus();}}><X size={15}/></button>}
   <button type="button" className="room-combo-icon" tabIndex={-1} aria-label={open?'Close room list':'Open room list'} onClick={()=>{setOpen(!open);if(!open)document.getElementById(inputId)?.focus();}}><ChevronDown size={16} className={open?'flip':''}/></button>
  </div>
  {open&&<ul id={listId} role="listbox" aria-label="Rooms" className="room-combo-list">
   {results.length?results.map((r,i)=><li key={r.id} id={`${listId}-${i}`} role="option" aria-selected={r.id===value} className={`${i===active?'active':''} ${r.id===value?'chosen':''}`} onPointerDown={e=>e.preventDefault()} onClick={()=>choose(r)} onMouseMove={()=>setActive(i)}><strong>{r.room}</strong>{r.description&&<small>{r.description}</small>}</li>)
   :<li className="room-combo-empty" role="presentation">No room matches “{query}”.</li>}
  </ul>}
  <span className="room-sr" aria-live="polite">{open?`${results.length} room${results.length===1?'':'s'} available`:''}</span>
 </div>;
}

type Draft=Spot&{key:number};

/**
 * Room + exact-spot picker for the New complaint form: choose a room from the Digital Twins (searchable), then
 * optionally place one or more Energon cubes on the exact spots, each with its own description and confirmation.
 * If no room models exist (or they can't be loaded) it falls back to the original free-text room field.
 */
export function ComplaintRoomField({onChange,onAvailability,error,inputId,initial,spotError='',needDepartment=false}:{needDepartment?:boolean;spotError?:string;onChange:(room:Room|null,spots:Spot[])=>void;onAvailability:(hasRooms:boolean)=>void;error:string;inputId:string;initial?:{twinId:string;point:Point;note?:string}}){
 const [rooms,setRooms]=useState<Room[]|null>(null);const [loadError,setLoadError]=useState('');const [roomId,setRoomId]=useState('');
 const [markers,setMarkers]=useState<TwinMarker[]>([]);const [looking,setLooking]=useState<TwinMarker|null>(null);
 const [spots,setSpots]=useState<Draft[]>([]);
 // Placement: "new" adds a cube, a number moves that cube, null is not placing.
 const [placing,setPlacing]=useState<'new'|number|null>(null);
 const [focusKey,setFocusKey]=useState<number|null>(null);
 const nextKey=useRef(1);
 // Maintenance Heads belong to no department, so they always name the department the complaint is for.
 const [departments,setDepartments]=useState<{id:string;name:string}[]>([]);
 useEffect(()=>{if(needDepartment)api<{id:string;name:string}[]>('/departments').then(setDepartments).catch(()=>{});},[needDepartment]);
 const room=rooms?.find(r=>r.id===roomId)||null;
 function update(next:Draft[],r:Room|null=room){setSpots(next);onChange(r,next.map(({point,note,confirmed})=>({point,note,confirmed})));}
 useEffect(()=>{let alive=true;api<Room[]>('/twins').then(list=>{if(!alive)return;setRooms(list);onAvailability(list.length>0);
  // Raising a complaint again: start on the same room, spot and note as the removed cube.
  const start=initial&&list.find(r=>r.id===initial.twinId);if(start){const key=nextKey.current++;setRoomId(start.id);update([{key,point:initial!.point,note:initial!.note||'',confirmed:false}],start);}}).catch(e=>{if(!alive)return;setRooms([]);setLoadError(e.message);onAvailability(false);});return ()=>{alive=false;};},[]); // eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{setMarkers([]);setLooking(null);if(!roomId)return;let alive=true;api<TwinMarker[]>(`/twins/${roomId}/markers`).then(list=>{if(alive&&Array.isArray(list))setMarkers(list);}).catch(()=>{});return ()=>{alive=false;};},[roomId]);
 // Bring a newly placed (or reopened) cube's description box into view.
 useEffect(()=>{if(focusKey!==null)document.getElementById(`spot-note-${focusKey}`)?.scrollIntoView({behavior:'smooth',block:'center'});},[focusKey]);
 function pickRoom(next:Room|null){setRoomId(next?.id||'');setPlacing(null);setLooking(null);setFocusKey(null);update([],next);}
 // Placing or moving a cube always needs a fresh confirmation.
 function place(p:Point){
  setLooking(null);
  if(typeof placing==='number'){update(spots.map(s=>s.key===placing?{...s,point:p,confirmed:false}:s));setFocusKey(placing);}
  else if(spots.length<MAX_SPOTS){const key=nextKey.current++;update([...spots,{key,point:p,note:'',confirmed:false}]);setFocusKey(key);}
  setPlacing(null);
 }
 const patch=(key:number,change:Partial<Spot>)=>update(spots.map(s=>s.key===key?{...s,...change}:s));
 if(!rooms)return <div className="field"><span>Room</span><div className="loading">Loading rooms…</div></div>;
 const department=needDepartment&&<label className="field"><span>Department</span><select name="department" required defaultValue=""><option value="" disabled>Choose the department…</option>{departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>;
 if(!rooms.length)return <>{department}
  <label className="field"><span>Room / exact location</span><input name="room" required maxLength={200} placeholder="e.g. Classroom 204"/>
  <small className="hint">{loadError?`Room models couldn’t be loaded (${loadError}). `:'No room models have been uploaded yet. '}Enter the room by name.</small></label></>;
 const yours:TwinMarker[]=spots.map((s,i)=>({id:`your-spot-${s.key}`,...s.point,error:`Your cube ${i+1}${s.note.trim()?`: ${s.note.trim()}`:''}`,created_at:'',author:'You'}));
 const full=spots.length>=MAX_SPOTS;const moving=typeof placing==='number'?spots.findIndex(s=>s.key===placing)+1:0;
 return <div className="room-field">
  <div className="field"><label htmlFor={inputId} className="room-label">Room <em className="req">required</em></label>
   <RoomCombobox rooms={rooms} value={roomId} onSelect={pickRoom} invalid={!!error} inputId={inputId}/>
   {error&&<p className="error" role="alert">{error}</p>}
   <small className="hint">{rooms.length} room{rooms.length===1?'':'s'} available. Search by room name.</small></div>
  {department}
  {room&&<div className="room-twin">
   <div className="twin-marker-actions"><div><strong><MapPin size={17}/> Show us the exact spots</strong><span>{spots.length?`${spots.length} of ${MAX_SPOTS} cubes marked`:'Optional'}</span></div>
    <div className="room-twin-buttons">
     <button type="button" className={placing==='new'?'primary':'secondary'} disabled={full&&placing!=='new'} onClick={()=>{setLooking(null);setPlacing(p=>p==='new'?null:'new');}}>{placing==='new'?<><X size={17}/>Cancel placement</>:spots.length?<><Plus size={17}/>Add another cube</>:<><Box size={17}/>Place Energon cube</>}</button></div></div>
   {placing!==null&&<p className="twin-instruction" role="status">{moving?`Click the new spot for cube ${moving}.`:'Click the exact spot in the room where the problem is.'}{moving>0&&<> <button type="button" className="link-button" onClick={()=>setPlacing(null)}>Cancel</button></>}</p>}
   {full&&placing===null&&<p className="hint">You have marked the most cubes one complaint can hold ({MAX_SPOTS}).</p>}
   <Suspense fallback={<div className="loading">Opening 3D viewer…</div>}>
    <RoomViewer key={room.id+room.updated_at} url={'/api/twins/'+room.id+'/model?v='+encodeURIComponent(room.updated_at)} name={room.room} markers={[...markers,...yours]} placementMode={placing!==null} onPlace={place}
     onSelectMarker={m=>{if(m.id.startsWith('your-spot-')){setLooking(null);const key=Number(m.id.slice(10));document.getElementById(`spot-card-${key}`)?.scrollIntoView({behavior:'smooth',block:'center'});}else setLooking(m);}}/>
   </Suspense>
   {looking&&<section className="issue-marker-detail"><div><Box size={18}/><div><strong>Already reported at this spot</strong><small>Added by {looking.author} · {date(looking.created_at)}</small></div></div><p>{looking.error}</p></section>}
   {spots.length>0&&<div className="spot-list">{spots.map((s,i)=><div key={s.key} id={`spot-card-${s.key}`} className={s.confirmed?'spot-confirmed':`issue-marker-editor spot-note ${spotError?'invalid':''}`}>
    <div className="spot-head">{s.confirmed?<CheckCircle2 size={18}/>:<MapPin size={18}/>}<h3>Cube {i+1}{s.confirmed?' · confirmed':''}</h3>
     <div className="spot-tools">
      <button type="button" className="secondary small" onClick={()=>{setLooking(null);setPlacing(p=>p===s.key?null:s.key);}}><Move size={14}/>{placing===s.key?'Cancel move':'Move'}</button>
      <button type="button" className="secondary small" aria-label={`Remove cube ${i+1}`} onClick={()=>{if(placing===s.key)setPlacing(null);update(spots.filter(x=>x.key!==s.key));}}><Trash2 size={14}/>Remove</button></div></div>
    {s.confirmed?<><p className="pre-wrap">{s.note.trim()||'No description added.'}</p>
     <div className="spot-note-actions"><button key="edit" type="button" className="secondary small" onClick={()=>{patch(s.key,{confirmed:false});setFocusKey(s.key);}}><Pencil size={14}/>Edit</button></div></>
    :<><label className="field"><span>What is wrong here? <em className="req">optional</em></span><textarea id={`spot-note-${s.key}`} rows={2} maxLength={2000} value={s.note} autoFocus={focusKey===s.key}
      onChange={e=>patch(s.key,{note:e.target.value})} placeholder="e.g. The fan above the third bench makes a grinding noise."/></label>
     <div className="spot-note-actions"><button key="confirm" type="button" className="primary" onClick={()=>{patch(s.key,{confirmed:true});setFocusKey(null);}}><CheckCircle2 size={16}/>Confirm cube {i+1}</button></div></>}
   </div>)}</div>}
   {spotError&&<p className="error" role="alert">{spotError}</p>}
   <p className="hint">{spots.length?'Your marked spots are saved with this complaint and shown only to people who can see it.':'Placing cubes helps the technician find the problem faster. You can skip this.'}</p>
  </div>}
 </div>;
}

/** Read-only room view on a complaint page, showing every spot the complainant marked. */
export function ComplaintLocation({twinId,spots,room,title,onRemove}:{twinId:string;spots:SavedSpot[];room:string;title:string;onRemove?:(spotId:string,reason:string)=>Promise<boolean>}){
 const showing=spots.filter(s=>!s.removed_at);
 const markers:TwinMarker[]=showing.map(s=>({id:'complaint-spot-'+s.id,x:s.x,y:s.y,z:s.z,error:`Spot ${s.position}: ${s.note||title}`,created_at:'',author:''}));
 const first=showing[0];
 return <section className="card form-card"><div className="section-title"><h2><MapPin size={18}/> Marked location{spots.length>1?'s':''}</h2><span className="badge neutral">{room}</span></div>
  {showing.length?<><p className="muted">The exact spot{spots.length>1?'s':''} the complainant marked in this room’s Digital Twin. Drag to look around; “Reset view” shows the whole room.</p>
   <Suspense fallback={<div className="loading">Opening 3D viewer…</div>}><RoomViewer key={twinId+showing.map(s=>s.id).join()} url={'/api/twins/'+twinId+'/model'} name={room} markers={markers} placementMode={false} onPlace={noop} onSelectMarker={noop} focus={first&&{x:first.x,y:first.y,z:first.z}}/></Suspense></>
  :<p className="info-note">Maintenance removed {spots.length>1?'every marked spot':'this marked spot'}. If the complainant says an issue isn’t fixed, its spot comes back here.</p>}
  <div className="spot-list">{spots.map(s=><div key={s.id} className="spot-note-text"><MapPin size={15}/><div><strong>Spot {s.position}{s.removed_at?` · removed ${date(s.removed_at)}`:''}</strong><p className="pre-wrap">{s.note||'No description added.'}</p>
   {onRemove&&!s.removed_at&&<RemoveCubeForm what={spots.length>1?`spot ${s.position}`:'marked spot'} onRemove={reason=>onRemove(s.id,reason)}/>}</div></div>)}</div></section>;
}
