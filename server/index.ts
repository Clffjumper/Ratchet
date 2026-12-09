import {app} from './app.js';
import {run} from './db.js';
import {sweepDelays} from './progress.js';
import {notifyUsers} from './notifications.js';
import {installDefaultRooms} from './twins.js';
// A process interrupted during a provider call must not leave an endless spinner.
run("UPDATE ai_analyses SET status='unavailable',error='Analysis interrupted by server restart. Retry or continue human review.' WHERE status='pending'");
// Built-in Digital Twin rooms: every .glb in the Models folder is available to everyone, named after its file.
const installed=installDefaultRooms();if(installed.length)console.log(`Installed built-in room(s): ${installed.join(', ')}`);
const port=Number(process.env.PORT||4000);
app.listen(port,process.env.HOST||'127.0.0.1',()=>console.log(`Ratchet API: http://${process.env.HOST||'127.0.0.1'}:${port}`));
// SLA delay monitor: each delayed wait is flagged once and the responsible role + HoD are notified.
const minutes=Math.max(1,Number(process.env.SLA_SWEEP_MINUTES||10));
const sweep=()=>{try{const n=sweepDelays(notifyUsers);if(n)console.log(`SLA monitor flagged ${n} delayed complaint(s).`);}catch(e:any){console.error('SLA monitor failed:',e.message);}};
setTimeout(sweep,5000).unref();setInterval(sweep,minutes*60000).unref();
