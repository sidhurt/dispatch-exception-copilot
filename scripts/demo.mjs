// npm run demo: the mock ERP, the copilot and the console together. Ctrl+C stops all three.
// With no .env it runs in baseline mode: free, no API key.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vite = join(dirname(createRequire(join(root, 'apps/console/package.json')).resolve('vite/package.json')), 'bin/vite.js');

const parts = [
  ['erp', 'services/mock-erp', ['--import', 'tsx', 'src/server.ts']],
  ['copilot', 'apps/api', ['--import', 'tsx', 'src/server.ts']],
  ['console', 'apps/console', [vite]],
].map(([name, dir, args]) => {
  // Request logs would bury everything else here; run a service on its own to see them.
  const child = spawn(process.execPath, args, { cwd: join(root, dir), stdio: ['ignore', name === 'console' ? 'inherit' : 'ignore', 'inherit'] });
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`${name} stopped (exit code ${code}). Is its port already in use?`);
    stop(1);
  });
  return child;
});

let stopping = false;
function stop(code) {
  stopping = true;
  for (const p of parts) p.kill();
  process.exit(code);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
