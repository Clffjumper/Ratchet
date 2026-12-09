export const categories=['Electrical','Plumbing','Carpentry','Civil Maintenance','Civil / Structural','Furniture','IT / Networking','Cleaning / Sanitation','Mechanical','Other'];
export type Annotation={id:string;kind:'pointer'|'arrow'|'circle';x:number;y:number;x2?:number;y2?:number;note:string};
export type UploadImage={file:File;url:string;annotations:Annotation[]};
/** `role` is the portal in use; `portals` lists every portal this account may switch to. */
export type User={id:string;name:string;email:string;role:string;department_id:string;identification:string;username?:string|null;accountRole?:string;portals?:string[]};
let csrf='';let sessionUser='';
/** Remember the security token and who it belongs to (so a changed sign-in can be recognised later). */
export function setCsrf(value:string,userId=''){csrf=value;sessionUser=value?userId||sessionUser:'';}
export const currentUserId=()=>sessionUser;
const send=(url:string,options:RequestInit)=>fetch('/api'+url,{...options,headers:{...(options.body instanceof FormData?{}:{'Content-Type':'application/json'}),'X-CSRF-Token':csrf,...options.headers}});
export async function api<T=any>(url:string,options:RequestInit={}):Promise<T>{
 let response=await send(url,options);
 let result=await response.json().catch(()=>({}));
 // "Invalid security token": the sign-in in this browser changed behind this tab (for example someone signed in as another user in a
 // second tab on the same address). Find out who is signed in now. The same person: refresh the token and retry once. Someone else:
 // never act as them silently; switch this tab to that account and ask the user to repeat the action.
 if(response.status===403&&/security token/i.test(result.error||'')&&!url.startsWith('/auth/')){
  const me=await fetch('/api/auth/me').then(r=>r.ok?r.json():null).catch(()=>null);
  if(me&&me.user.id===sessionUser){csrf=me.csrf;response=await send(url,options);result=await response.json().catch(()=>({}));}
  else{window.dispatchEvent(new CustomEvent('ratchet:session-changed',{detail:me}));throw new Error(me?`You are now signed in as ${me.user.name} in this browser, so nothing was sent. Please repeat what you were doing.`:'Your session has ended. Please sign in again.');}
 }
 // A 401 on a normal request means the session ended (expired, signed out elsewhere, or the account was disabled): tell the app so it can return to the login page.
 if(response.status===401&&!['/auth/login','/auth/logout','/auth/me'].includes(url))window.dispatchEvent(new Event('ratchet:session-ended'));
 if(!response.ok)throw new Error(result.error||'Request failed.');return result;
}
export const post=(url:string,body:any={})=>api(url,{method:'POST',body:body instanceof FormData?body:JSON.stringify(body)});
export function formData(fields:Record<string,any>,images:UploadImage[]=[]){const data=new FormData();for(const [key,value] of Object.entries(fields))data.append(key,typeof value==='string'?value:JSON.stringify(value));for(const image of images)data.append('files',image.file);data.append('annotations',JSON.stringify(images.map(i=>i.annotations)));return data;}
export const date=(value:string)=>new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
export const number=(n:number)=>`CMP-${String(n).padStart(4,'0')}`;
/** Tag text for a complaint that was raised by a HoD or a Maintenance Head (from their Complainant portal); empty for ordinary complaints. */
export const raisedBy=(role?:string)=>role==='HOD'?'Raised by HoD':role==='MAINTENANCE_HEAD'?'Raised by Maintenance Head':'';
