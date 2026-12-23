// Cada teste que abre o app compila numa pasta só dele: se dividissem a dist, um a
// apagaria no instante em que o outro abre o Electron, e o app ficaria mudo.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const DESKTOP = join(import.meta.dirname, '..');

it('compila na pasta pedida, sem mexer na dist', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-build-'));
  const shared = join(DESKTOP, 'dist', 'main.cjs');
  const stamp = (): number | null => (existsSync(shared) ? statSync(shared).mtimeMs : null);
  try {
    const before = stamp();
    const built = spawnSync(process.execPath, [join(DESKTOP, 'build.ts'), dir], {
      encoding: 'utf8',
    });
    expect(built.stderr).toBe('');
    expect(readdirSync(dir).sort()).toEqual(['main.cjs', 'offline']);
    expect(stamp()).toBe(before);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});

it('dá o mesmo app de qualquer pasta em que for chamado', () => {
  const apps = [DESKTOP, tmpdir()].map((cwd) => {
    const dir = mkdtempSync(join(tmpdir(), 'pdv-build-'));
    try {
      const built = spawnSync(process.execPath, [join(DESKTOP, 'build.ts'), dir], {
        encoding: 'utf8',
        cwd,
      });
      expect(built.stderr).toBe('');
      return readFileSync(join(dir, 'main.cjs'), 'utf8');
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
    }
  });
  // Sem toEqual: a diferença seria o app inteiro no terminal.
  expect(apps[0] === apps[1]).toBe(true);
});

it('leva do domínio só o que usa: mudar outra regra não refaz o app', () => {
  // Cada arquivo que entra no app muda a impressão digital dele, e aí todo caixa baixa 120 MB e
  // reinstala. Arquivo novo nesta lista é escolha consciente, não carona de um import.
  const dir = mkdtempSync(join(tmpdir(), 'pdv-build-'));
  try {
    const built = spawnSync(process.execPath, [join(DESKTOP, 'build.ts'), dir], {
      encoding: 'utf8',
    });
    expect(built.stderr).toBe('');
    const code = readFileSync(join(dir, 'main.cjs'), 'utf8');
    // O esbuild anota de que arquivo veio cada trecho.
    const outside = [...code.matchAll(/^\/\/ \.\.\/\.\.\/(.+)$/gm)].map((match) => match[1]);
    expect([...new Set(outside)].sort()).toEqual([
      'packages/domain/src/cashier-app.ts',
      'packages/domain/src/versions.ts',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});
