import { spawn } from 'node:child_process';

const port = Number.parseInt(process.env.STABLE_PORT || '4174', 10);
const outDir = 'dist-stable';
const vite = 'node_modules/vite/bin/vite.js';

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Command failed with exit code ${code}: ${args.join(' ')}`));
    });
  });
}

await run([vite, 'build', '--outDir', outDir]);
console.log(`\nStable playtest build: http://localhost:${port}`);
console.log('This is a static production build with no hot reload.');
console.log(`Development with hot reload can continue independently on port 5173.\n`);

const preview = spawn(process.execPath, [
  vite, 'preview', '--outDir', outDir, '--port', String(port), '--strictPort',
], { stdio: 'inherit' });

function shutdown() {
  preview.kill('SIGTERM');
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
preview.once('exit', (code) => {
  process.exitCode = code ?? 0;
});
