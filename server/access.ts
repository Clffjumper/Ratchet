import {Router} from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import {z} from 'zod';
import {all,one,run,id,transaction,audit} from './db.js';
import {requireRole,hashPassword,type User} from './auth.js';
import {disconnect} from './notifications.js';
export const accessRouter=Router();
const roles=['STUDENT','HOD','MAINTENANCE_HEAD'] as const;
const fields=z.object({name:z.string().trim().min(1).max(200),email:z.email().max(200).transform(v=>v.toLowerCase()),phone:z.string().trim().regex(/^\+?[0-9]{7,15}$/,'Use 7–15 digits, optionally starting with +.'),role:z.enum(roles),department:z.string().trim().min(1).max(200),active:z.boolean().default(true)});
const fail=(message:string,status=400)=>Object.assign(new Error(message),{status});
/** The main HoD manages every account. Other HoDs manage their own department's accounts, but not Maintenance Heads (who belong to no department) and never the main HoD (that would let them reset its password and take over). */
const canManage=(actor:User,target:any)=>!!actor.isAdmin||(!target.is_admin&&target.department_id===actor.department_id&&target.role!=='MAINTENANCE_HEAD');
accessRouter.use((req,_res,next)=>{requireRole(req,'HOD');next();});
const excelUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1,fields:0},fileFilter:(_req,file,cb)=>{if(!file.originalname.toLowerCase().endsWith('.xlsx'))cb(fail('Upload an Excel .xlsx workbook.'));else cb(null,true);}}).single('file');
function prepare(raw:unknown,actor:User,targetId?:string){
 const value=fields.parse(raw);const dept=one('SELECT * FROM departments WHERE lower(id)=lower(?) OR lower(name)=lower(?)',value.department,value.department);
 if(!dept)throw fail('Unknown department. Use a department listed on this page.');
 if(!actor.isAdmin&&dept.id!==actor.department_id)throw fail('You can only manage your own department.',403);
 if(!actor.isAdmin&&value.role==='MAINTENANCE_HEAD')throw fail('Only the main HoD can create or change Maintenance Head accounts.',403);
 const existing=targetId?one('SELECT * FROM users WHERE id=?',targetId):one('SELECT * FROM users WHERE lower(email)=?',value.email);
 if(targetId&&!existing)throw fail('User not found.',404);
 if(existing&&(!roles.includes(existing.role)||!canManage(actor,existing)))throw fail('This account is outside your access-management scope.',403);
 if(existing&&existing.department_id!==dept.id)throw fail('An existing account cannot be moved to another department.');
 const duplicate=one('SELECT id FROM users WHERE lower(email)=?',value.email);if(duplicate&&duplicate.id!==existing?.id)throw fail('Email already belongs to another account.');
 if(existing?.id===actor.id&&(!value.active||value.role!==actor.role))throw fail('You cannot disable your own access or change your own role.');
 return {...value,department_id:dept.id,existing};
}
function save(value:ReturnType<typeof prepare>,actor:User){
 const uid=value.existing?.id||id();
 if(value.existing){run('UPDATE users SET name=?,email=?,password_hash=?,role=?,phone=?,active=? WHERE id=?',value.name,value.email,hashPassword(value.phone),value.role,value.phone,Number(value.active),uid);run('DELETE FROM sessions WHERE user_id=?',uid);}
 else run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification,phone,active) VALUES(?,?,?,?,?,?,?,?,?)',uid,value.name,value.email,hashPassword(value.phone),value.role,value.department_id,'USR-'+uid.slice(0,8).toUpperCase(),value.phone,Number(value.active));
 audit(null,actor.id,value.existing?'access_user_updated':'access_user_created',{userId:uid,role:value.role,active:value.active});return uid;
}
accessRouter.get('/',(req,res)=>{
 // The main HoD sees every account and department; other HoDs see their own department's Complainant and HoD accounts.
 const admin=!!req.user.isAdmin;const where=admin?'':" AND u.department_id=? AND u.role<>'MAINTENANCE_HEAD'";const params=admin?[]:[req.user.department_id];
 res.json({isAdmin:admin,users:all(`SELECT u.id,u.name,u.username,u.email,u.phone,u.role,u.active,u.department_id,d.name AS department FROM users u JOIN departments d ON d.id=u.department_id WHERE u.role IN ('STUDENT','HOD','MAINTENANCE_HEAD')${where} ORDER BY u.role,d.name,u.name`,...params),departments:admin?all("SELECT * FROM departments WHERE id<>'maintenance' ORDER BY name"):all('SELECT * FROM departments WHERE id=?',req.user.department_id)});
});
accessRouter.post('/import/:portal',(req,_res,next)=>{z.enum(roles).parse(req.params.portal);next();},excelUpload,async(req,res)=>{
 const portal=z.enum(roles).parse(req.params.portal);
 if(!req.file)throw fail('Select an Excel workbook.');const book=new ExcelJS.Workbook();
 try{await book.xlsx.load(req.file.buffer as any);}catch{throw fail('The workbook could not be read. Upload a valid .xlsx file.');}
 const sheet=book.worksheets[0];if(!sheet||sheet.rowCount<2)throw fail('The first worksheet must contain headers and at least one user.');if(sheet.rowCount>1001)throw fail('Upload at most 1,000 users at a time.');
 const headers=new Map<string,number>();sheet.getRow(1).eachCell((cell,col)=>{const normalized=cell.text.trim().toLowerCase().replace(/[ _-]/g,'');const key=normalized==='phonenumber'?'phone':normalized;if(headers.has(key))throw fail('Duplicate column header: '+cell.text);headers.set(key,col);});
 for(const name of ['name','email','phone','department'])if(!headers.has(name))throw fail('Missing required column: '+name);
 const records:ReturnType<typeof prepare>[]=[];const seen=new Set<string>();
 for(let r=2;r<=sheet.rowCount;r++){
  const row=sheet.getRow(r);if(!row.hasValues)continue;
  const text=(key:string)=>{const cell=row.getCell(headers.get(key)||0);if(cell.type===ExcelJS.ValueType.Formula)throw fail(`Row ${r}: formulas are not accepted.`);return cell.text.trim();};
  try{const active=headers.has('active')?text('active').toLowerCase():'';if(active&&!['yes','no','true','false','1','0','active','disabled'].includes(active))throw fail('Active must be Yes or No.');const role=headers.has('role')?text('role').toUpperCase().replace(/[ /-]+/g,'_'):portal;if(role!==portal)throw fail('This sheet can contain only '+portal+' users.');const v=prepare({name:text('name'),email:text('email'),phone:text('phone'),role,department:text('department'),active:!['no','false','0','disabled'].includes(active)},req.user);if(v.existing&&v.existing.role!==portal)throw fail('This email belongs to a different portal.');if(seen.has(v.email))throw fail('Duplicate email in workbook.');seen.add(v.email);records.push(v);}catch(e:any){throw fail(`Row ${r}: ${e instanceof z.ZodError?e.issues.map(i=>i.path.join('.')+': '+i.message).join('; '):e.message}`,e.status||400);}
 }
 if(!records.length)throw fail('No user rows found.');
 const changed=transaction(()=>records.map(v=>save(v,req.user)));changed.forEach(disconnect);
 res.json({reauthenticate:changed.includes(req.user.id),created:records.filter(v=>!v.existing).length,updated:records.filter(v=>v.existing).length});
});
// ---------- Accounts sheet: Username · Password · HoDUsername · HoDPassword · MHUsername · MHPassword ----------
// Each username/password pair is a separate account. The department comes from the username (AICR01 and AIHoD belong to AI).
// Maintenance Heads belong to no department. HoD and Maintenance Head accounts can also use the Complainant portal.
const usernameRule=z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9._-]{2,59}$/,'Usernames need 3–60 letters, numbers, dots, dashes or underscores (no spaces).');
// Passwords set through the accounts sheet or Reset password need at least 4 characters. Sign-in itself accepts any length,
// so older accounts with shorter passwords keep working until their password is next changed.
const passwordRule=z.string().min(4,'Passwords need at least 4 characters.').max(128,'Passwords can be at most 128 characters.');
const accountColumns=[['username','password','STUDENT','Username','Password'],['hodusername','hodpassword','HOD','HoDUsername','HoDPassword'],['mhusername','mhpassword','MAINTENANCE_HEAD','MHUsername','MHPassword']] as const;
const roleLabel:Record<string,string>={STUDENT:'Complainant',HOD:'HoD',MAINTENANCE_HEAD:'Maintenance Head'};
/** Department code of a username: its leading letters, minus a trailing role tag (CR or HoD). AICR01 → ai, AIHoD → ai, CSBS23 → csbs. */
export function departmentCode(username:string){
 const letters=/^[a-z]+/.exec(username.toLowerCase())?.[0]||'';const code=letters.replace(/(cr|hod)$/,'');
 return /^[a-z]{2,6}$/.test(code)?code:null;
}
accessRouter.get('/accounts-template',async(req,res)=>{
 const book=new ExcelJS.Workbook();const sheet=book.addWorksheet('Accounts');
 sheet.addRow(['Username','Password','HoDUsername','HoDPassword','MHUsername','MHPassword']);sheet.getRow(1).font={bold:true};sheet.columns.forEach(c=>{c.width=16;c.numFmt='@';});
 const help=book.addWorksheet('How to fill');
 for(const line of ['Fill the first sheet ("Accounts"). Only that sheet is read.','Each Username/Password pair is a separate account. Leave a pair blank if that row has no such account.','Username + Password: Complainant portal only (class representatives, for example AICR01).','HoDUsername + HoDPassword: HoD portal and Complainant portal (for example AIHoD).','MHUsername + MHPassword: Maintenance Head portal and Complainant portal. Maintenance Heads belong to no department.','The DEPARTMENT comes from the username: its leading letters before CR, HoD or the first number. AICR01 and AIHoD belong to AI; CSBSCR02 belongs to CSBS. There is no Department column.','A department is created the first time its code appears (2–6 letters). Only the main HoD can upload for several departments or create HoD / Maintenance Head accounts; other HoDs can only add Complainant accounts for their own department.','Usernames: 3–60 letters, numbers, dots, dashes or underscores, no spaces. Passwords: at least 4 characters (format the Password columns as Text to keep leading zeros).','An existing username gets its password updated. If any row is invalid, nothing is imported.','Passwords are stored encrypted (hashed). Delete this file after uploading.'])help.addRow([line]);help.getColumn(1).width=120;
 res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');res.setHeader('Content-Disposition','attachment; filename="ratchet-accounts-template.xlsx"');res.end(Buffer.from(await book.xlsx.writeBuffer()));
});
accessRouter.post('/import-accounts',excelUpload,async(req,res)=>{
 if(!req.file)throw fail('Select an Excel workbook.');const book=new ExcelJS.Workbook();
 try{await book.xlsx.load(req.file.buffer as any);}catch{throw fail('The workbook could not be read. Upload a valid .xlsx file.');}
 const sheet=book.worksheets[0];if(!sheet||sheet.rowCount<2)throw fail('The first worksheet must contain headers and at least one row.');if(sheet.rowCount>1001)throw fail('Upload at most 1,000 rows at a time.');
 const headers=new Map<string,number>();sheet.getRow(1).eachCell((cell,col)=>{const key=cell.text.trim().toLowerCase().replace(/[ _-]/g,'');if(!key)return;if(headers.has(key))throw fail('Duplicate column header: '+cell.text);headers.set(key,col);});
 if(headers.has('department'))throw fail('The Department column is no longer used. The department comes from the username (for example AICR01 and AIHoD belong to AI).');
 const present=accountColumns.filter(([u])=>headers.has(u));if(!present.length)throw fail('Add at least one account column: Username, HoDUsername or MHUsername (each with its password column).');
 for(const [u,p,,uLabel,pLabel] of present)if(!headers.has(p))throw fail(`Column ${uLabel} needs a matching ${pLabel} column.`);
 type Plan={username:string;password:string;role:string;deptId:string;deptName:string;newDept:boolean;existing:any};const plans:Plan[]=[];const seen=new Set<string>();
 for(let r=2;r<=sheet.rowCount;r++){
  const row=sheet.getRow(r);if(!row.hasValues)continue;
  const text=(key:string)=>{const col=headers.get(key);if(!col)return '';const cell=row.getCell(col);if(cell.type===ExcelJS.ValueType.Formula)throw fail('formulas are not accepted.');return cell.text.trim();};
  try{
   if(present.every(([u,p])=>!text(u)&&!text(p)))continue; // fully empty row
   let count=0;
   for(const [u,p,role,uLabel,pLabel] of present){
    const rawUser=text(u),rawPass=text(p);if(!rawUser&&!rawPass)continue;
    if(!rawUser||!rawPass)throw fail(`${uLabel} and ${pLabel} must both be filled.`);
    const username=usernameRule.parse(rawUser),password=passwordRule.parse(rawPass);
    if(seen.has(username))throw fail(`Username "${username}" appears more than once in the workbook.`);seen.add(username);
    // The main HoD may create every kind of account; other HoDs only Complainant accounts for their own department.
    if(!req.user.isAdmin&&role!=='STUDENT')throw fail(`Only the main HoD can create ${roleLabel[role]} accounts.`,403);
    let deptId:string,deptName:string,newDept=false;
    if(role==='MAINTENANCE_HEAD'){deptId='maintenance';deptName='Campus Maintenance';} // belongs to no department
    else{
     const code=departmentCode(username);
     if(!code)throw fail(`"${rawUser}" must start with its department code (2–6 letters), like AICR01 or AIHoD.`);
     const found=one('SELECT * FROM departments WHERE lower(id)=?',code);
     if(found){deptId=found.id;deptName=found.name;}
     else{if(!req.user.isAdmin)throw fail(`Department ${code.toUpperCase()} does not exist. Only the main HoD can create departments.`,403);deptId=code;deptName=code.toUpperCase();newDept=true;}
     if(!req.user.isAdmin&&deptId!==req.user.department_id)throw fail('You can only add accounts for your own department.',403);
    }
    const existing=one('SELECT * FROM users WHERE username=?',username);
    if(existing&&existing.role!==role)throw fail(`Username "${username}" already belongs to a ${roleLabel[existing.role]||existing.role} account. Use a different username, or leave it out of the sheet to disable it.`);
    // The department follows the username, so an existing account whose department changed is moved (main HoD only).
    if(existing&&existing.department_id!==deptId&&!req.user.isAdmin)throw fail(`Username "${username}" already belongs to another department.`,403);
    plans.push({username,password,role,deptId,deptName,newDept,existing});count++;
   }
   if(!count)throw fail('Fill at least one username and password pair.');
  }catch(e:any){throw fail(`Row ${r}: ${e instanceof z.ZodError?e.issues.map(i=>i.message).join('; '):e.message}`,e.status||400);}
 }
 if(!plans.length)throw fail('No accounts found in the workbook.');
 // mode=replace: this sheet is the source of truth. Accounts that came from an earlier sheet (they have a username) but are not
 // in this one are DISABLED, never deleted, so complaint history is kept. The uploader, the main HoD and email-based accounts
 // are never touched, and an HoD who is not the main HoD only replaces their own department's Complainant accounts.
 // dryRun=1 reports what would change without changing anything.
 const mode=req.query.mode==='replace'?'replace':'merge';const dryRun=req.query.dryRun==='1';
 const inSheet=new Set(plans.map(p=>p.username));
 const toDisable=mode==='replace'?all(`SELECT id,username,role,department_id FROM users WHERE username IS NOT NULL AND active=1 AND is_admin=0 AND id<>?${req.user.isAdmin?'':" AND role='STUDENT' AND department_id=?"}`,req.user.id,...(req.user.isAdmin?[]:[req.user.department_id])).filter(u=>!inSheet.has(u.username)):[];
 const deptName=(d:string)=>one('SELECT name FROM departments WHERE id=?',d)?.name||d;
 const moved=plans.filter(p=>p.existing&&p.existing.department_id!==p.deptId).map(p=>({username:p.username,from:deptName(p.existing.department_id),to:p.deptName}));
 if(dryRun){
  const added={STUDENT:0,HOD:0,MAINTENANCE_HEAD:0} as Record<string,number>;for(const p of plans)if(!p.existing)added[p.role]++;
  res.json({dryRun:true,mode,added,updated:plans.filter(p=>p.existing).length,reEnabled:plans.filter(p=>p.existing&&!p.existing.active).length,moved,departmentsCreated:[...new Set(plans.filter(p=>p.newDept).map(p=>p.deptName))],disable:toDisable.map(u=>({username:u.username,role:u.role,department:deptName(u.department_id)}))});return;
 }
 const updated:string[]=[];const newDepartments=new Map<string,string>();
 transaction(()=>{
  for(const p of plans)if(p.newDept)newDepartments.set(p.deptId,p.deptName);
  for(const [deptId,deptName] of newDepartments){run('INSERT INTO departments(id,name) VALUES(?,?)',deptId,deptName);audit(null,req.user.id,'department_created',{id:deptId,name:deptName});}
  if(plans.some(p=>p.role==='MAINTENANCE_HEAD'))run("INSERT OR IGNORE INTO departments(id,name) VALUES('maintenance','Campus Maintenance')");
  for(const p of plans){
   if(p.existing){run('UPDATE users SET password_hash=?,department_id=?,active=1 WHERE id=?',hashPassword(p.password),p.deptId,p.existing.id);run('DELETE FROM sessions WHERE user_id=?',p.existing.id);updated.push(p.existing.id);audit(null,req.user.id,'access_user_updated',{userId:p.existing.id,role:p.role,department:p.deptId,via:'accounts_sheet'});continue;}
   const uid=id();run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification,phone,active,username) VALUES(?,?,?,?,?,?,?,?,1,?)',uid,p.username,`${p.username}@accounts.ratchet`,hashPassword(p.password),p.role,p.deptId,'USR-'+uid.slice(0,8).toUpperCase(),'',p.username);
   audit(null,req.user.id,'access_user_created',{userId:uid,role:p.role,department:p.deptId,via:'accounts_sheet'});
  }
  for(const u of toDisable){run('UPDATE users SET active=0 WHERE id=?',u.id);run('DELETE FROM sessions WHERE user_id=?',u.id);audit(null,req.user.id,'access_user_disabled',{userId:u.id,username:u.username,via:'accounts_sheet_replace'});}
 });
 updated.forEach(disconnect);toDisable.forEach(u=>disconnect(u.id));
 const created={STUDENT:0,HOD:0,MAINTENANCE_HEAD:0} as Record<string,number>;for(const p of plans)if(!p.existing)created[p.role]++;
 const byDepartment:Record<string,number>={};for(const p of plans)if(!p.existing&&p.role!=='MAINTENANCE_HEAD')byDepartment[p.deptName]=(byDepartment[p.deptName]||0)+1;
 res.json({created,updated:updated.length,moved,disabled:toDisable.length,departmentsCreated:[...newDepartments.values()],byDepartment,reauthenticate:updated.includes(req.user.id)});
});
accessRouter.post('/users/:userId/password',(req,res)=>{
 const {password}=z.object({password:passwordRule}).parse(req.body);const target=one('SELECT * FROM users WHERE id=?',req.params.userId);
 if(!target||!roles.includes(target.role)||!canManage(req.user,target))throw fail('User not found.',404);
 transaction(()=>{run('UPDATE users SET password_hash=? WHERE id=?',hashPassword(password),target.id);run('DELETE FROM sessions WHERE user_id=?',target.id);audit(null,req.user.id,'access_password_reset',{userId:target.id});});
 disconnect(target.id);res.json({ok:true,reauthenticate:target.id===req.user.id});
});
accessRouter.post('/users',(req,res)=>{const value=prepare(req.body,req.user);if(value.existing)throw fail('Email already exists. Edit the existing account.');const uid=transaction(()=>save(value,req.user));res.status(201).json({id:uid});});
accessRouter.post('/users/:userId',(req,res)=>{const value=prepare(req.body,req.user,String(req.params.userId));transaction(()=>save(value,req.user));disconnect(value.existing.id);res.json({ok:true,reauthenticate:value.existing.id===req.user.id});});
accessRouter.post('/users/:userId/status',(req,res)=>{const {active}=z.object({active:z.boolean()}).parse(req.body);const target=one('SELECT * FROM users WHERE id=?',req.params.userId);if(!target||!roles.includes(target.role)||!canManage(req.user,target))throw fail('User not found.',404);if(target.id===req.user.id&&!active)throw fail('You cannot disable your own access.');transaction(()=>{run('UPDATE users SET active=? WHERE id=?',Number(active),target.id);run('DELETE FROM sessions WHERE user_id=?',target.id);audit(null,req.user.id,'access_status_changed',{userId:target.id,active});});disconnect(target.id);res.json({ok:true});});



