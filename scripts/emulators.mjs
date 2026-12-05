// Starts the two ESC/POS emulators used for local development:
// counter on TCP :9100, kitchen on TCP :9101, receipt preview on :3001.
// escpos-emulator is not a project dependency — npx fetches it on first run.
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';

const EMULATOR = 'escpos-emulator@0.3.0';
const HTTP_PORT = '3001';

const printers = [
  { id: 'counter', name: 'Counter', tcpPort: 9100 },
  { id: 'kitchen', name: 'Kitchen', tcpPort: 9101 },
];

const lanIpv4 = Object.values(networkInterfaces())
  .flat()
  .find((info) => info !== undefined && info.family === 'IPv4' && !info.internal)?.address;

console.log('ESC/POS emulators — counter :9100, kitchen :9101');
console.log(`Receipt preview / REST API: http://localhost:${HTTP_PORT}`);
if (lanIpv4 !== undefined) {
  // The agent blocks loopback by policy: printers must point at the LAN address.
  console.log(`Use ${lanIpv4} (not 127.0.0.1) as the printer host in the dashboard.`);
}

// Fixed command string (no user input) — args with `shell: true` are deprecated.
const child = spawn(`npx --yes ${EMULATOR}`, {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, PRINTERS: JSON.stringify(printers), HTTP_PORT },
});

child.on('error', (error) => {
  console.error('failed to start escpos-emulator:', error.message);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal === null ? 1 : 0));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
