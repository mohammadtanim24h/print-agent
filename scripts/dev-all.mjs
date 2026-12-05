// Starts the ESC/POS emulators and the local dev agent together.
// Ctrl+C stops both; if either one exits, the other is stopped too.
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const children = [];
let shuttingDown = false;

function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    // /T kills the whole tree (pnpm shim -> node -> electron / npx -> emulator).
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) stop(child);
  process.exit(code);
}

function start(script) {
  const child = spawn(process.execPath, [join(root, 'scripts', script)], {
    cwd: root,
    stdio: 'inherit',
  });
  children.push(child);

  child.on('error', (error) => {
    console.error(`failed to start ${script}:`, error.message);
    shutdown(1);
  });

  child.on('exit', (code) => {
    if (shuttingDown) return;
    console.error(`${script} exited (code ${code ?? 1}) — stopping everything`);
    shutdown(code ?? 1);
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => shutdown(0));
}

start('emulators.mjs');
start('dev-local.mjs');
