// Depois de restaurar: registra na auditoria do banco
// restaurado quem restaurou, quando, qual pacote e qual backup de segurança, e encerra todas
// as sessões (as do backup são de outro momento; todos entram de novo).
import { recordAudit, type Actor } from '../audit/audit.ts';
import { deleteAllSessions } from '../auth/sessions.ts';
import type { Database } from '../db/connection.ts';
import type { RestoredDetails } from './backup-service.ts';

export function recordRestoreInRestoredDatabase(
  actor: Actor,
  packageName: string,
  ip: string | null,
  now: () => Date,
): (db: Database, result: RestoredDetails) => void {
  return (db, result) => {
    deleteAllSessions(db);
    // O banco restaurado pode não ter este usuário (ou ter outro com o mesmo número): aí
    // fica só o nome, sem o vínculo.
    const sameUser =
      actor.userId !== null &&
      db.prepare('SELECT 1 FROM users WHERE id = ? AND name = ?').get(actor.userId, actor.name) !==
        undefined;
    recordAudit(
      db,
      {
        actor: { userId: sameUser ? actor.userId : null, name: actor.name },
        action: 'restore_completed',
        entity: 'backup',
        entityId: packageName,
        details: {
          package: packageName,
          packageCreatedAt: result.restored.createdAt,
          packageAppVersion: result.restored.appVersion,
          safetyBackup: result.safetyBackup?.fileName ?? null,
          damagedFilesDir: result.damagedFilesDir,
        },
        ip,
      },
      now(),
    );
  };
}
