import { describe, expect, it } from 'vitest';
import { MAX_RESTORE_FILE_BYTES, restoreFileProblem } from './restore-file.ts';

/** Começo de um .zip cujo primeiro arquivo tem este nome. */
function zipHead(name: string): Uint8Array {
  const head = new Uint8Array(64);
  head.set([0x50, 0x4b, 0x03, 0x04]);
  head[26] = name.length;
  head.set(
    Array.from(name, (letter) => letter.charCodeAt(0)),
    30,
  );
  return head;
}

describe('arquivo escolhido para restaurar', () => {
  it('a cópia do PDV passa, também se alguém a montou de novo', () => {
    expect(restoreFileProblem(5_000_000, zipHead('manifest.json'))).toBeNull();
    expect(restoreFileProblem(5_000_000, zipHead('database.sqlite'))).toBeNull();
    expect(restoreFileProblem(MAX_RESTORE_FILE_BYTES, zipHead('manifest.json'))).toBeNull();
  });

  it('zip de outra coisa, foto, vazio ou cortado no começo: diz que não é uma cópia', () => {
    for (const head of [
      zipHead('IMG_2026.jpg'),
      zipHead('manifest.json.txt'),
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
      new Uint8Array(0),
      zipHead('manifest.json').subarray(0, 29),
    ]) {
      expect(restoreFileProblem(5_000_000, head)).toMatch(/não é uma cópia do PDV/);
    }
  });

  it('maior que 2 GB: diz o limite', () => {
    expect(restoreFileProblem(MAX_RESTORE_FILE_BYTES + 1, zipHead('manifest.json'))).toBe(
      'O arquivo é grande demais (máximo 2 GB).',
    );
  });
});
