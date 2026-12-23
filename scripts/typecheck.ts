// Roda `tsc --noEmit` em cada projeto TypeScript do repositório: a raiz e cada pasta de
// apps/ e packages/ que tenha tsconfig.json. Cada projeto tem as próprias bibliotecas
// (o domínio não enxerga Node nem DOM; a interface enxerga DOM; o servidor enxerga Node).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');

const projects = [
  root,
  ...['apps', 'packages'].flatMap((group) => {
    const dir = join(root, group);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name));
  }),
].filter((project) => existsSync(join(project, 'tsconfig.json')));

let failed = false;
for (const project of projects) {
  const name = relative(root, project) || '(raiz)';
  const result = spawnSync(process.execPath, [tsc, '--noEmit', '-p', project], {
    stdio: 'inherit',
  });
  if (result.status === 0) {
    console.log(`typecheck ok: ${name}`);
  } else {
    console.error(`typecheck FALHOU: ${name}`);
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
