// Histórico de backups e restaurações, num arquivo fora do banco: sobrevive a uma
// restauração (o banco volta no tempo, o histórico não). Uma linha JSON por evento.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type JournalEvent =
  | 'backup_created'
  | 'backup_failed'
  | 'backup_removed'
  | 'export_created'
  | 'restore_started'
  | 'restore_completed'
  | 'restore_failed'
  | 'damaged_database_moved'
  | 'database_recovered'
  | 'restore_leftover_removed';

/** O que o Histórico conta de uma restauração, guardado antes de trocar o banco. */
export interface StartedRestore {
  createdAt: string;
  appVersion: string;
  safetyBackup: string | null;
}

export interface JournalEntry {
  at: string;
  event: JournalEvent;
  kind?: string;
  file?: string;
  message?: string;
  /** Só em `restore_started`. */
  restore?: StartedRestore;
}

export function appendJournal(file: string, entry: JournalEntry): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function readJournal(file: string): JournalEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as JournalEntry];
      } catch {
        return [];
      }
    });
}
