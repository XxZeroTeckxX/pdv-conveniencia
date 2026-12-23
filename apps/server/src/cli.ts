// Linha de comando de manutenção (backup, exportação, restauração e PIN esquecido). Usada pelo script de
// atualização e em emergências. Os comandos que mexem no banco exigem o serviço
// parado (trava da pasta de dados).
//
//   node apps/server/src/cli.ts --config <arquivo> <comando> [opções]
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { formatDateTime, isValidPin } from '@pdv/domain';
import { CLI_ACTOR } from './audit/audit.ts';
import { BackupService, inlinePackageRunner, type BackupEntry } from './backups/backup-service.ts';
import { BACKUP_KINDS, KIND_LABELS, type BackupKind } from './backups/manifest.ts';
import { inspectBackupPackage } from './backups/package.ts';
import { recordRestoreInRestoredDatabase } from './backups/restore-audit.ts';
import { findUserByName, listUsers, resetPin } from './users/users.ts';
import { loadConfig, type ServerConfig } from './config.ts';
import { acquireDataDirLock } from './data-dir-lock.ts';
import { dataPaths, ensureDataDirs } from './data-paths.ts';
import { DatabaseHandle } from './db/database-handle.ts';
import { loadMigrations } from './db/migrations.ts';
import { runDevelopmentSeed } from './db/seed.ts';
import { openWithPreUpdateBackup } from './backups/pre-update-backup.ts';
import { assertDatabaseNotEmpty } from './backups/files.ts';
import { AppError } from './errors.ts';
import { cliErrorText } from './cli-errors.ts';
import { APP_VERSION } from './version.ts';

const USAGE = `Uso: node apps/server/src/cli.ts --config <arquivo> <comando> [opções]

Comandos:
  list                              Lista os backups guardados no servidor.
  verify --arquivo <x.zip>          Confere um arquivo de backup sem restaurar nada.
  backup [--tipo manual|pre-update] Cria um backup agora (padrão: manual).
  export --para <x.zip>             Gera um backup completo e salva no caminho indicado.
  restore --arquivo <x.zip> [--banco-danificado]
                                    Restaura o sistema a partir do arquivo. Antes, faz um
                                    backup de segurança do estado atual. Use
                                    --banco-danificado só se o banco atual nem abre: os
                                    arquivos atuais são guardados como estão.
  reset-pin --usuario <nome>        Redefine o PIN de um usuário (ex.: o administrador que
                                    esqueceu o PIN). Pede o PIN novo duas vezes.
  seed                              Só no DEV: cria os dados de exemplo (produtos e
                                    estoque), o que o banco ainda não tiver.

backup, export, restore, reset-pin e seed exigem o serviço do PDV parado.`;

class UsageError extends Error {}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${String(Math.max(1, Math.ceil(bytes / 1024)))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes.toFixed(1).replace('.', ',')} MB`;
}

function describe(entry: BackupEntry): string {
  if (entry.manifest === null) {
    return `  [inválido] ${entry.fileName}: ${entry.problem ?? 'motivo desconhecido'}`;
  }
  const m = entry.manifest;
  return (
    `  ${formatDateTime(m.createdAt)}  ${KIND_LABELS[entry.kind].padEnd(15)}  ` +
    `v${m.appVersion.padEnd(8)}  ${formatSize(entry.sizeBytes).padStart(9)}  ${entry.path}`
  );
}

function createService(config: ServerConfig, database: DatabaseHandle): BackupService {
  const service: BackupService = new BackupService({
    dataDir: config.dataDir,
    environment: config.environment,
    appVersion: APP_VERSION,
    migrations: loadMigrations(),
    database,
    // Com migrações pendentes, faz o backup pré-atualização antes.
    openDatabase: () =>
      openWithPreUpdateBackup(config, APP_VERSION, service, (message) => {
        console.log(message);
      }).db,
    runTask: inlinePackageRunner,
  });
  return service;
}

/**
 * Pede o PIN novo duas vezes (entrada padrão) e confere. Lê linha a linha pelo iterador, que
 * guarda as linhas já recebidas: com a entrada num pipe, as duas chegam de uma vez.
 */
async function askNewPin(): Promise<string> {
  const input = createInterface({ input: process.stdin, terminal: false });
  const lines = input[Symbol.asyncIterator]();
  const ask = async (prompt: string): Promise<string> => {
    process.stdout.write(prompt);
    const next = await lines.next();
    if (next.done === true) throw new AppError('PIN_MISSING', 'Nenhum PIN informado. Nada mudou.');
    return next.value.trim();
  };
  try {
    const first = await ask('PIN novo (4 dígitos): ');
    if (!isValidPin(first)) throw new AppError('PIN_INVALID', 'O PIN tem 4 números.');
    const second = await ask('Repita o PIN novo: ');
    if (second !== first) {
      throw new AppError('PIN_MISMATCH', 'Os dois PINs não conferem. Nada mudou.');
    }
    process.stdout.write('\n');
    return first;
  } finally {
    input.close();
  }
}

/** Roda `work` com a trava da pasta de dados e o banco fechado no fim. */
async function withLockedService<T>(
  config: ServerConfig,
  openCurrent: boolean,
  work: (service: BackupService, database: DatabaseHandle) => Promise<T>,
): Promise<T> {
  ensureDataDirs(dataPaths(config.dataDir));
  const lock = acquireDataDirLock(config.dataDir, 'linha de comando');
  const database = new DatabaseHandle(null);
  try {
    const service = createService(config, database);
    if (openCurrent) {
      database.replace(
        openWithPreUpdateBackup(config, APP_VERSION, service, (message) => {
          console.log(message);
        }).db,
      );
    }
    return await work(service, database);
  } finally {
    database.close();
    lock.release();
  }
}

function requireDatabase(config: ServerConfig): void {
  const { dbFile } = dataPaths(config.dataDir);
  if (!existsSync(dbFile)) {
    throw new AppError('BACKUP_NO_DATABASE', `Não há banco de dados em ${config.dataDir}.`);
  }
  assertDatabaseNotEmpty(dbFile);
}

async function run(argv: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      config: { type: 'string' },
      tipo: { type: 'string' },
      para: { type: 'string' },
      arquivo: { type: 'string' },
      'banco-danificado': { type: 'boolean' },
      usuario: { type: 'string' },
      ajuda: { type: 'boolean' },
    },
    allowPositionals: true,
  });
  const command = positionals[0];
  if (values.ajuda === true || command === undefined) throw new UsageError(USAGE);
  if (values.config === undefined) throw new UsageError(`Falta --config.\n\n${USAGE}`);
  const config = loadConfig(values.config);

  switch (command) {
    case 'list': {
      const service = createService(config, new DatabaseHandle(null));
      for (const kind of BACKUP_KINDS) {
        const entries = service.listBackups(kind);
        console.log(`${KIND_LABELS[kind]} (${String(entries.length)}):`);
        for (const entry of entries) console.log(describe(entry));
      }
      return;
    }
    case 'verify': {
      if (values.arquivo === undefined) throw new UsageError('Informe --arquivo <x.zip>.');
      const workDir = mkdtempSync(join(tmpdir(), 'pdv-verificacao-'));
      try {
        const manifest = inspectBackupPackage({
          packageFile: resolve(values.arquivo),
          extractTo: join(workDir, 'banco.sqlite'),
          expectedEnvironment: config.environment,
          migrations: loadMigrations(),
        });
        console.log('Backup íntegro e compatível com esta versão do programa.');
        console.log(`  Criado em: ${formatDateTime(manifest.createdAt)}`);
        console.log(
          `  Tipo: ${KIND_LABELS[manifest.kind]} · versão do programa: ${manifest.appVersion}`,
        );
        console.log(`  Tabelas: ${JSON.stringify(manifest.tableCounts)}`);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
      return;
    }
    case 'backup': {
      const kind = (values.tipo ?? 'manual') as BackupKind;
      if (kind !== 'manual' && kind !== 'pre-update') {
        throw new UsageError('--tipo aceita só "manual" ou "pre-update".');
      }
      requireDatabase(config);
      const entry = await withLockedService(config, true, (service) => service.createBackup(kind));
      console.log(`Backup criado: ${entry.path}`);
      return;
    }
    case 'export': {
      if (values.para === undefined) throw new UsageError('Informe --para <x.zip>.');
      const destination = resolve(values.para);
      requireDatabase(config);
      const entry = await withLockedService(config, true, (service) =>
        service.exportTo(destination),
      );
      console.log(`Exportado: ${entry.path}`);
      return;
    }
    case 'restore': {
      if (values.arquivo === undefined) throw new UsageError('Informe --arquivo <x.zip>.');
      const packageFile = resolve(values.arquivo);
      const result = await withLockedService(config, false, (service) =>
        service.restoreFromFile(packageFile, {
          currentDatabaseDamaged: values['banco-danificado'] === true,
          // Também pela linha de comando, a restauração fica na auditoria do banco restaurado.
          afterRestore: recordRestoreInRestoredDatabase(
            CLI_ACTOR,
            basename(packageFile),
            null,
            () => new Date(),
          ),
        }),
      );
      console.log(`Restaurado o backup de ${formatDateTime(result.restored.createdAt)}.`);
      if (result.safetyBackup) console.log(`Backup de segurança: ${result.safetyBackup.path}`);
      if (result.damagedFilesDir) {
        console.log(`Arquivos do banco danificado guardados em: ${result.damagedFilesDir}`);
      }
      return;
    }
    case 'reset-pin': {
      const name = values.usuario;
      if (name === undefined) throw new UsageError('Informe --usuario <nome>.');
      requireDatabase(config);
      const pin = await askNewPin();
      const user = await withLockedService(config, true, async (_service, database) => {
        const db = database.current;
        const found = findUserByName(db, name);
        if (found === null) {
          const names = listUsers(db).map((u) => u.name);
          throw new AppError(
            'USER_NOT_FOUND',
            `Usuário não encontrado: ${name}. Usuários: ${names.join(', ') || '(nenhum)'}.`,
          );
        }
        await resetPin(db, found.id, pin, CLI_ACTOR, new Date());
        return found;
      });
      console.log(`PIN de ${user.name} redefinido.`);
      if (!user.active) console.log('Atenção: esse usuário está desativado.');
      return;
    }
    case 'seed': {
      requireDatabase(config);
      const created = await withLockedService(config, true, (_service, database) => {
        const db = database.current;
        const count = (table: string): number =>
          Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
        const before = {
          products: count('products'),
          entries: count('stock_entries'),
          sales: count('sales'),
        };
        runDevelopmentSeed(db, config);
        return Promise.resolve({
          products: count('products') - before.products,
          entries: count('stock_entries') - before.entries,
          sales: count('sales') - before.sales,
        });
      });
      if (created.products === 0 && created.entries === 0 && created.sales === 0) {
        console.log('O banco já tem dados de exemplo: nada foi criado.');
      } else {
        console.log(
          `Dados de exemplo criados: ${String(created.products)} produtos, ` +
            `${String(created.entries)} entradas de estoque e ${String(created.sales)} vendas.`,
        );
      }
      return;
    }
    default:
      throw new UsageError(`Comando desconhecido: ${command}\n\n${USAGE}`);
  }
}

run(process.argv.slice(2)).then(
  () => {
    process.exit(0);
  },
  (error: unknown) => {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exit(2);
    }
    console.error(cliErrorText(error));
    process.exit(1);
  },
);
