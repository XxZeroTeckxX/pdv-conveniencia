// Ponto de entrada do servidor: node apps/server/src/main.ts --config <arquivo>
//
// --controle-stdin: usado pelo serviço do Windows. O serviço escreve "stop" na
// entrada padrão para pedir um encerramento limpo; se a entrada fechar, também encerra.
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseWallTime } from '@pdv/domain';
import { CASHIER_APP_DIR, WEB_DIR } from './app-layout.ts';
import { BackupScheduler } from './backups/backup-scheduler.ts';
import { BackupService } from './backups/backup-service.ts';
import { configPathFromArgs, loadConfig } from './config.ts';
import { acquireDataDirLock } from './data-dir-lock.ts';
import { dataPaths, ensureDataDirs } from './data-paths.ts';
import { DatabaseHandle } from './db/database-handle.ts';
import { environmentLabel } from './db/environment.ts';
import { loadMigrations } from './db/migrations.ts';
import { openWithPreUpdateBackup } from './backups/pre-update-backup.ts';
import { AppError } from './errors.ts';
import { buildApp } from './http/app.ts';
import { loadCashierApp } from './http/cashier-app-routes.ts';
import { readSettings } from './settings/settings.ts';
import { APP_VERSION } from './version.ts';

/**
 * Ao encerrar: tempo para os pedidos em andamento terminarem e, depois, para um backup. A soma
 * fica abaixo dos 15 s que o serviço do Windows espera antes de matar o processo.
 */
const SHUTDOWN_REQUESTS_WAIT_MS = 3000;
const SHUTDOWN_BACKUP_WAIT_MS = 8000;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const config = loadConfig(configPathFromArgs(args));
  ensureDataDirs(dataPaths(config.dataDir));
  const lock = acquireDataDirLock(config.dataDir, 'servidor');
  const database = new DatabaseHandle(null);
  const startupMessages: string[] = [];
  // Até o log existir, o que há para dizer espera junto com as mensagens da partida.
  let warn = (message: string): void => {
    startupMessages.push(message);
  };
  try {
    const backups: BackupService = new BackupService({
      dataDir: config.dataDir,
      environment: config.environment,
      appVersion: APP_VERSION,
      migrations: loadMigrations(),
      database,
      onProblem: (message) => {
        warn(message);
      },
      openDatabase: () =>
        openWithPreUpdateBackup(config, APP_VERSION, backups, (message) =>
          startupMessages.push(message),
        ).db,
    });
    const leftovers = backups.cleanupTemporaryFiles();
    // Banco sumido: volta o de antes de uma restauração interrompida, ou recusa partir com um
    // banco vazio numa instalação que já tinha dados.
    const recovered = backups.checkDatabaseBeforeStart();
    if (recovered !== null) startupMessages.push(recovered);
    const { db, schemaVersion, appliedMigrations } = openWithPreUpdateBackup(
      config,
      APP_VERSION,
      backups,
      (message) => startupMessages.push(message),
    );
    database.replace(db);
    const finished = backups.finishInterruptedRestore(db);
    if (finished !== null) startupMessages.push(finished);

    // O agendador nasce depois do app (usa o log dele); a tela pergunta o último erro dele.
    let scheduler: BackupScheduler | null = null;
    const app = await buildApp({
      database,
      isInMaintenance: () => backups.inMaintenance,
      environment: config.environment,
      appVersion: APP_VERSION,
      schemaVersion,
      webDir: existsSync(WEB_DIR) ? WEB_DIR : null,
      cashierApp: loadCashierApp(CASHIER_APP_DIR),
      logger: true,
      backups,
      lastAutomaticError: () => scheduler?.lastError ?? null,
    });
    warn = (message) => {
      app.log.warn(message);
    };
    scheduler = new BackupScheduler({
      service: backups,
      // Horários das configurações (padrão 03:00 e 15:00), lidos a cada minuto.
      slots: () => readSettings(database.current).backupTimes.map(parseWallTime),
      log: {
        info: (message) => {
          app.log.info(message);
        },
        error: (message) => {
          app.log.error(message);
        },
      },
    });

    let closing = false;
    const shutdown = (reason: string): void => {
      if (closing) return;
      closing = true;
      app.log.info(`Encerrando (${reason})...`);
      scheduler.stop();
      // Um pedido pela metade (o PC do caixa dormiu, a rede caiu) não acaba nunca: sem cortar,
      // o serviço matava o processo com o banco aberto.
      const cut = setTimeout(() => {
        app.log.warn('Cortando as conexões que não terminaram a tempo.');
        app.server.closeAllConnections();
      }, SHUTDOWN_REQUESTS_WAIT_MS);
      app
        .close()
        .then(() => {
          clearTimeout(cut);
          return backups.whenIdle(SHUTDOWN_BACKUP_WAIT_MS);
        })
        .then((idle) => {
          if (!idle) app.log.warn('Saindo com um backup em andamento; ele será descartado.');
          database.close();
          lock.release();
          process.exit(0);
        })
        .catch((error: unknown) => {
          app.log.error(error);
          lock.release();
          process.exit(1);
        });
    };
    process.once('SIGINT', () => {
      shutdown('SIGINT');
    });
    process.once('SIGTERM', () => {
      shutdown('SIGTERM');
    });
    if (args.includes('--controle-stdin')) {
      const input = createInterface({ input: process.stdin });
      input.on('line', (line) => {
        if (line.trim() === 'stop') shutdown('pedido do serviço do Windows');
      });
      input.on('close', () => {
        shutdown('entrada do serviço fechada');
      });
    }

    await app.listen({ host: config.host, port: config.port });
    for (const message of startupMessages.splice(0)) app.log.info(message);
    app.log.info(
      `PDV ${APP_VERSION} no ambiente de ${environmentLabel(config.environment)}, ` +
        `esquema ${String(schemaVersion)}` +
        (appliedMigrations.length > 0
          ? `, migrações aplicadas: ${appliedMigrations.join(', ')}`
          : '') +
        (leftovers > 0 ? `, ${String(leftovers)} arquivo(s) temporário(s) removido(s)` : ''),
    );
    scheduler.start();
  } catch (error) {
    database.close();
    lock.release();
    throw error;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof AppError ? error.message : String(error);
  console.error(`Não foi possível iniciar o servidor: ${message}`);
  if (!(error instanceof AppError) && error instanceof Error && error.stack) {
    console.error(error.stack);
  }
  process.exit(1);
});
