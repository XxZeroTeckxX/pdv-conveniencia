import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { BACKUP_KINDS, type BackupKind } from './backups/manifest.ts';

/** Onde cada coisa fica dentro da pasta de dados de um ambiente. */
export interface DataPaths {
  dataDir: string;
  dbDir: string;
  dbFile: string;
  backupsDir: string;
  journalFile: string;
  backupDir: (kind: BackupKind) => string;
}

export function dataPaths(dataDir: string): DataPaths {
  const dbDir = join(dataDir, 'db');
  const backupsDir = join(dataDir, 'backups');
  return {
    dataDir,
    dbDir,
    dbFile: join(dbDir, 'pdv.sqlite'),
    backupsDir,
    journalFile: join(backupsDir, 'historico.jsonl'),
    backupDir: (kind) => join(backupsDir, kind),
  };
}

export function ensureDataDirs(paths: DataPaths): void {
  mkdirSync(paths.dbDir, { recursive: true });
  for (const kind of BACKUP_KINDS) mkdirSync(paths.backupDir(kind), { recursive: true });
}
