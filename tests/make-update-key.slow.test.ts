// Quem consegue ler a chave que assina o app do caixa. Usa o icacls e o
// PowerShell do Windows numa pasta temporária.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ensureUpdateKey,
  outsidersWithAccess,
  type UpdateKeyFiles,
} from '../scripts/make-update-key.ts';

const ICACLS = 'C:\\Windows\\System32\\icacls.exe';
/** Quem entrou no Windows com qualquer conta, a do servidor da loja (neste mesmo PC) inclusive. */
const ANY_ACCOUNT = 'S-1-5-11';

let dir: string;
let files: UpdateKeyFiles;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pdv-chave-'));
  files = {
    privateKeyFile: join(dir, 'segredos', 'assinatura.pem'),
    publicKeySource: join(dir, 'update-key.ts'),
  };
  // Como na pasta do projeto: qualquer conta lê e muda.
  execFileSync(ICACLS, [dir, '/grant', `*${ANY_ACCOUNT}:(OI)(CI)M`], { stdio: 'pipe' });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('quem consegue ler a chave que assina o app do caixa', () => {
  it('chave nova: só o usuário, o Sistema e os Administradores', () => {
    ensureUpdateKey(files, false);
    expect(outsidersWithAccess(dirname(files.privateKeyFile))).toEqual([]);
    expect(outsidersWithAccess(files.privateKeyFile)).toEqual([]);
    expect(ensureUpdateKey(files, false)).toBe('mantida'); // quem gera a release ainda lê
  }, 30_000);

  it('chave copiada para uma pasta aberta: rodar o script fecha, sem trocar a chave', () => {
    const other = join(dir, 'outra', 'assinatura.pem');
    ensureUpdateKey({ ...files, privateKeyFile: other }, false);
    mkdirSync(dirname(files.privateKeyFile));
    writeFileSync(files.privateKeyFile, readFileSync(other));
    expect(outsidersWithAccess(files.privateKeyFile)).toContain(ANY_ACCOUNT);

    expect(ensureUpdateKey(files, false)).toBe('mantida');
    expect(outsidersWithAccess(dirname(files.privateKeyFile))).toEqual([]);
    expect(outsidersWithAccess(files.privateKeyFile)).toEqual([]);
    expect(readFileSync(files.privateKeyFile)).toEqual(readFileSync(other));
  }, 30_000);
});
