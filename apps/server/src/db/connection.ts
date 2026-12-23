// Abre o banco SQLite com as garantias que o sistema exige. Só o processo do servidor abre o arquivo.
import { DatabaseSync } from 'node:sqlite';
import { AppError } from '../errors.ts';
import { sleepSync } from '../sleep.ts';
import { SQLITE, sqliteCode } from './sqlite-errors.ts';

export type Database = DatabaseSync;

/** Pragma → valor esperado depois de aplicado (como o SQLite devolve na leitura). */
const REQUIRED_PRAGMAS: readonly (readonly [string, string, string | number])[] = [
  // WAL: leitura e escrita ao mesmo tempo, e backup online consistente.
  ['journal_mode', 'WAL', 'wal'],
  // FULL: venda confirmada sobrevive a queda de energia (o servidor não tem nobreak).
  ['synchronous', 'FULL', 2],
  ['foreign_keys', 'ON', 1],
  ['busy_timeout', '5000', 5000],
];

function readPragma(db: Database, name: string): unknown {
  const row = db.prepare(`PRAGMA ${name}`).get();
  return row === undefined ? undefined : Object.values(row)[0];
}

/** Tentativas de abrir: o antivírus ou a cópia para a nuvem solta o arquivo em instantes. */
const OPEN_ATTEMPTS = 6;

const HELD: readonly (number | null)[] = [SQLITE.BUSY, SQLITE.READONLY, SQLITE.CANTOPEN];

/** Abre para ler e gravar; preso por outro programa, espera um pouco e diz o que é. */
export function openDatabase(file: string): Database {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return openOnce(file);
    } catch (error) {
      if (!HELD.includes(sqliteCode(error))) throw error;
      if (attempt >= OPEN_ATTEMPTS) {
        throw new AppError(
          'DB_NOT_WRITABLE',
          `Não consigo gravar no banco de dados (${file}): outro programa está usando o arquivo, ` +
            'ou ele está marcado como "Somente leitura". Feche o outro programa (antivírus, cópia ' +
            'para a nuvem) e inicie o serviço de novo.',
          { cause: error },
        );
      }
      sleepSync(100 * attempt);
    }
  }
}

/**
 * Sem poder gravar no arquivo, o SQLite abre só para leitura e não avisa: o servidor ligava,
 * dizia que estava tudo bem, e todo PIN dava erro até alguém reiniciar o serviço.
 * Só uma gravação mostra; ela é desfeita.
 */
function assertWritable(db: Database): void {
  db.exec('BEGIN IMMEDIATE');
  db.exec('PRAGMA user_version = 0');
  db.exec('ROLLBACK');
}

function openOnce(file: string): Database {
  const db = new DatabaseSync(file);
  try {
    for (const [name, value, expected] of REQUIRED_PRAGMAS) {
      db.exec(`PRAGMA ${name} = ${value}`);
      const actual = readPragma(db, name);
      if (actual !== expected) {
        throw new AppError(
          'DB_PRAGMA_FAILED',
          `O banco não aceitou PRAGMA ${name} = ${value} (ficou ${String(actual)}). ` +
            'O arquivo está numa pasta de rede ou em disco sem suporte?',
        );
      }
    }
    assertWritable(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

let savepointCounter = 0;

/**
 * Executa `work` numa transação de escrita: ou tudo é confirmado, ou nada. Dentro de
 * outra transação, vira um SAVEPOINT: um erro desfaz só a parte interna, e a confirmação
 * fica com a transação de fora.
 */
export function inTransaction<T>(db: Database, work: () => T): T {
  return db.isTransaction ? inSavepoint(db, work) : inNewTransaction(db, work);
}

function inNewTransaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // Alguns erros (disco cheio, por exemplo) já desfazem a transação sozinhos.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function inSavepoint<T>(db: Database, work: () => T): T {
  savepointCounter += 1;
  const name = `pdv_${String(savepointCounter)}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = work();
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    if (db.isTransaction) {
      db.exec(`ROLLBACK TO ${name}`);
      db.exec(`RELEASE ${name}`);
    }
    throw error;
  }
}
