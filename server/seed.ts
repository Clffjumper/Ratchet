import {run,id,one,transaction} from './db.js';
import {hashPassword} from './auth.js';
const password=process.env.SEED_PASSWORD;
if(!password||password.length<12)throw new Error('Set SEED_PASSWORD to at least 12 characters in .env before seeding.');
transaction(()=>{
 run("INSERT OR IGNORE INTO departments VALUES('cse','Computer Science & Engineering'),('ece','Electronics & Communication')");
 const accounts=[['Aarav Sharma','student@campus.test','STUDENT','CSE-2026-041',''],['Dr. Meera Iyer','hod@campus.test','HOD','HOD-CSE',''],['Ravi Menon','maintenance@campus.test','MAINTENANCE_HEAD','MNT-001',''],['Arjun Kumar','technician@campus.test','TECHNICIAN','TECH-002','Electrical'],['Priya Nair','plumber@campus.test','TECHNICIAN','TECH-003','Plumbing']];
 for(const [name,email,role,identification,specialization] of accounts){if(one('SELECT id FROM users WHERE email=?',email))continue;const uid=id();run('INSERT INTO users(id,name,email,password_hash,role,department_id,identification) VALUES(?,?,?,?,?,?,?)',uid,name,email,hashPassword(password),role,'cse',identification);if(role==='TECHNICIAN')run('INSERT INTO technicians VALUES(?,?)',uid,specialization);}
});
console.log('Development accounts created (existing accounts unchanged). Password: your SEED_PASSWORD. No sample complaints were inserted.');

