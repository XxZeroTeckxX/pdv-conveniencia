// npm run dev: sobe o servidor de DEV (reinicia ao salvar um arquivo) e a interface no
// Vite (recarrega na hora). Os dois só escutam neste PC. Ctrl+C encerra os dois.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const children: ChildProcess[] = [];
let stopping = false;

function prefixLines(name: string, chunk: Buffer, write: (text: string) => void): void {
  for (const line of chunk.toString('utf8').split(/\r?\n/)) {
    if (line.trim() !== '') write(`[${name}] ${line}\n`);
  }
}

/** No Windows, encerra também os processos filhos (o `--watch` cria um). */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

function stopAll(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const child of children) killTree(child);
  process.exit(code);
}

function start(name: string, args: string[], cwd: string): void {
  const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk: Buffer) => {
    prefixLines(name, chunk, (text) => process.stdout.write(text));
  });
  child.stderr.on('data', (chunk: Buffer) => {
    prefixLines(name, chunk, (text) => process.stderr.write(text));
  });
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`[${name}] parou (código ${String(code)}). Encerrando o ambiente de DEV.`);
    stopAll(1);
  });
  children.push(child);
}

start(
  'servidor',
  [
    '--watch',
    join(root, 'apps', 'server', 'src', 'main.ts'),
    '--config',
    join(root, 'config', 'dev.json'),
  ],
  root,
);
start(
  'interface',
  [join(root, 'node_modules', 'vite', 'bin', 'vite.js')],
  join(root, 'apps', 'web'),
);

console.log('Ambiente de DEV subindo:');
console.log('  Interface (recarga automática): http://127.0.0.1:5173');
console.log('  API de DEV:                     http://127.0.0.1:8471/api/health');
console.log('Ctrl+C encerra os dois.');

process.on('SIGINT', () => {
  stopAll(0);
});
process.on('SIGTERM', () => {
  stopAll(0);
});
