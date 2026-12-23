// Referência trocável para o banco aberto: na restauração, o servidor fecha o banco, troca
// o arquivo e abre de novo, sem reiniciar. Quem usa o banco sempre pede `current`.
import { AppError } from '../errors.ts';
import type { Database } from './connection.ts';

export class DatabaseHandle {
  #db: Database | null;

  constructor(db: Database | null) {
    this.#db = db;
  }

  get isOpen(): boolean {
    return this.#db !== null;
  }

  get current(): Database {
    if (this.#db === null) {
      throw new AppError('DB_UNAVAILABLE', 'O banco de dados está fechado no momento.');
    }
    return this.#db;
  }

  /** Fecha o banco atual (se houver) e passa a usar `next`. */
  replace(next: Database | null): void {
    if (this.#db !== null && this.#db !== next && this.#db.isOpen) this.#db.close();
    this.#db = next;
  }

  close(): void {
    this.replace(null);
  }
}
