import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';

const created: string[] = [];

afterEach(() => {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** Pasta temporária apagada ao fim de cada teste. O teste nunca toca em `.data/`. */
export function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-test-'));
  created.push(dir);
  return dir;
}

/** Cria arquivos `{ nome: conteúdo }` dentro de `dir`. */
export function writeFiles(dir: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content, 'utf8');
  }
  return dir;
}
