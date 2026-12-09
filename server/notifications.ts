import type { Response } from 'express';
import {all,one,run,id,now} from './db.js';
const clients=new Map<string,Set<Response>>();
export function subscribe(uid:string,res:Response){if(!clients.has(uid))clients.set(uid,new Set());clients.get(uid)!.add(res);res.on('close',()=>{clients.get(uid)?.delete(res);if(!clients.get(uid)?.size)clients.delete(uid);});}
/** Pushes a live change. `message` lets open portals show a toast without another request. */
export function emit(uid:string,cid:string,message=''){const number=cid?one('SELECT number FROM complaints WHERE id=?',cid)?.number??null:null;for(const res of clients.get(uid)||[])res.write(`event: change\ndata: ${JSON.stringify({complaintId:cid,number,message,at:now()})}\n\n`);}
export function recipients(cid:string):string[]{const c=one('SELECT * FROM complaints WHERE id=?',cid);return all(`SELECT DISTINCT id FROM users WHERE id=? OR (role='HOD' AND department_id=?) OR (role='MAINTENANCE_HEAD' AND EXISTS(SELECT 1 FROM hod_decisions WHERE complaint_id=? AND decision='approve'))`,c.student_id,c.department_id,cid).map(x=>x.id);}
export function notify(cid:string,message:string,urgent=false){const targets=new Set(recipients(cid));if(urgent){for(const u of all("SELECT id FROM users WHERE role='MAINTENANCE_HEAD' AND active=1"))targets.add(u.id);}
 notifyUsers(cid,[...targets],message);}
/** Notifies only the given users (e.g. an SLA alert for the responsible role). Every recipient's open portals refresh. */
export function notifyUsers(cid:string,userIds:string[],message:string){
 const targets=new Set(userIds);for(const uid of targets)run('INSERT INTO notifications VALUES(?,?,?,?,NULL,?)',id(),uid,cid,message,now());
 for(const uid of new Set([...targets,...recipients(cid)]))emit(uid,cid,targets.has(uid)?message:'');
}
export function disconnect(uid:string){for(const response of clients.get(uid)||[])response.end();clients.delete(uid);}
