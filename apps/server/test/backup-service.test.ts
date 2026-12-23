import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { createSession } from '../src/auth/sessions.ts';
import { BackupService } from '../src/backups/backup-service.ts';
import { appendJournal, readJournal } from '../src/backups/journal.ts';
import { readManifest } from '../src/backups/package.ts';
import { runPackageTask } from '../src/backups/worker-protocol.ts';
import { dataPaths } from '../src/data-paths.ts';
import { loadMigrations } from '../src/db/migrations.ts';
import { createUser } from '../src/users/users.ts';
import { startAuthApp } from './helpers/auth-app.ts';
import { setupBackups } from './helpers/backup-setup.ts';
import { sampleTotals } from './helpers/sample-db.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';

const names = (entries: { fileName: string }[]): string[] => entries.map((e) => e.fileName);

describe('criação de backups', () => {
  it('cria backup com nome legível (hora da loja) e registra no histórico', async () => {
    const { service, dataDir } = setupBackups();
    const entry = await service.createBackup('auto');
    // 10:00 UTC = 07:00 em São Paulo
    expect(entry.fileName).toBe('pdv-backup_2026-12-18_070000_auto_v0.2.0.zip');
    expect(entry.manifest?.kind).toBe('auto');
    expect(existsSync(join(dataDir, 'backups', 'auto', entry.fileName))).toBe(true);
    expect(readJournal(dataPaths(dataDir).journalFile)).toMatchObject([
      { event: 'backup_created', kind: 'auto', file: entry.fileName },
    ]);
  });

  it('dois backups no mesmo segundo não sobrescrevem um ao outro', async () => {
    const { service } = setupBackups();
    const first = await service.createBackup('manual');
    const second = await service.createBackup('manual');
    expect(second.fileName).not.toBe(first.fileName);
    expect(service.listBackups('manual')).toHaveLength(2);
  });

  it('fica "ocupado" já no pedido, antes de a operação começar', async () => {
    const { service } = setupBackups();
    expect(service.isBusy).toBe(false);
    const pending = service.createBackup('manual');
    expect(service.isBusy).toBe(true);
    await pending;
    expect(service.isBusy).toBe(false);
  });

  it('sem banco, explica em vez de gerar backup vazio', async () => {
    const { service } = setupBackups({ withDatabase: false });
    await expect(service.createBackup('manual')).rejects.toMatchObject({
      code: 'BACKUP_NO_DATABASE',
    });
  });
});

describe('rotação', () => {
  it('guarda 6 automáticos e remove o mais antigo pela data de criação, não pela do arquivo', async () => {
    const { service, advance } = setupBackups();
    const created: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      created.push((await service.createBackup('auto')).fileName);
      advance(12 * 60);
    }
    // Bagunça as datas dos arquivos: o mais antigo pela criação parece o mais novo no disco.
    const dir = service.paths.backupDir('auto');
    created.forEach((fileName, index) => {
      const fakeTime = new Date(2030, 0, 1 + (created.length - index));
      utimesSync(join(dir, fileName), fakeTime, fakeTime);
    });

    const seventh = await service.createBackup('auto');

    const kept = names(service.listBackups('auto'));
    expect(kept).toHaveLength(6);
    expect(kept).not.toContain(created[0]);
    expect(kept[0]).toBe(seventh.fileName);
    expect(kept).toEqual([seventh.fileName, ...created.slice(1).reverse()]);
  });

  it('cada tipo tem limite próprio: segurança 10, manual 10, pré-atualização 5', async () => {
    const { service, advance } = setupBackups({ rows: 1 });
    for (let i = 0; i < 12; i += 1) {
      await service.createBackup('safety');
      await service.createBackup('manual');
      advance(1);
    }
    for (let i = 0; i < 7; i += 1) {
      await service.createBackup('pre-update');
      advance(1);
    }
    await service.createBackup('auto');
    expect(service.listBackups('safety')).toHaveLength(10);
    expect(service.listBackups('manual')).toHaveLength(10);
    expect(service.listBackups('pre-update')).toHaveLength(5);
    expect(service.listBackups('auto')).toHaveLength(1);
  });

  it('arquivo inválido aparece na lista com o motivo, no fim, e não é apagado sozinho', async () => {
    const { service } = setupBackups();
    const dir = service.paths.backupDir('auto');
    writeFiles(dir, { 'estranho.zip': 'não é zip' });
    for (let i = 0; i < 7; i += 1) await service.createBackup('auto');
    const list = service.listBackups('auto');
    expect(list.at(-1)).toMatchObject({ fileName: 'estranho.zip', manifest: null });
    expect(list.at(-1)?.problem).toMatch(/corrompido|não é um \.zip/);
    expect(list.filter((e) => e.manifest !== null)).toHaveLength(6);
    expect(existsSync(join(dir, 'estranho.zip'))).toBe(true);
  });
});

describe('restauração', () => {
  it('restaurar um antigo mantém os mais novos; o próximo backup vira o mais recente', async () => {
    const { service, handle, advance, addRows } = setupBackups({ rows: 10 });
    const a = await service.createBackup('auto');
    advance(60);
    addRows(10);
    const b = await service.createBackup('auto');
    advance(60);
    addRows(10);
    const c = await service.createBackup('auto');
    advance(60);

    const result = await service.restoreBackup('auto', a.fileName);

    expect(sampleTotals(handle.current).count).toBe(10);
    expect(names(service.listBackups('auto'))).toEqual([c.fileName, b.fileName, a.fileName]);
    expect(result.safetyBackup?.manifest?.tableCounts.sample).toBe(30);
    expect(service.listBackups('safety')).toHaveLength(1);

    advance(60);
    const d = await service.createBackup('auto');
    expect(service.listBackups('auto')[0]?.fileName).toBe(d.fileName);
    expect(d.manifest?.tableCounts.sample).toBe(10);
  });

  it('entra e sai do modo manutenção; o banco continua aberto depois', async () => {
    const { service, handle, maintenanceLog } = setupBackups();
    const backup = await service.createBackup('manual');
    await service.restoreBackup('manual', backup.fileName);
    expect(maintenanceLog).toEqual([true, false]);
    expect(service.inMaintenance).toBe(false);
    expect(handle.isOpen).toBe(true);
  });

  it('pacote ruim é recusado antes de mexer em qualquer coisa', async () => {
    const { service, handle, maintenanceLog, dataDir } = setupBackups({ rows: 25 });
    const backup = await service.createBackup('manual');
    const bytes = readFileSync(backup.path);
    const middle = Math.floor(bytes.length / 2);
    bytes[middle] = (bytes[middle] ?? 0) ^ 0xff;
    writeFileSync(backup.path, bytes);

    await expect(service.restoreBackup('manual', backup.fileName)).rejects.toMatchObject({
      code: 'BACKUP_CORRUPTED',
    });

    expect(sampleTotals(handle.current).count).toBe(25);
    expect(maintenanceLog).toEqual([]);
    expect(service.listBackups('safety')).toHaveLength(0);
    expect(readJournal(dataPaths(dataDir).journalFile).at(-1)).toMatchObject({
      event: 'restore_failed',
    });
  });

  it('falha depois da troca: volta sozinho ao estado anterior', async () => {
    let failNextOpen = false;
    const { service, handle, addRows, dataDir } = setupBackups({
      rows: 10,
      openDatabase: (real) => () => {
        if (failNextOpen) {
          failNextOpen = false;
          throw new Error('falha simulada ao abrir o banco restaurado');
        }
        return real();
      },
    });
    const old = await service.createBackup('manual');
    addRows(5);
    failNextOpen = true;

    await expect(service.restoreBackup('manual', old.fileName)).rejects.toThrow(
      /voltou ao estado anterior: falha simulada/,
    );

    expect(handle.isOpen).toBe(true);
    expect(sampleTotals(handle.current).count).toBe(15);
    expect(service.inMaintenance).toBe(false);
    expect(service.listBackups('safety')).toHaveLength(1);
    const dbDirFiles = readdirSync(dataPaths(dataDir).dbDir);
    expect(dbDirFiles.filter((name) => /antes-da-restauracao|restaurando-/.test(name))).toEqual([]);
  });

  it('aplica as migrações quando o backup é de uma versão anterior', async () => {
    const real0001 = readFileSync(
      join(import.meta.dirname, '..', 'migrations', '0001_init.sql'),
      'utf8',
    );
    const v1 = writeFiles(join(makeTempDir(), 'v1'), { '0001_init.sql': real0001 });
    const v2 = writeFiles(join(makeTempDir(), 'v2'), {
      '0001_init.sql': real0001,
      '0002_extra.sql': 'CREATE TABLE extra (id INTEGER PRIMARY KEY) STRICT;',
    });
    const before = setupBackups({ rows: 12, migrationsDir: v1 });
    const oldBackup = await before.service.createBackup('manual');
    before.handle.close();

    const after = setupBackups({ withDatabase: false, migrationsDir: v2, dataDir: before.dataDir });
    after.handle.replace(null);
    await after.service.restoreFromFile(oldBackup.path);

    const db = after.handle.current;
    expect(sampleTotals(db).count).toBe(12);
    expect(db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()).toEqual({ v: 2 });
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'extra'").get(),
    ).toEqual({ n: 1 });
  });

  it('banco atual danificado: recusa sem a opção e, com ela, guarda os arquivos e restaura', async () => {
    const { service, handle, dataDir } = setupBackups({ rows: 8 });
    const good = await service.createBackup('manual');
    const { dbFile } = dataPaths(dataDir);
    handle.close();
    writeFileSync(dbFile, Buffer.alloc(8192, 0x41));

    await expect(service.restoreBackup('manual', good.fileName)).rejects.toThrow(
      /opção de banco danificado/,
    );
    // O erro chega com o código próprio, para a linha de comando
    // poder indicar --banco-danificado.
    await expect(service.restoreBackup('manual', good.fileName)).rejects.toMatchObject({
      code: 'SAFETY_BACKUP_FAILED',
    });

    const result = await service.restoreBackup('manual', good.fileName, {
      currentDatabaseDamaged: true,
    });
    expect(sampleTotals(handle.current).count).toBe(8);
    expect(result.damagedFilesDir).not.toBeNull();
    expect(readFileSync(join(result.damagedFilesDir ?? '', 'pdv.sqlite'))[0]).toBe(0x41);
  });

  it('nome de arquivo com caminho não escapa da pasta de backups', async () => {
    const { service } = setupBackups();
    await expect(service.restoreBackup('auto', '..\\..\\db\\pdv.sqlite')).rejects.toMatchObject({
      code: 'BACKUP_NOT_FOUND',
    });
  });
});

describe('exportação completa e restauração a partir de arquivo', () => {
  it('exporta para um arquivo e restaura numa instalação nova com os mesmos dados', async () => {
    const original = setupBackups({ rows: 40 });
    const totals = sampleTotals(original.handle.current);
    const destination = join(makeTempDir(), 'pdv-para-o-drive.zip');

    const exported = await original.service.exportTo(destination);

    expect(readManifest(destination)).toEqual(exported.manifest);
    expect(readJournal(original.service.paths.journalFile).at(-1)).toMatchObject({
      event: 'export_created',
      file: destination,
    });

    const fresh = setupBackups({ withDatabase: false });
    const result = await fresh.service.restoreFromFile(destination);
    expect(result.safetyBackup).toBeNull();
    expect(sampleTotals(fresh.handle.current)).toEqual(totals);
  });

  it('não sobrescreve um arquivo que já existe no destino', async () => {
    const { service } = setupBackups();
    const destination = join(writeFiles(makeTempDir(), { 'ja-existe.zip': 'x' }), 'ja-existe.zip');
    await expect(service.exportTo(destination)).rejects.toMatchObject({ code: 'EXPORT_EXISTS' });
  });

  it('destino numa pasta que não existe, ou uma pasta: avisa antes, sem criar backup', async () => {
    const { service } = setupBackups();
    const before = service.listBackups().length;
    const dir = makeTempDir();
    // Letra do pendrive errada: a pasta não existe.
    const missingDir = join(dir, 'pendrive-que-nao-esta', 'backup.zip');
    await expect(service.exportTo(missingDir)).rejects.toMatchObject({
      code: 'EXPORT_FOLDER_MISSING',
      message: `A pasta ${join(dir, 'pendrive-que-nao-esta')} não existe (o pendrive está no PC?). Confira o caminho.`,
    });
    // Só a pasta, sem o nome do arquivo.
    await expect(service.exportTo(dir)).rejects.toMatchObject({
      code: 'EXPORT_IS_FOLDER',
      message: `${dir} é uma pasta: informe também o nome do arquivo, por exemplo ${join(dir, 'pdv-backup.zip')}.`,
    });
    // Nenhum backup a mais no servidor por causa dos pedidos recusados.
    expect(service.listBackups()).toHaveLength(before);
  });

  it('destino sem .zip é recusado antes; falha ao gravar diz o motivo em português', async () => {
    const { service } = setupBackups();
    const dir = makeTempDir();
    const before = service.listBackups().length;
    // "E:\novapasta\" (pasta que não existe, com a barra no fim) chega como E:\novapasta.
    await expect(service.exportTo(join(dir, 'novapasta'))).rejects.toMatchObject({
      code: 'EXPORT_NOT_ZIP',
      message: `O arquivo de destino precisa terminar em .zip, por exemplo ${join(dir, 'novapasta')}.zip.`,
    });
    expect(service.listBackups()).toHaveLength(before);
    // Nome que o Windows não aceita: a cópia falha depois do backup criado.
    const invalid = join(dir, 'nome<invalido>.zip');
    await expect(service.exportTo(invalid)).rejects.toMatchObject({
      code: 'EXPORT_COPY_FAILED',
      message: expect.stringMatching(
        new RegExp(
          `^Não deu para gravar em .+nome<invalido>\\.zip \\(.+\\)\\. O backup ficou no servidor: pdv-backup_`,
        ),
      ) as unknown,
    });
  });
});

describe('manutenção da pasta', () => {
  it('apaga sobras de backup e de restauração interrompidos', () => {
    const { service, dataDir } = setupBackups();
    writeFiles(service.paths.backupDir('auto'), { 'meio-caminho.zip.tmp': 'x' });
    writeFiles(dataPaths(dataDir).dbDir, { 'restaurando-123.sqlite.tmp': 'x' });
    expect(service.cleanupTemporaryFiles()).toBe(2);
    expect(service.cleanupTemporaryFiles()).toBe(0);
  });

  it('também os arquivos que o SQLite deixa ao lado da cópia interrompida', () => {
    const { service, dataDir } = setupBackups();
    writeFiles(service.paths.backupDir('auto'), {
      'retrato-123.sqlite.tmp': 'x',
      'retrato-123.sqlite.tmp-journal': 'x',
      'pdv-backup_2026-12-18_030000_auto_v0.2.0.zip': 'fica',
    });
    writeFiles(dataPaths(dataDir).dbDir, { 'restaurando-123.sqlite.tmp-wal': 'x' });
    expect(service.cleanupTemporaryFiles()).toBe(3);
    expect(readdirSync(service.paths.backupDir('auto'))).toEqual([
      'pdv-backup_2026-12-18_030000_auto_v0.2.0.zip',
    ]);
  });

  it('com o worker de verdade: cria e restaura', async () => {
    const { service, handle, addRows } = setupBackups({ rows: 30, runTask: runPackageTask });
    const backup = await service.createBackup('manual');
    addRows(3);
    await service.restoreBackup('manual', backup.fileName);
    expect(sampleTotals(handle.current).count).toBe(30);
  });
});

describe('banco sumido e restauração interrompida', () => {
  it('banco danificado e a restauração falha depois da troca: os arquivos voltam ao lugar', async () => {
    let failNextOpen = false;
    const { service, handle, dataDir } = setupBackups({
      rows: 8,
      openDatabase: (real) => () => {
        if (failNextOpen) {
          failNextOpen = false;
          throw new Error('falha simulada ao abrir o banco restaurado');
        }
        return real();
      },
    });
    const good = await service.createBackup('manual');
    const { dbFile } = dataPaths(dataDir);
    failNextOpen = true;
    await expect(
      service.restoreBackup('manual', good.fileName, { currentDatabaseDamaged: true }),
    ).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
    // Antes, o pdv.sqlite sumia e a mensagem dizia "voltou ao estado anterior".
    expect(existsSync(dbFile)).toBe(true);
    expect(handle.isOpen).toBe(true);
    expect(sampleTotals(handle.current).count).toBe(8);
  });

  it('erro depois de confirmada a restauração não desfaz a troca', async () => {
    const { service, handle, addRows, dataDir } = setupBackups({ rows: 10 });
    const old = await service.createBackup('manual');
    addRows(5);
    const { journalFile } = dataPaths(dataDir);
    const result = await service.restoreBackup('manual', old.fileName, {
      // O histórico fica impossível de gravar logo depois da troca (disco cheio, travado).
      afterRestore: () => {
        rmSync(journalFile, { force: true });
        mkdirSync(journalFile);
      },
    });
    expect(result.restored.createdAt).toBe(old.manifest?.createdAt);
    expect(handle.isOpen).toBe(true);
    expect(sampleTotals(handle.current).count).toBe(10);
  });

  it('sem pdv.sqlite e com o de antes da restauração: ele volta ao lugar na partida', () => {
    const { service, handle, dataDir } = setupBackups({ rows: 7 });
    const { dbFile } = dataPaths(dataDir);
    handle.close();
    renameSync(dbFile, `${dbFile}.antes-da-restauracao`);
    expect(service.checkDatabaseBeforeStart()).toMatch(/voltou ao lugar/);
    expect(existsSync(dbFile)).toBe(true);
    expect(existsSync(`${dbFile}.antes-da-restauracao`)).toBe(false);
  });

  it('sem pdv.sqlite e com sinais de instalação anterior: recusa partir com banco vazio', async () => {
    const { service, handle, dataDir } = setupBackups({ rows: 7 });
    await service.createBackup('auto');
    handle.close();
    rmSync(dataPaths(dataDir).dbFile);
    expect(() => service.checkDatabaseBeforeStart()).toThrow(
      expect.objectContaining({ code: 'DATABASE_MISSING' }) as Error,
    );
  });

  it('pdv.sqlite de 0 byte é o mesmo que nenhum: não começa uma loja vazia', async () => {
    const { service, handle, dataDir } = setupBackups({ rows: 7 });
    const backup = await service.createBackup('auto');
    handle.close();
    const { dbFile, dbDir } = dataPaths(dataDir);
    writeFileSync(dbFile, '');
    expect(() => service.checkDatabaseBeforeStart()).toThrow(
      expect.objectContaining({
        code: 'DATABASE_MISSING',
        message: expect.stringContaining('está vazio') as unknown,
      }) as Error,
    );
    // A restauração não tenta copiar o vazio antes: guarda os arquivos como estão e volta.
    await service.restoreBackup('auto', backup.fileName);
    expect(sampleTotals(handle.current).count).toBe(7);
    expect(readdirSync(dbDir).some((name) => name.startsWith('danificado-'))).toBe(true);
  });

  it('pdv.sqlite de 0 byte e o de antes da restauração ao lado: ele volta ao lugar', () => {
    const { service, handle, dataDir } = setupBackups({ rows: 7 });
    const { dbFile } = dataPaths(dataDir);
    handle.close();
    renameSync(dbFile, `${dbFile}.antes-da-restauracao`);
    writeFileSync(dbFile, '');
    expect(service.checkDatabaseBeforeStart()).toMatch(/voltou ao lugar/);
    expect(readFileSync(dbFile).length).toBeGreaterThan(0);
  });

  it('primeira instalação (nada ainda): parte normalmente', () => {
    const { service } = setupBackups({ withDatabase: false });
    expect(service.checkDatabaseBeforeStart()).toBeNull();
  });

  it('sobras de uma restauração que trocou o banco só saem depois de ele abrir (B8)', () => {
    const { service, handle, dataDir } = setupBackups({ rows: 3 });
    const { dbFile } = dataPaths(dataDir);
    const aside = `${dbFile}.antes-da-restauracao`;
    writeFileSync(aside, 'copia antiga');
    writeFiles(join(service.paths.backupsDir, 'recebidos'), { 'abc.zip': 'meio envio' });
    // Se o banco novo não abrir, o de antes é o que vale: não pode ter saído ainda.
    expect(service.checkDatabaseBeforeStart()).toBeNull();
    expect(existsSync(aside)).toBe(true);
    expect(service.finishInterruptedRestore(handle.current)).toMatch(/sobrou de uma restauração/);
    expect(existsSync(aside)).toBe(false);
    expect(service.finishInterruptedRestore(handle.current)).toBeNull();
    expect(service.cleanupTemporaryFiles()).toBe(1);
    expect(readdirSync(join(service.paths.backupsDir, 'recebidos'))).toEqual([]);
  });
});

describe('restauração interrompida logo depois da troca', () => {
  it('ao ligar de novo, as sessões da cópia caem e o Histórico conta a restauração', async () => {
    const { database, dataDir, clock } = await startAuthApp({ withBackups: true });
    const db = database.current;
    const id = await createUser(
      db,
      { name: 'Ana', role: 'admin', pin: '2580' },
      SYSTEM_ACTOR,
      clock.time,
    );
    createSession(db, id.id, { ip: '127.0.0.1', userAgent: null }, clock.time);
    const service = new BackupService({
      dataDir,
      environment: 'test',
      appVersion: '1.2.1',
      migrations: loadMigrations(),
      database,
      openDatabase: () => db,
      now: () => clock.time,
    });
    const { journalFile } = dataPaths(dataDir);
    appendJournal(journalFile, {
      at: clock.time.toISOString(),
      event: 'restore_started',
      file: 'pdv-backup_x.zip',
      restore: {
        createdAt: '2026-12-01T21:00:00.000Z',
        appVersion: '1.2.0',
        safetyBackup: 's.zip',
      },
    });
    expect(service.finishInterruptedRestore(db)).toMatch(/interrompida depois da troca/);
    expect(db.prepare('SELECT count(*) AS n FROM auth_sessions').get()).toEqual({ n: 0 });
    const last = db.prepare('SELECT action, details FROM audit_log ORDER BY id DESC LIMIT 1').get();
    expect(last?.action).toBe('restore_completed');
    expect(JSON.parse(String(last?.details))).toMatchObject({
      package: 'pdv-backup_x.zip',
      packageCreatedAt: '2026-12-01T21:00:00.000Z',
      safetyBackup: 's.zip',
    });
    // Uma vez só: na partida seguinte não há mais o que terminar.
    expect(service.finishInterruptedRestore(db)).toBeNull();
  });

  it('com o histórico preso por outro programa, a loja abre assim mesmo', () => {
    const problems: string[] = [];
    const { service, handle } = setupBackups({ onProblem: (message) => problems.push(message) });
    mkdirSync(service.paths.journalFile, { recursive: true });
    expect(service.finishInterruptedRestore(handle.current)).toBeNull();
    expect(problems).toEqual([expect.stringContaining('histórico das cópias')]);
  });
});

describe('dois computadores restaurando ao mesmo tempo', () => {
  it('a segunda não passa por cima da primeira', async () => {
    const { service, handle, addRows, advance } = setupBackups({ rows: 4 });
    const old = await service.createBackup('manual');
    addRows(2);
    advance(1);
    const newer = await service.createBackup('manual');
    addRows(3);
    advance(1);
    const [first, second] = await Promise.allSettled([
      service.restoreBackup('manual', newer.fileName),
      service.restoreBackup('manual', old.fileName),
    ]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ reason: { code: 'RESTORED_MEANWHILE', status: 409 } });
    expect(sampleTotals(handle.current).count).toBe(6);
    // Depois, com calma, dá para restaurar outra vez.
    await service.restoreBackup('manual', old.fileName);
    expect(sampleTotals(handle.current).count).toBe(4);
  });
});

describe('espaço livre no disco', () => {
  it('sem espaço para o backup: recusa antes de gravar qualquer coisa, com mensagem clara', async () => {
    const { service } = setupBackups({ rows: 10, freeBytes: () => 1000 });
    await expect(service.createBackup('manual')).rejects.toMatchObject({
      code: 'BACKUP_NO_SPACE',
      message: expect.stringMatching(/Pouco espaço livre/) as string,
    });
    expect(readdirSync(service.paths.backupDir('manual'))).toEqual([]);
  });

  it('sem espaço para restaurar: recusa antes de mexer no banco', async () => {
    let free = Number.MAX_SAFE_INTEGER;
    const { service, handle, addRows, maintenanceLog } = setupBackups({
      rows: 10,
      freeBytes: () => free,
    });
    const old = await service.createBackup('manual');
    addRows(5);
    free = 1000;
    await expect(service.restoreBackup('manual', old.fileName)).rejects.toMatchObject({
      code: 'BACKUP_NO_SPACE',
    });
    expect(maintenanceLog).toEqual([]);
    expect(sampleTotals(handle.current).count).toBe(15);
  });
});
