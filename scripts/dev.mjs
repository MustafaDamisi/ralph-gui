// Dev mode: API server via `tsx watch` plus the Vite dev server for web/.
// Usage: npm run dev -- [repoPath]
import { spawn } from 'node:child_process';

const repoArgs = process.argv.slice(2);
const apiPort = process.env.RALPH_API_PORT ?? '4317';
const env = { ...process.env, RALPH_API_PORT: apiPort, RALPH_DEV_ORIGIN: 'http://127.0.0.1:5173,http://localhost:5173' };
const shell = process.platform === 'win32';

const procs = [
  spawn('npx', ['tsx', 'watch', 'bin/ralph-gui.ts', ...repoArgs, '--port', apiPort, '--no-open'], { stdio: 'inherit', env, shell }),
  spawn('npx', ['vite', 'web'], { stdio: 'inherit', env, shell }),
];

const stopAll = () => {
  for (const p of procs) p.kill();
  process.exit(0);
};
process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);
for (const p of procs) p.on('exit', (code) => code && stopAll());
