import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { DATABASE_ENTRY, MANIFEST_ENTRY, type BackupManifest } from '../src/backups/manifest.ts';
import {
  backupFileReadError,
  buildBackupPackage,
  inspectBackupPackage,
  readManifest,
  readPackage,
  sha256Hex,
} from '../src/backups/package.ts';
import { runPackageTask } from '../src/backups/worker-protocol.ts';
import type { Database } from '../src/db/connection.ts';
import { loadMigrations } from '../src/db/migrations.ts';
import { createSampleDatabase } from './helpers/sample-db.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';

const opened: Database[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
});

function sample(rows = 50, environment: 'test' | 'production' = 'test') {
  const dataDir = makeTempDir();
  const result = createSampleDatabase(dataDir, rows, environment);
  opened.push(result.db);
  return { ...result, dataDir };
}

function build(dbFile: string, dir: string, kind: BackupManifest['kind'] = 'manual') {
  const outputFile = join(dir, 'backup.zip');
  const manifest = buildBackupPackage({
    sourceDbFile: dbFile,
    workDir: dir,
    outputFile,
    kind,
    appVersion: '0.2.0',
    createdAt: '2026-12-18T21:00:00.000Z',
  });
  return { manifest, outputFile };
}

/** Monta um .zip com manifesto e banco à vontade, para simular arquivos adulterados. */
function writePackage(file: string, manifest: unknown, database: Uint8Array, manifestLevel = 0) {
  writeFileSync(
    file,
    zipSync({
      [MANIFEST_ENTRY]: [strToU8(JSON.stringify(manifest)), { level: manifestLevel as 0 | 6 }],
      [DATABASE_ENTRY]: [database, { level: 6 }],
    }),
  );
}

describe('geração do pacote de backup', () => {
  it('gera manifesto completo e banco íntegro com os mesmos dados', () => {
    const { dbFile } = sample(50);
    const dir = makeTempDir();
    const { manifest, outputFile } = build(dbFile, dir);

    expect(manifest).toMatchObject({
      formatVersion: 1,
      app: 'pdv-conveniencia',
      appVersion: '0.2.0',
      schemaVersion: loadMigrations().length,
      environment: 'test',
      kind: 'manual',
      createdAt: '2026-12-18T21:00:00.000Z',
    });
    expect(manifest.tableCounts).toMatchObject({
      sample: 50,
      meta: 3,
      schema_migrations: loadMigrations().length,
    });

    const { database } = readPackage(outputFile);
    expect(sha256Hex(database)).toBe(manifest.database.sha256);
    const restoredFile = join(dir, 'conferencia.sqlite');
    writeFileSync(restoredFile, database);
    const copy = new DatabaseSync(restoredFile, { readOnly: true });
    try {
      expect(
        copy.prepare('SELECT COUNT(*) AS n, SUM(amount_cents) AS s FROM sample').get(),
      ).toEqual({
        n: 50,
        s: 7 * ((50 * 51) / 2),
      });
    } finally {
      copy.close();
    }
  });

  it('o manifesto é a primeira entrada, sem compressão, e é lido sem descompactar o banco', () => {
    const { dbFile } = sample();
    const { manifest, outputFile } = build(dbFile, makeTempDir());
    const head = readFileSync(outputFile);
    expect(head.readUInt32LE(0)).toBe(0x04034b50);
    expect(head.readUInt16LE(8)).toBe(0); // sem compressão
    expect(head.toString('utf8', 30, 30 + head.readUInt16LE(26))).toBe(MANIFEST_ENTRY);
    expect(readManifest(outputFile)).toEqual(manifest);
  });

  it('lê o manifesto mesmo de um zip montado de outro jeito (compressão no manifesto)', () => {
    const { dbFile } = sample();
    const dir = makeTempDir();
    const { manifest, outputFile } = build(dbFile, dir);
    const { database } = readPackage(outputFile);
    const other = join(dir, 'outro.zip');
    writePackage(other, manifest, database, 6);
    expect(readManifest(other)).toEqual(manifest);
  });

  it('para ler o manifesto ou recusar um .zip de outra coisa, não descompacta o resto', () => {
    const dir = makeTempDir();
    const { dbFile } = sample(5);
    const { manifest, outputFile } = build(dbFile, dir);
    // Estraga só o conteúdo comprimido: se alguém o descompactar, dá erro de .zip corrompido.
    const spoil = (file: string, name: string): void => {
      const bytes = readFileSync(file);
      bytes.fill(0xff, bytes.indexOf(name) + name.length, bytes.indexOf(name) + name.length + 40);
      writeFileSync(file, bytes);
    };
    const remade = join(dir, 'montado-de-novo.zip');
    writePackage(remade, manifest, readPackage(outputFile).database, 6);
    spoil(remade, DATABASE_ENTRY);
    expect(readManifest(remade)).toEqual(manifest);

    const photos = join(dir, 'fotos.zip');
    writeFileSync(
      photos,
      zipSync({ 'IMG_1.jpg': new Uint8Array(5000), 'IMG_2.jpg': strToU8('x') }),
    );
    spoil(photos, 'IMG_1.jpg');
    for (const read of [readManifest, readPackage]) {
      expect(() => read(photos)).toThrow('O arquivo não é um backup do PDV (faltam partes).');
    }
  });

  it('cópia cortada no fim não aparece como boa na lista', () => {
    const dir = makeTempDir();
    const { dbFile } = sample(5);
    const { outputFile } = build(dbFile, dir);
    const bytes = readFileSync(outputFile);
    writeFileSync(outputFile, bytes.subarray(0, bytes.length - 30));
    expect(() => readManifest(outputFile)).toThrow(/corrompido/);
  });

  it('não deixa arquivos temporários para trás', () => {
    const { dbFile } = sample();
    const dir = makeTempDir();
    build(dbFile, dir);
    const leftovers = readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    expect(leftovers).toEqual([]);
  });

  it('roda num worker e devolve o mesmo manifesto', async () => {
    const { dbFile } = sample(20);
    const dir = makeTempDir();
    const manifest = await runPackageTask({
      task: 'build',
      input: {
        sourceDbFile: dbFile,
        workDir: dir,
        outputFile: join(dir, 'w.zip'),
        kind: 'auto',
        appVersion: '0.2.0',
        createdAt: '2026-12-18T21:00:00.000Z',
      },
    });
    expect(manifest.kind).toBe('auto');
    expect(manifest.tableCounts.sample).toBe(20);
    expect(readManifest(join(dir, 'w.zip'))).toEqual(manifest);
  });

  it('o worker devolve o erro com o código original', async () => {
    const dir = makeTempDir();
    await expect(
      runPackageTask({
        task: 'inspect',
        input: {
          packageFile: join(dir, 'nao-existe.zip'),
          extractTo: join(dir, 'x.sqlite'),
          expectedEnvironment: 'test',
          migrations: [],
        },
      }),
    ).rejects.toMatchObject({ code: 'BACKUP_FILE_NOT_FOUND' });
  });

  it('ignora mensagens do worker que não são a resposta', async () => {
    // No `npm run dev` o servidor roda com --watch, e o Node avisa pelo mesmo canal os
    // módulos que o worker carrega. Antes, essa mensagem era tomada como resposta e o
    // backup falhava com um erro sem código e sem mensagem.
    const noisy = new URL('./fixtures/noisy-worker.js', import.meta.url);
    const request = { task: 'build', input: {} } as unknown as Parameters<typeof runPackageTask>[0];
    await expect(runPackageTask(request, noisy)).resolves.toEqual({ task: 'build' });
  });
});

describe('verificação antes de restaurar', () => {
  function inspect(packageFile: string, environment: 'test' | 'production' = 'test') {
    const extractTo = join(makeTempDir(), 'extraido.sqlite');
    const manifest = inspectBackupPackage({
      packageFile,
      extractTo,
      expectedEnvironment: environment,
      migrations: loadMigrations(),
    });
    return { manifest, extractTo };
  }

  it('aceita um pacote bom e deixa o banco extraído', () => {
    const { dbFile } = sample();
    const { outputFile } = build(dbFile, makeTempDir());
    const { manifest, extractTo } = inspect(outputFile);
    expect(manifest.environment).toBe('test');
    expect(existsSync(extractTo)).toBe(true);
  });

  it('recusa arquivo corrompido (byte trocado no meio)', () => {
    const { dbFile } = sample(500);
    const { outputFile } = build(dbFile, makeTempDir());
    const bytes = readFileSync(outputFile);
    const middle = Math.floor(bytes.length / 2);
    bytes[middle] = (bytes[middle] ?? 0) ^ 0xff;
    writeFileSync(outputFile, bytes);
    expect(() => inspect(outputFile)).toThrow(
      expect.objectContaining({ code: 'BACKUP_CORRUPTED' }),
    );
  });

  it('recusa banco trocado dentro do pacote (SHA-256 não confere)', () => {
    const { dbFile } = sample();
    const dir = makeTempDir();
    const { manifest, outputFile } = build(dbFile, dir);
    const other = createSampleDatabase(makeTempDir(), 999);
    opened.push(other.db);
    const { outputFile: otherFile } = build(other.dbFile, makeTempDir());
    writePackage(outputFile, manifest, readPackage(otherFile).database);
    expect(() => inspect(outputFile)).toThrow(/não confere com o manifesto/);
  });

  it('recusa banco danificado mesmo com SHA-256 coerente', () => {
    const { dbFile } = sample(2000);
    const dir = makeTempDir();
    const { manifest, outputFile } = build(dbFile, dir);
    const database = Buffer.from(readPackage(outputFile).database);
    database.fill(0xff, 4096 * 2, 4096 * 3); // página 3 inteira estragada
    const tampered = {
      ...manifest,
      database: { sha256: sha256Hex(database), sizeBytes: database.length },
    };
    writePackage(outputFile, tampered, database);
    const extractTo = join(makeTempDir(), 'x.sqlite');
    expect(() =>
      inspectBackupPackage({
        packageFile: outputFile,
        extractTo,
        expectedEnvironment: 'test',
        migrations: loadMigrations(),
      }),
    ).toThrow(expect.objectContaining({ code: 'BACKUP_INTEGRITY' }));
    expect(existsSync(extractTo)).toBe(false);
  });

  it('recusa um banco SQLite qualquer que não é do PDV', () => {
    const dir = makeTempDir();
    const foreign = join(dir, 'outro.sqlite');
    const db = new DatabaseSync(foreign);
    db.exec('CREATE TABLE clientes (id INTEGER PRIMARY KEY)');
    db.close();
    const database = readFileSync(foreign);
    writePackage(
      join(dir, 'p.zip'),
      {
        formatVersion: 1,
        app: 'pdv-conveniencia',
        appVersion: '0.2.0',
        schemaVersion: 1,
        environment: 'test',
        installationId: 'x',
        kind: 'manual',
        createdAt: '2026-12-18T21:00:00.000Z',
        database: { sha256: sha256Hex(database), sizeBytes: database.length },
        tableCounts: {},
      },
      database,
    );
    expect(() => inspect(join(dir, 'p.zip'))).toThrow(
      expect.objectContaining({ code: 'BACKUP_NOT_PDV' }),
    );
  });

  it('recusa backup de outro ambiente', () => {
    const { dbFile } = sample(10, 'production');
    const { outputFile } = build(dbFile, makeTempDir());
    expect(() => inspect(outputFile, 'test')).toThrow(
      expect.objectContaining({ code: 'BACKUP_WRONG_ENVIRONMENT' }),
    );
  });

  it('recusa backup de versão mais nova que o programa', () => {
    // Todas as migrações do programa e mais uma: o banco fica um esquema à frente.
    const real = loadMigrations();
    const files = Object.fromEntries(
      real.map((m) => [`${String(m.version).padStart(4, '0')}_${m.name}.sql`, m.sql]),
    );
    files[`${String(real.length + 1).padStart(4, '0')}_extra.sql`] =
      'CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;';
    const v2 = writeFiles(join(makeTempDir(), 'v2'), files);
    const newer = createSampleDatabase(makeTempDir(), 5, 'test', v2);
    opened.push(newer.db);
    const { outputFile } = build(newer.dbFile, makeTempDir());
    expect(() => inspect(outputFile)).toThrow(
      expect.objectContaining({ code: 'DB_NEWER_THAN_APP' }),
    );
  });

  it('recusa um arquivo que não é zip', () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, 'x.zip'), 'isto não é um zip');
    expect(() => inspect(join(dir, 'x.zip'))).toThrow(
      expect.objectContaining({ code: 'BACKUP_CORRUPTED' }),
    );
    expect(() => readManifest(join(dir, 'x.zip'))).toThrow(
      expect.objectContaining({ code: 'BACKUP_CORRUPTED' }),
    );
  });

  it('arquivo que não existe, ou pasta, não é chamado de corrompido', () => {
    const dir = makeTempDir();
    const missing = join(dir, 'nao-existe.zip');
    for (const read of [() => inspect(missing), () => readManifest(missing)]) {
      expect(read).toThrow(
        expect.objectContaining({
          code: 'BACKUP_FILE_NOT_FOUND',
          message: `Arquivo não encontrado: ${missing}`,
        }),
      );
    }
    for (const read of [() => inspect(dir), () => readManifest(dir)]) {
      expect(read).toThrow(
        expect.objectContaining({
          code: 'BACKUP_NOT_A_FILE',
          message: `Isto é uma pasta, não um arquivo de backup: ${dir}`,
        }),
      );
    }
  });

  it('arquivo que não abre diz o motivo: sem permissão, em uso', () => {
    const erro = (code: string): Error => Object.assign(new Error(code), { code });
    expect(backupFileReadError('E:\\b.zip', erro('EACCES'))).toMatchObject({
      code: 'BACKUP_FILE_UNREADABLE',
      message: 'Não deu para ler o arquivo (sem permissão): E:\\b.zip',
    });
    expect(backupFileReadError('E:\\b.zip', erro('EBUSY')).message).toBe(
      'Não deu para ler o arquivo (em uso por outro programa): E:\\b.zip',
    );
    expect(backupFileReadError('E:\\b.zip', erro('EIO')).message).toBe(
      'Não deu para ler o arquivo (EIO): E:\\b.zip',
    );
  });

  it('pacote ilegível no manifesto é recusado', () => {
    const { dbFile } = sample();
    const dir = makeTempDir();
    const { outputFile } = build(dbFile, dir);
    const entries = unzipSync(readFileSync(outputFile));
    writeFileSync(
      outputFile,
      zipSync({
        [MANIFEST_ENTRY]: [strToU8('{ "formatVersion": 99 }'), { level: 0 }],
        [DATABASE_ENTRY]: entries[DATABASE_ENTRY] ?? new Uint8Array(),
      }),
    );
    expect(() => readManifest(outputFile)).toThrow(/Manifesto inválido/);
  });
});
