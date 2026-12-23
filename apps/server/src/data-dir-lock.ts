// Trava da pasta de dados: só um processo (o servidor OU a linha de comando) mexe no banco
// por vez. Impede, por exemplo, restaurar pela linha de comando com o serviço rodando.
//
// Como funciona: o arquivo `pdv.lock` fica aberto em modo exclusivo do
// Windows enquanto o processo vive. Quem tenta abrir de novo recebe "ocupado". Quando o
// processo termina, do jeito que for (parada normal, encerramento forçado, queda de
// energia), o próprio Windows fecha o arquivo e a trava fica livre: não depende de um número
// de processo, que depois de reiniciar o PC pode estar com outro programa.
// Quem está com a trava fica anotado em `pdv.lock.json`, só para a mensagem de erro.
import { closeSync, constants, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from './errors.ts';

export type LockOwner = 'servidor' | 'linha de comando';

interface LockContent {
  pid: number;
  owner: LockOwner;
  startedAt: string;
}

export interface DataDirLock {
  release(): void;
}

/**
 * Abre sem compartilhar com ninguém (`UV_FS_O_EXLOCK` da libuv, que o Node repassa ao abrir
 * no Windows, mas não lista em `fs.constants`). Um teste de regressão garante que
 * continua funcionando quando o Node for atualizado.
 */
const EXCLUSIVE_FLAG = 0x10000000;

export function lockFilePath(dataDir: string): string {
  return join(dataDir, 'pdv.lock');
}

export function lockInfoPath(dataDir: string): string {
  return join(dataDir, 'pdv.lock.json');
}

function readLockInfo(file: string): LockContent | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<LockContent>;
    if (typeof parsed.pid === 'number' && typeof parsed.owner === 'string') {
      return { pid: parsed.pid, owner: parsed.owner, startedAt: String(parsed.startedAt) };
    }
  } catch {
    // Sem anotação legível: a mensagem fala só em "outro processo".
  }
  return null;
}

function inUseError(dataDir: string, owner: LockOwner): AppError {
  const holder = readLockInfo(lockInfoPath(dataDir));
  const who =
    holder === null ? 'outro processo' : `${holder.owner} (processo ${String(holder.pid)})`;
  return new AppError(
    'DATA_DIR_IN_USE',
    `A pasta de dados já está em uso pelo ${who}. ` +
      (owner === 'linha de comando'
        ? 'Pare o serviço do PDV antes de usar a linha de comando.'
        : 'Já existe um servidor do PDV rodando com esta pasta de dados.'),
  );
}

/** Pega a trava ou explica quem está com ela. */
export function acquireDataDirLock(dataDir: string, owner: LockOwner): DataDirLock {
  const file = lockFilePath(dataDir);
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDWR | constants.O_CREAT | EXCLUSIVE_FLAG);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EBUSY') throw inUseError(dataDir, owner);
    throw error;
  }
  const info: LockContent = { pid: process.pid, owner, startedAt: new Date().toISOString() };
  try {
    writeFileSync(lockInfoPath(dataDir), JSON.stringify(info));
  } catch {
    // A anotação só serve para a mensagem de erro de quem chegar depois.
  }
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      closeSync(fd);
      if (readLockInfo(lockInfoPath(dataDir))?.pid === process.pid) {
        rmSync(lockInfoPath(dataDir), { force: true });
      }
      try {
        rmSync(file, { force: true });
      } catch {
        // Outro processo já pegou a trava entre o fechar e o apagar: o arquivo é dele.
      }
    },
  };
}
