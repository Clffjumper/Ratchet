import { randomBytes,scryptSync,timingSafeEqual,createHash } from 'node:crypto';
import type {Request,Response,NextFunction} from 'express';
import { one,run } from './db.js';
/** `role` is the portal this session is using; `accountRole` is what the account is. */
export type User={id:string;name:string;email:string;role:string;department_id:string;identification:string;username?:string|null;accountRole?:string;portals?:string[];isAdmin?:boolean};
/** Maintenance Heads belong to no department: they see every department's approved complaints, rooms and technicians. */
export const isMaintenance=(u:User)=>(u.accountRole||u.role)==='MAINTENANCE_HEAD';
declare global {namespace Express {interface Request {user:User;csrf:string;sessionToken:string;}}}
export function hashPassword(password:string){const salt=randomBytes(16).toString('hex');return salt+':'+scryptSync(password,salt,64).toString('hex');}
export function verifyPassword(password:string,stored:string){const [salt,hash]=stored.split(':');const derived=scryptSync(password,salt,64);return timingSafeEqual(derived,Buffer.from(hash,'hex'));}
export const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
export const portalRoles=['STUDENT','HOD','MAINTENANCE_HEAD'];
/** Portals each account role may use: HoDs and Maintenance Heads can also act as complainants. */
export function portalsFor(accountRole:string){return accountRole==='HOD'?['HOD','STUDENT']:accountRole==='MAINTENANCE_HEAD'?['MAINTENANCE_HEAD','STUDENT']:accountRole==='STUDENT'?['STUDENT']:[];}
/**
 * Browsers share cookies between ports, so each local dev port (5173–5176) gets its own session cookie. Every port shows the same
 * login page and any account can sign in on any of them; the ports just let several people (for example a complainant, an HoD and a
 * Maintenance Head) stay signed in side by side in one browser. Any other address (such as the production port 4000) uses one cookie.
 * The active portal is stored per session (session_portals).
 */
export function sessionCookie(req?:Request){const port=/^(?:localhost|127\.0\.0\.1):(517[3-6])$/.exec(req?.headers.host||'')?.[1];return port?`campus_session_${port}`:'campus_session';}

export function session(req:Request,res:Response,next:NextFunction){
 const name=sessionCookie(req);const token=req.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='))?.slice(name.length+1);
 if(!token)return res.status(401).json({error:'Please sign in.'});
 const row=one('SELECT u.*,s.csrf,p.portal AS active_portal FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN session_portals p ON p.token_hash=s.token_hash WHERE s.token_hash=? AND s.expires>? AND u.active=1',digest(token),Date.now());
 if(!row||!portalRoles.includes(row.role))return res.status(401).json({error:'Your session expired. Please sign in.'});
 const {password_hash,phone,csrf,active_portal,is_admin,...account}=row;const portals=portalsFor(account.role);
 // Every permission check uses req.user.role, so it is set to the portal in use (never one the account isn't allowed).
 req.user={...account,role:portals.includes(active_portal)?active_portal:account.role,accountRole:account.role,portals,isAdmin:account.role==='HOD'&&!!is_admin};req.csrf=csrf;req.sessionToken=token;
 if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.headers['x-csrf-token']!==row.csrf)return res.status(403).json({error:'Invalid security token. Reload and try again.'});
 next();
}
export function createSession(userId:string,res:Response,cookieName='campus_session'){const token=randomBytes(32).toString('hex');const csrf=randomBytes(24).toString('hex');run('DELETE FROM sessions WHERE expires<?',Date.now());run('INSERT INTO sessions VALUES(?,?,?,?)',digest(token),userId,csrf,Date.now()+8*3600000);res.cookie(cookieName,token,{httpOnly:true,sameSite:'strict',secure:process.env.NODE_ENV==='production',maxAge:8*3600000,path:'/'});return csrf;}
/** True when the complaint was raised by an account whose real role is HoD (from the Complainant portal). */
export const raisedByHod=(c:any)=>one("SELECT role FROM users WHERE id=?",c.student_id)?.role==='HOD';
export function canAccess(u:User,c:any){
 // A student (CR) sees their own complaints, and the complaints their department's HoD raised. They can read those but not act on them
 // (replying to questions, feedback and reopening stay with the person who raised the complaint).
 if(u.role==='STUDENT')return c.student_id===u.id||(!!u.department_id&&c.department_id===u.department_id&&raisedByHod(c));
 if(u.role==='HOD')return c.department_id===u.department_id;
 if(u.role==='MAINTENANCE_HEAD')return !!one("SELECT id FROM hod_decisions WHERE complaint_id=? AND decision='approve'",c.id); // any department, once its HoD approved
 return false;
}
export function requireRole(req:Request,...roles:string[]){if(!roles.includes(req.user.role))throw Object.assign(new Error('This action is not permitted for your role.'),{status:403});}

