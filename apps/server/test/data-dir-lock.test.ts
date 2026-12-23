import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { acquireDataDirLock, lockFilePath, lockInfoPath } from '../src/data-dir-lock.ts';
import { makeTempDir } from './helpers/temp-dir.ts';

const LOCK_MODULE = new URL('../src/data-dir-lock.ts', import.meta.url).href;

/** Trava no formato antigo (0.3.0 e antes): só o número do processo no arquivo. */
function writeLock(dataDir: string, pid: number, owner = 'servidor'): void {
  writeFileSync(
    lockFilePath(dataDir),
    JSON.stringify({ pid, owner, startedAt: '2026-12-18T21:00:00.000Z' }),
  );
}

/** Outro processo Node que pega a trava de verdade e fica com ela até ser encerrado. */
async function holdLockInOtherProcess(dataDir: string) {
  const script =
    `const { acquireDataDirLock } = await import(${JSON.stringify(LOCK_MODULE)});` +
    `acquireDataDirLock(${JSON.stringify(dataDir)}, 'servidor');` +
    `console.log('pronto'); setTimeout(() => {}, 30000);`;
  const other = spawn(process.execPath, ['--input-type=module', '-e', script], {
    windowsHide: true,
  });
  let stderr = '';
  other.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    other.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('pronto')) resolve();
    });
    other.once('exit', (code) => {
      reject(
        new Error(`o outro processo saiu antes de travar (código ${String(code)}): ${stderr}`),
      );
    });
  });
  return other;
}

describe('trava da pasta de dados', () => {
  it('pega a trava e solta ao terminar', () => {
    const dataDir = makeTempDir();
    const lock = acquireDataDirLock(dataDir, 'servidor');
    expect(existsSync(lockFilePath(dataDir))).toBe(true);
    lock.release();
    expect(existsSync(lockFilePath(dataDir))).toBe(false);
    expect(existsSync(lockInfoPath(dataDir))).toBe(false);
  });

  it('recusa enquanto outro processo está com a trava e libera quando ele é encerrado à força', async () => {
    const dataDir = makeTempDir();
    const other = await holdLockInOtherProcess(dataDir);
    try {
      expect(() => acquireDataDirLock(dataDir, 'linha de comando')).toThrow(
        new RegExp(`em uso pelo servidor \\(processo ${String(other.pid)}\\).*Pare o serviço`),
      );
    } finally {
      const exited = new Promise((resolve) => other.once('exit', resolve));
      other.kill('SIGKILL');
      await exited;
    }
    // Encerrado à força, sem soltar a trava: o Windows fecha o arquivo e ela fica livre.
    acquireDataDirLock(dataDir, 'linha de comando').release();
  });

  it('trava antiga de processo de outra conta não impede de subir', () => {
    // Depois de uma queda de energia, o número do processo antigo pode estar com outro
    // processo, de outra conta. O 4 é sempre o "System" no Windows: para quem não é
    // administrador, perguntar por ele dá "acesso negado", como acontecia com o serviço.
    const dataDir = makeTempDir();
    writeLock(dataDir, 4, 'servidor');
    acquireDataDirLock(dataDir, 'servidor').release();
  });

  it('ignora trava ilegível ou de processo que não existe mais', () => {
    const dataDir = makeTempDir();
    writeFileSync(lockFilePath(dataDir), 'lixo');
    acquireDataDirLock(dataDir, 'servidor').release();
    writeLock(dataDir, 2_147_483_000);
    acquireDataDirLock(dataDir, 'servidor').release();
  });

  it('dentro do mesmo processo, a segunda tentativa também é recusada', () => {
    const dataDir = makeTempDir();
    const lock = acquireDataDirLock(dataDir, 'servidor');
    try {
      expect(() => acquireDataDirLock(dataDir, 'linha de comando')).toThrow(/em uso pelo servidor/);
      // Ninguém consegue nem sobrescrever o arquivo da trava enquanto ela está pega.
      expect(() => {
        writeFileSync(lockFilePath(dataDir), 'x');
      }).toThrow(/EBUSY/);
    } finally {
      lock.release();
    }
    lock.release(); // soltar duas vezes não faz mal
  });
});
