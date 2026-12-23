// Backup pré-atualização automático: ao abrir um banco com dados e migrações
// pendentes, o servidor (ou a linha de comando) faz um backup do tipo "pre-update" antes
// de migrar. O backup passa pela verificação de integridade; se falhar, nenhuma migração
// roda e o banco fica como estava.
//
// Não repete: se o backup pré-atualização mais novo já foi feito por esta mesma
// versão, neste mesmo esquema, é porque a tentativa anterior parou numa migração que
// falhou. O servidor não chegou a rodar, então o banco não mudou desde aquele backup.
// Sem essa regra, o serviço do Windows reiniciando o servidor em ciclo gerava um backup por
// tentativa, e a rotação (5) apagava o backup de antes da atualização.
import type { ServerConfig } from '../config.ts';
import { openAppDatabase, type OpenedDatabase } from '../db/open-app-database.ts';
import type { BackupService } from './backup-service.ts';

export function openWithPreUpdateBackup(
  config: ServerConfig,
  appVersion: string,
  backups: BackupService,
  onBackup: (message: string) => void = () => undefined,
  migrationsDir?: string,
): OpenedDatabase {
  return openAppDatabase(config, appVersion, {
    ...(migrationsDir === undefined ? {} : { migrationsDir }),
    beforeMigrations: ({ from, to }) => {
      const newest = backups.listBackups('pre-update').find((entry) => entry.manifest !== null);
      if (newest?.manifest?.appVersion === appVersion && newest.manifest.schemaVersion === from) {
        onBackup(
          `Backup pré-atualização do esquema ${String(from)} já feito por esta versão ` +
            `(${newest.fileName}); a migração anterior não terminou, o banco não mudou: não repete.`,
        );
        return;
      }
      const entry = backups.createBackupNow('pre-update');
      onBackup(
        `Backup pré-atualização antes de migrar o esquema ${String(from)} → ${String(to)}: ` +
          entry.fileName,
      );
    },
  });
}
