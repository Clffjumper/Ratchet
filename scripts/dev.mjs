import {spawn} from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

const children = new Set();
let stopping = false;

function start(label, args) {
  const child = spawn(process.execPath, args, {stdio: 'inherit'});
  children.add(child);
  child.on('exit', (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`${label} exited${signal ? ` (${signal})` : ` with code ${code}`}.`);
      stop(code || 1);
    }
  });
  return child;
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill();
  process.exitCode = code;
}

process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());

function apiAcceptingConnections() {
  return new Promise(resolve => {
    const socket = net.createConnection({host: '127.0.0.1', port: 4000});
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

// If an API is already running (for example from another `npm run dev`), reuse it instead of failing on the busy port.
if (await apiAcceptingConnections()) console.log('Ratchet: an API is already running on 127.0.0.1:4000, reusing it.');
else start('API', ['node_modules/tsx/dist/cli.mjs', 'watch', 'server/index.ts']);
for (let attempt = 0; attempt < 150 && !stopping; attempt++) {
  if (await apiAcceptingConnections()) break;
  await delay(200);
}

if (!stopping && process.argv.includes('--phone') && await apiAcceptingConnections()) {
  // One live dev server that a phone on the same Wi-Fi can open. Saving a file here updates the phone within a second or two.
  start('Ratchet phone :5180', ['node_modules/vite/bin/vite.js', '--mode', 'phone']);
  const virtual = /vmware|virtualbox|vethernet|wsl|hyper-v|docker|loopback|bluetooth/i;
  const addresses = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list || [])
    .filter(a => a.family === 'IPv4' && !a.internal && !virtual.test(name)).map(a => ({name, address: a.address})));
  console.log('\nRatchet on your phone (same Wi-Fi as this PC):');
  for (const a of addresses) console.log(`  http://${a.address}:5180   (${a.name})`);
  if (!addresses.length) console.log('  No Wi-Fi/LAN address found. Connect this PC to the same Wi-Fi as the phone.');
  console.log('Then in the phone browser: menu > "Add to Home screen" (Chrome) or Share > "Add to Home Screen" (Safari).\n');
} else if (!stopping && await apiAcceptingConnections()) {
  // Three copies of the same app, one per port. Each has the same login page and its own session, so a complainant, an HoD and a
  // Maintenance Head can stay signed in side by side in one browser. (The mode only chooses the port.)
  start('Ratchet :5173', ['node_modules/vite/bin/vite.js', '--mode', 'complainant']);
  start('Ratchet :5174', ['node_modules/vite/bin/vite.js', '--mode', 'hod']);
  start('Ratchet :5175', ['node_modules/vite/bin/vite.js', '--mode', 'maintenance']);
  start('Ratchet :5176', ['node_modules/vite/bin/vite.js', '--mode', 'maintenance2']);
  console.log('Ratchet: open http://127.0.0.1:5173, 5174, 5175 or 5176. Same login page; each port keeps its own session.');
} else if (!stopping) {
  console.error('API did not become ready on 127.0.0.1:4000 within 30 seconds.');
  stop(1);
}
