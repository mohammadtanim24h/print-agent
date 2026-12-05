// Dev run against a local Laravel backend over plain HTTP.
// Sets the two overrides the agent needs, then starts electron-vite dev.
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const child = spawn('pnpm exec electron-vite dev', {
  cwd: root,
  stdio: 'inherit',
  shell: true, // fixed command string — resolves the pnpm shim on Windows
  env: {
    ...process.env,
    PRINT_AGENT_API_URL: process.env['PRINT_AGENT_API_URL'] ?? 'http://localhost:8000/api/agent/v1',
    PRINT_AGENT_ALLOW_HTTP: '1',
  },
});

child.on('error', (error) => {
  console.error('failed to start electron-vite dev:', error.message);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  process.exit(code ?? (signal === null ? 1 : 0));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
