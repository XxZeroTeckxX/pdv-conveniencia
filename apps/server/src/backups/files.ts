// Escrita de arquivos que sobrevive a queda de energia e troca atômica de nome.
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { AppError, fileReadReason } from '../errors.ts';
import { sleepSync } from '../sleep.ts';

/** Existe e tem algo dentro. Um arquivo de 0 byte é o que sobra de uma gravação que não foi. */
export function hasContent(file: string): boolean {
  return existsSync(file) && statSync(file).size > 0;
}

/**
 * Banco com 0 byte (queda de energia, disco): para o SQLite, é um banco novo. Copiar ou abrir
 * pela linha de comando punha uma loja vazia no lugar, e a cópia dela passava por boa.
 */
export function assertDatabaseNotEmpty(dbFile: string): void {
  if (!existsSync(dbFile) || hasContent(dbFile)) return;
  throw new AppError(
    'DATABASE_EMPTY',
    `O banco de dados (${dbFile}) está vazio: o arquivo se perdeu. Nada foi feito. Restaure o ` +
      'último backup pela linha de comando (restore), como em docs/OPERACAO.md.',
  );
}

/** Grava e força a ida ao disco (fsync) antes de devolver. */
export function writeFileDurably(path: string, bytes: Uint8Array): void {
  const fd = openSync(path, 'w');
  try {
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * Mexe num arquivo com algumas tentativas: no Windows, o antivírus pode segurar um arquivo
 * recém-criado por alguns milissegundos.
 */
function withRetry(action: () => void, attempts: number): void {
  for (let attempt = 1; ; attempt += 1) {
    try {
      action();
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (attempt >= attempts || !RETRYABLE.has(code)) throw error;
      sleepSync(50 * attempt);
    }
  }
}

export function renameWithRetry(from: string, to: string): void {
  withRetry(() => {
    renameSync(from, to);
  }, 10);
}

/** Apaga o arquivo que precisa sair do lugar; preso por outro programa, lança. */
export function removeWithRetry(path: string): void {
  withRetry(() => {
    rmSync(path, { force: true });
  }, 10);
}

/**
 * Apaga uma sobra. Presa por outro programa (antivírus, 7-Zip, cópia para a nuvem), avisa em vez
 * de lançar: não conseguir apagar nunca desfaz o que já deu certo, nem impede o servidor de
 * partir. `true` = apagou.
 */
export function removeLeftover(
  path: string,
  onProblem: (message: string) => void = () => undefined,
): boolean {
  try {
    withRetry(() => {
      rmSync(path, { force: true });
    }, 4);
    return true;
  } catch (error) {
    onProblem(`Não consegui apagar ${path} (${fileReadReason(error)}). Não atrapalha.`);
    return false;
  }
}
