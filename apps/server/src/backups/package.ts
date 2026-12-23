// Pacote de backup: um .zip com manifest.json (primeiro, sem compressão) e database.sqlite.
// As funções daqui são síncronas e pesadas: o servidor as roda num worker (backup-worker.ts)
// para não travar as vendas; a linha de comando e os testes podem chamá-las direto.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { ENVIRONMENTS, type Environment } from '../config.ts';
import { getMigrationStatus, type Migration } from '../db/migrations.ts';
import { AppError, fileReadReason } from '../errors.ts';
import { removeLeftover, writeFileDurably } from './files.ts';
import {
  DATABASE_ENTRY,
  MANIFEST_ENTRY,
  manifestSchema,
  PACKAGE_FORMAT_VERSION,
  type BackupKind,
  type BackupManifest,
} from './manifest.ts';
import { readZipEntry, zipEntries, type ZipEntry } from './zip-directory.ts';

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function isEnvironment(value: string): value is Environment {
  return (ENVIRONMENTS as readonly string[]).includes(value);
}

function sqlString(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

export interface DatabaseFileInfo {
  environment: string;
  installationId: string;
  schemaVersion: number;
  tableCounts: Record<string, number>;
}

/** Confere a integridade de um arquivo de banco do PDV e lê o que o manifesto precisa. */
export function inspectDatabaseFile(file: string): DatabaseFileInfo {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch (error) {
    throw new AppError('BACKUP_INTEGRITY', 'O banco do backup não abre.', { cause: error });
  }
  try {
    let problems: string[];
    try {
      problems = db
        .prepare('PRAGMA integrity_check')
        .all()
        .map((row) => String(row.integrity_check));
      if (db.prepare('PRAGMA foreign_key_check').all().length > 0) {
        problems.push('referências quebradas entre tabelas');
      }
    } catch (error) {
      throw new AppError('BACKUP_INTEGRITY', 'O banco do backup está danificado.', {
        cause: error,
      });
    }
    if (problems.length !== 1 || problems[0] !== 'ok') {
      throw new AppError(
        'BACKUP_INTEGRITY',
        `O banco do backup está danificado: ${problems.slice(0, 3).join('; ')}`,
      );
    }

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => String(row.name));
    if (!tables.includes('meta') || !tables.includes('schema_migrations')) {
      throw new AppError('BACKUP_NOT_PDV', 'O arquivo não é um banco do PDV.');
    }
    const metaValue = (key: string): string | null => {
      const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
      return row === undefined ? null : String(row.value);
    };
    const environment = metaValue('environment');
    const installationId = metaValue('installation_id');
    if (environment === null || installationId === null) {
      throw new AppError('BACKUP_NOT_PDV', 'O banco do backup não tem a identificação do PDV.');
    }
    const versionRow = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
    const tableCounts: Record<string, number> = {};
    for (const table of tables) {
      const row = db.prepare(`SELECT COUNT(*) AS n FROM "${table.replaceAll('"', '""')}"`).get();
      tableCounts[table] = Number(row?.n ?? 0);
    }
    return {
      environment,
      installationId,
      schemaVersion: Number(versionRow?.version ?? 0),
      tableCounts,
    };
  } finally {
    db.close();
  }
}

export interface PackageContents {
  manifest: BackupManifest;
  database: Uint8Array;
}

function parseManifest(text: string, origin: string): BackupManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new AppError('BACKUP_CORRUPTED', `Manifesto ilegível em ${origin}.`, { cause: error });
  }
  const result = manifestSchema.safeParse(raw);
  if (!result.success) {
    throw new AppError('BACKUP_CORRUPTED', `Manifesto inválido em ${origin}.`);
  }
  return result.data;
}

/**
 * Erro de leitura do arquivo (não do conteúdo): caminho errado ou pasta não são "backup
 * corrompido", que assustaria quem digitou o caminho numa emergência.
 */
export function backupFileReadError(file: string, error: unknown): AppError {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT') {
    return new AppError('BACKUP_FILE_NOT_FOUND', `Arquivo não encontrado: ${file}`, {
      cause: error,
    });
  }
  if (code === 'EISDIR') {
    return new AppError(
      'BACKUP_NOT_A_FILE',
      `Isto é uma pasta, não um arquivo de backup: ${file}`,
      {
        cause: error,
      },
    );
  }
  return new AppError(
    'BACKUP_FILE_UNREADABLE',
    `Não deu para ler o arquivo (${fileReadReason(error)}): ${file}`,
    { cause: error },
  );
}

function readingFile<T>(file: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw backupFileReadError(file, error);
  }
}

function notAZip(cause?: unknown): AppError {
  return new AppError('BACKUP_CORRUPTED', 'O arquivo de backup está corrompido ou não é um .zip.', {
    cause,
  });
}

function missingParts(): AppError {
  return new AppError('BACKUP_CORRUPTED', 'O arquivo não é um backup do PDV (faltam partes).');
}

/**
 * O manifesto na lista do .zip. Um .zip de outra coisa é recusado aqui, pela lista: carregar e
 * descompactar 1 GB de fotos para descobrir parava o servidor por 12 segundos.
 */
function manifestEntry(file: string): ZipEntry {
  const entries = readingFile(file, () => zipEntries(file));
  if (entries === null) throw notAZip();
  const manifest = entries.find((entry) => entry.name === MANIFEST_ENTRY);
  if (manifest === undefined || !entries.some((entry) => entry.name === DATABASE_ENTRY)) {
    throw missingParts();
  }
  return manifest;
}

/** Lê o pacote inteiro e confere o SHA-256 e o tamanho do banco contra o manifesto. */
export function readPackage(file: string): PackageContents {
  manifestEntry(file);
  const bytes = readingFile(file, () => readFileSync(file));
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: ({ name }) => name === MANIFEST_ENTRY || name === DATABASE_ENTRY,
    });
  } catch (error) {
    throw notAZip(error);
  }
  const manifestBytes = entries[MANIFEST_ENTRY];
  const database = entries[DATABASE_ENTRY];
  if (manifestBytes === undefined || database === undefined) throw missingParts();
  const manifest = parseManifest(strFromU8(manifestBytes), file);
  if (
    database.length !== manifest.database.sizeBytes ||
    sha256Hex(database) !== manifest.database.sha256
  ) {
    throw new AppError(
      'BACKUP_CORRUPTED',
      'O banco dentro do backup não confere com o manifesto (arquivo alterado ou corrompido).',
    );
  }
  return { manifest, database };
}

/** O manifesto tem uns 2 KB; mais que isto não é um. */
const MAX_MANIFEST_BYTES = 64 * 1024;

/**
 * Lê só o manifesto, sem carregar nem descompactar o banco. É o que a lista das cópias usa a
 * cada consulta, então tem que ser leve com qualquer arquivo que esteja na pasta.
 */
export function readManifest(file: string): BackupManifest {
  const entry = manifestEntry(file);
  const bytes = readingFile(file, () => readZipEntry(file, entry, MAX_MANIFEST_BYTES));
  if (bytes === null) throw new AppError('BACKUP_CORRUPTED', `Manifesto ilegível em ${file}.`);
  return parseManifest(bytes.toString('utf8'), file);
}

export interface BuildPackageInput {
  sourceDbFile: string;
  /** Pasta para o arquivo temporário da cópia (mesmo disco dos dados). */
  workDir: string;
  /** Onde gravar o .zip (o chamador renomeia para o nome final depois). */
  outputFile: string;
  kind: BackupKind;
  appVersion: string;
  createdAt: string;
}

/**
 * Gera o pacote: cópia consistente do banco (VACUUM INTO, que lê um retrato fixo mesmo com
 * escritas acontecendo), integridade da cópia, SHA-256, zip gravado com fsync e relido para
 * conferência. Se qualquer passo falhar, o pacote não é entregue.
 */
export function buildBackupPackage(input: BuildPackageInput): BackupManifest {
  const snapshot = join(input.workDir, `retrato-${randomUUID()}.sqlite.tmp`);
  try {
    const source = new DatabaseSync(input.sourceDbFile, { readOnly: true });
    try {
      source.exec(`VACUUM INTO ${sqlString(snapshot)}`);
    } finally {
      source.close();
    }
    const info = inspectDatabaseFile(snapshot);
    const environment = info.environment;
    if (!isEnvironment(environment)) {
      throw new AppError('BACKUP_NOT_PDV', `Ambiente desconhecido no banco: ${environment}`);
    }
    const database = readFileSync(snapshot);
    const manifest: BackupManifest = {
      formatVersion: PACKAGE_FORMAT_VERSION,
      app: 'pdv-conveniencia',
      appVersion: input.appVersion,
      schemaVersion: info.schemaVersion,
      environment,
      installationId: info.installationId,
      kind: input.kind,
      createdAt: input.createdAt,
      database: { sha256: sha256Hex(database), sizeBytes: database.length },
      tableCounts: info.tableCounts,
    };
    const zipped = zipSync({
      [MANIFEST_ENTRY]: [strToU8(JSON.stringify(manifest, null, 2)), { level: 0 }],
      [DATABASE_ENTRY]: [database, { level: 6 }],
    });
    writeFileDurably(input.outputFile, zipped);
    const reread = readPackage(input.outputFile);
    if (reread.manifest.database.sha256 !== manifest.database.sha256) {
      throw new AppError('BACKUP_CORRUPTED', 'A releitura do backup não conferiu.');
    }
    return manifest;
  } catch (error) {
    removeLeftover(input.outputFile);
    throw error;
  } finally {
    // O que ficar preso, a próxima partida apaga.
    removeLeftover(snapshot);
  }
}

export interface InspectPackageInput {
  packageFile: string;
  /** Onde extrair o banco (temporário, no mesmo disco dos dados). */
  extractTo: string;
  expectedEnvironment: Environment;
  migrations: readonly Migration[];
}

/**
 * Confere tudo antes de uma restauração: zip, SHA-256, integridade, identificação do PDV,
 * ambiente e compatibilidade de versão (esquema igual ou anterior, migrações iguais às do
 * programa). Deixa o banco extraído em `extractTo` se estiver tudo certo.
 */
export function inspectBackupPackage(input: InspectPackageInput): BackupManifest {
  try {
    const { manifest, database } = readPackage(input.packageFile);
    writeFileDurably(input.extractTo, database);
    const info = inspectDatabaseFile(input.extractTo);
    if (
      info.environment !== manifest.environment ||
      info.schemaVersion !== manifest.schemaVersion
    ) {
      throw new AppError('BACKUP_CORRUPTED', 'O banco não confere com o manifesto do backup.');
    }
    if (manifest.environment !== input.expectedEnvironment) {
      throw new AppError(
        'BACKUP_WRONG_ENVIRONMENT',
        `Este backup é do ambiente "${manifest.environment}" e não pode ser restaurado em ` +
          `"${input.expectedEnvironment}".`,
      );
    }
    const db = new DatabaseSync(input.extractTo);
    try {
      getMigrationStatus(db, input.migrations);
    } finally {
      db.close();
    }
    return manifest;
  } catch (error) {
    removeLeftover(input.extractTo);
    throw error;
  }
}
