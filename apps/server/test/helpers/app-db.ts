import { afterEach } from 'vitest';
import type { Database } from '../../src/db/connection.ts';
import { openAppDatabase } from '../../src/db/open-app-database.ts';
import { makeTempDir } from './temp-dir.ts';
import { testConfig } from './test-config.ts';

const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) if (db.isOpen) db.close();
});

/** Banco do PDV de verdade (todas as migrações), vazio, numa pasta temporária. */
export function freshAppDatabase(): { db: Database; dataDir: string } {
  const dataDir = makeTempDir();
  const { db } = openAppDatabase(testConfig(dataDir), '0.4.0');
  opened.push(db);
  return { db, dataDir };
}

export function auditActions(db: Database): string[] {
  return (db.prepare('SELECT action FROM audit_log ORDER BY id').all() as { action: string }[]).map(
    (row) => row.action,
  );
}
