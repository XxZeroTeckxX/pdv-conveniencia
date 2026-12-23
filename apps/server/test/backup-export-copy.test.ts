// Exportação cuja cópia sai ruim no destino (pendrive com defeito, pasta do Drive que corta o
// arquivo): o arquivo ruim não pode ficar lá, com o nome escolhido.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { setupBackups } from './helpers/backup-setup.ts';
import { makeTempDir } from './helpers/temp-dir.ts';

const copy = vi.hoisted(() => ({ truncate: false }));

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    copyFileSync: (from: string, to: string, mode?: number) => {
      real.copyFileSync(from, to, mode);
      if (copy.truncate) {
        const bytes = real.readFileSync(to);
        real.writeFileSync(to, bytes.subarray(0, Math.floor(bytes.length / 2)));
      }
    },
  };
});

describe('exportação com cópia ruim', () => {
  it('apaga o arquivo ruim do destino e explica', async () => {
    const { service } = setupBackups({ rows: 20 });
    const destination = join(makeTempDir(), 'pdv-exportacao.zip');
    copy.truncate = true;
    try {
      await expect(service.exportTo(destination)).rejects.toMatchObject({
        code: 'EXPORT_FAILED',
      });
    } finally {
      copy.truncate = false;
    }
    expect(existsSync(destination)).toBe(false);
    // Sem a cópia ruim, a mesma exportação funciona.
    await service.exportTo(destination);
    expect(readFileSync(destination).length).toBeGreaterThan(0);
  });
});
