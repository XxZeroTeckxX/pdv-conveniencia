// Arquivos presos por outro programa (antivírus, 7-Zip, cópia para a nuvem) durante a cópia, a
// restauração, a partida e a atualização. Lento: um PowerShell de verdade segura o arquivo.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inlinePackageRunner } from '../src/backups/backup-service.ts';
import { sampleTotals } from './helpers/sample-db.ts';
import { setupBackups } from './helpers/backup-setup.ts';
import { holdFile } from './helpers/hold-file.ts';
import { writeFiles } from './helpers/temp-dir.ts';

describe.skipIf(process.platform !== 'win32')('arquivo preso por outro programa', () => {
  it('a restauração que falha devolve a loja, e não fica "restaurando" para sempre', async () => {
    let release = (): Promise<void> => Promise.resolve();
    const { service, handle, addRows, advance } = setupBackups({
      rows: 5,
      // O antivírus abre o banco que acabou de ser descompactado.
      runTask: async (request) => {
        const manifest = await inlinePackageRunner(request);
        if (request.task === 'inspect') release = await holdFile(request.input.extractTo);
        return manifest;
      },
    });
    const copy = await service.createBackup('manual');
    advance(1);
    addRows(3);
    try {
      await expect(service.restoreFromFile(copy.path)).rejects.toMatchObject({
        code: 'RESTORE_FAILED',
        message: expect.stringContaining('voltou ao estado anterior') as string,
      });
      expect(service.inMaintenance).toBe(false);
      expect(sampleTotals(handle.current).count).toBe(8);
    } finally {
      await release();
    }
  });

  it('a cópia mais antiga presa não faz a nova contar como falha', async () => {
    const problems: string[] = [];
    const { service, advance } = setupBackups({ onProblem: (message) => problems.push(message) });
    const first = await service.createBackup('auto');
    for (let n = 1; n < 6; n += 1) {
      advance(60);
      await service.createBackup('auto');
    }
    const release = await holdFile(first.path);
    try {
      advance(60);
      const seventh = await service.createBackup('auto');
      expect(service.listBackups('auto')[0]?.fileName).toBe(seventh.fileName);
      expect(problems).toEqual([expect.stringContaining('Não consegui apagar')]);
    } finally {
      await release();
    }
    // Solta, sai na próxima.
    advance(60);
    await service.createBackup('auto');
    expect(existsSync(first.path)).toBe(false);
    expect(service.listBackups('auto')).toHaveLength(6);
  });

  it('sobra presa, ou uma pasta em "recebidos", não impede o servidor de partir', async () => {
    const problems: string[] = [];
    const { service } = setupBackups({ onProblem: (message) => problems.push(message) });
    const manual = service.paths.backupDir('manual');
    writeFiles(manual, { 'meio.zip.tmp': 'x', 'outro.zip.tmp': 'y' });
    mkdirSync(join(service.paths.backupsDir, 'recebidos', 'pasta de alguém'), { recursive: true });
    writeFileSync(`${service.paths.dbFile}.antes-da-restauracao`, 'copia antiga');
    const releases = [
      await holdFile(join(manual, 'meio.zip.tmp')),
      await holdFile(`${service.paths.dbFile}.antes-da-restauracao`),
    ];
    try {
      expect(service.cleanupTemporaryFiles()).toBe(1);
      expect(service.checkDatabaseBeforeStart()).toBeNull();
      expect(readdirSync(manual)).toEqual(['meio.zip.tmp']);
      expect(problems).toHaveLength(1);
    } finally {
      for (const release of releases) await release();
    }
  });
});
