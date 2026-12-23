// Release: o instalador do caixa só é gerado de novo quando o app muda.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertSameApp,
  cashierFingerprint,
  findReusableInstaller,
  recordName,
  setupName,
} from '../scripts/cashier-installer.ts';
import { publicKeyText, signManifest } from '../scripts/make-update-key.ts';
import { buildCashierPackage } from '../scripts/release.ts';

// Chave de mentira, só na memória deste teste.
const { privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_KEY = publicKeyText(privateKey);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pdv-release-'));
  dirs.push(dir);
  return dir;
}

function addInstaller(releaseDir: string, versao: string, impressao: string): void {
  const content = Buffer.from(`instalador ${versao}`);
  writeFileSync(join(releaseDir, setupName(versao)), content);
  const manifest = signManifest(
    {
      versao,
      tamanho: content.length,
      sha256: createHash('sha256').update(content).digest('hex'),
    },
    privateKey,
  );
  writeFileSync(join(releaseDir, recordName(versao)), JSON.stringify({ manifest, impressao }));
}

function desktopWith(files: Record<string, string>): string {
  const dir = tempDir();
  const all = {
    'dist/main.cjs': 'codigo',
    'dist/offline/offline.html': 'tela',
    'build/instalador.nsh': 'regras',
    'electron-builder.json': '{}',
    'package.json': '{"electron":"1"}',
    ...files,
  };
  for (const folder of ['dist/offline', 'build']) mkdirSync(join(dir, folder), { recursive: true });
  for (const [name, content] of Object.entries(all)) writeFileSync(join(dir, name), content);
  return dir;
}

describe('impressão digital do app do caixa', () => {
  const base = cashierFingerprint(desktopWith({}));

  it('é a mesma para o mesmo app, em qualquer pasta', () => {
    expect(cashierFingerprint(desktopWith({}))).toBe(base);
  });

  it.each([
    ['o código', 'dist/main.cjs'],
    ['uma tela', 'dist/offline/offline.html'],
    ['o instalador', 'build/instalador.nsh'],
    ['a configuração do empacotador', 'electron-builder.json'],
    ['a versão do Electron', 'package.json'],
  ])('muda quando muda %s', (_name, file) => {
    expect(cashierFingerprint(desktopWith({ [file]: 'outro' }))).not.toBe(base);
  });
});

describe('reaproveitar o instalador', () => {
  it('app igual ao do último lançado: segue o mesmo; app diferente: gera outro', () => {
    const dir = tempDir();
    addInstaller(dir, '1.9.0', 'antigo');
    addInstaller(dir, '1.10.0', 'igual');
    const reused = findReusableInstaller(dir, '1.12.0', 'igual', PUBLIC_KEY);
    expect(reused?.manifest.versao).toBe('1.10.0');
    expect(findReusableInstaller(dir, '1.12.0', 'novo', PUBLIC_KEY)).toBeNull();
    expect(findReusableInstaller(join(dir, 'nada'), '1.12.0', 'igual', PUBLIC_KEY)).toBeNull();
  });

  it('app desfeito volta com versão nova: o caixa já está na do meio', () => {
    // 1.2.0 com o app A, 1.3.0 com o B (que deu problema) e a 1.4.0 volta ao A.
    const dir = tempDir();
    addInstaller(dir, '1.2.0', 'A');
    addInstaller(dir, '1.3.0', 'B');
    expect(findReusableInstaller(dir, '1.4.0', 'A', PUBLIC_KEY)).toBeNull();
    // Registro do meio estragado: não dá para saber que app era, então também gera outro.
    writeFileSync(join(dir, recordName('1.3.0')), '{ quebrado');
    expect(findReusableInstaller(dir, '1.4.0', 'A', PUBLIC_KEY)).toBeNull();
  });

  it('versão já lançada não é refeita com outro app dentro', () => {
    const dir = tempDir();
    addInstaller(dir, '1.3.0', 'B');
    expect(() => {
      assertSameApp(dir, '1.3.0', 'C');
    }).toThrow(/Suba a versão/);
    assertSameApp(dir, '1.3.0', 'B');
    assertSameApp(dir, '1.4.0', 'C');
  });

  it('não usa instalador de versão mais nova que a release', () => {
    const dir = tempDir();
    addInstaller(dir, '2.0.0', 'igual');
    expect(findReusableInstaller(dir, '1.12.0', 'igual', PUBLIC_KEY)).toBeNull();
  });

  it('não usa arquivo mexido, sumido ou assinado por outra chave', () => {
    const dir = tempDir();
    addInstaller(dir, '1.2.0', 'igual');
    const otherKey = publicKeyText(generateKeyPairSync('ed25519').privateKey);
    expect(findReusableInstaller(dir, '1.2.0', 'igual', otherKey)).toBeNull();
    writeFileSync(join(dir, setupName('1.2.0')), 'instalador 9.9.9');
    expect(findReusableInstaller(dir, '1.2.0', 'igual', PUBLIC_KEY)).toBeNull();
    rmSync(join(dir, setupName('1.2.0')));
    expect(findReusableInstaller(dir, '1.2.0', 'igual', PUBLIC_KEY)).toBeNull();
  });
});

describe('kit do pen drive', () => {
  const build = (fingerprint: string, makeInstaller: () => never) => ({
    fingerprint,
    publicKey: PUBLIC_KEY,
    isReleased: false,
    makeInstaller,
  });
  const notNeeded = (): never => {
    throw new Error('não era para gerar outro instalador');
  };

  it('sai em toda release, mesmo com o instalador de antes', () => {
    const dir = tempDir();
    addInstaller(dir, '1.2.0', 'igual');
    const used = buildCashierPackage('1.2.1', dir, build('igual', notNeeded));
    expect(used.manifest.versao).toBe('1.2.0');

    const kit = join(dir, 'PDV-Conveniencia-Caixa-v1.2.1');
    const setup = setupName('1.2.0');
    expect(readdirSync(kit).sort()).toEqual(
      ['LEIA-ME.md', setup, `${setup}.sha256`, 'preparar-caixa.ps1'].sort(),
    );
    expect(readFileSync(join(kit, setup), 'utf8')).toBe('instalador 1.2.0');
    expect(readFileSync(join(kit, `${setup}.sha256`), 'utf8')).toBe(
      `${used.manifest.sha256}  ${setup}\n`,
    );
  });

  it('versão já lançada com outro app dentro: para antes de gerar qualquer coisa', () => {
    const dir = tempDir();
    addInstaller(dir, '1.2.0', 'outro');
    expect(() =>
      buildCashierPackage('1.2.0', dir, { ...build('novo', notNeeded), isReleased: true }),
    ).toThrow(/Suba a versão/);
    expect(readdirSync(dir)).toHaveLength(2);
  });
});
