// O instalador do app do caixa na release: quando reaproveitar o anterior.
//
// O app instalado se atualiza quando a ficha traz versão mais nova. Se cada release gerasse um
// instalador novo, o caixa baixaria 120 MB e reinstalaria à toa a cada correção de tela. Por
// isso o instalador só é refeito quando o app muda de verdade; senão, vai o mesmo arquivo, com
// a versão em que ele mudou pela última vez.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { compareVersions, parseCashierAppManifest, type CashierAppManifest } from '@pdv/domain';
import { isSignedByUs } from '../apps/desktop/src/app-updater.ts';
import { sha256File } from './build-service.ts';

export interface CashierInstaller {
  manifest: CashierAppManifest;
  /** Impressão digital do que entrou no app (`cashierFingerprint`). */
  impressao: string;
}

export const setupName = (version: string): string =>
  `PDV-Conveniencia-Caixa-Setup-v${version}.exe`;

/** Registro ao lado do instalador: PDV-Conveniencia-Caixa-Setup-vX.Y.Z.json. */
export const recordName = (version: string): string =>
  `PDV-Conveniencia-Caixa-Setup-v${version}.json`;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/**
 * Impressão digital do app: o código já compilado (com o endereço da loja e a chave pública
 * dentro), o que o instalador usa e as versões do Electron e do empacotador (no package.json).
 */
export function cashierFingerprint(desktopDir: string): string {
  const files = [
    ...filesUnder(join(desktopDir, 'dist')),
    ...filesUnder(join(desktopDir, 'build')),
    join(desktopDir, 'electron-builder.json'),
    join(desktopDir, 'package.json'),
  ];
  const lines = files
    .map((file) => `${relative(desktopDir, file).split(sep).join('/')} ${sha256File(file)}`)
    .sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

const RECORD_NAME = /^PDV-Conveniencia-Caixa-Setup-v(\d+\.\d+\.\d+)\.json$/;

/** O registro de uma versão já gerada; `null` se falta, está estragado ou é de outra versão. */
function readRecord(releaseDir: string, version: string): CashierInstaller | null {
  try {
    const raw = JSON.parse(readFileSync(join(releaseDir, recordName(version)), 'utf8')) as {
      manifest?: unknown;
      impressao?: unknown;
    };
    const manifest = parseCashierAppManifest(raw.manifest);
    if (manifest?.versao !== version || typeof raw.impressao !== 'string') return null;
    return { manifest, impressao: raw.impressao };
  } catch {
    return null;
  }
}

/**
 * O instalador do último lançamento até `version`, se o app dentro dele é este mesmo, o arquivo
 * está inteiro e foi assinado pela chave de hoje; senão `null` (gerar outro).
 *
 * Só o último conta, porque é o que o caixa tem. Um igual, mas mais antigo, não serve: numa
 * mudança desfeita (app A, depois B, depois A de novo), o caixa com o B acharia o A velho e
 * ficaria para sempre com o app que deu problema.
 */
export function findReusableInstaller(
  releaseDir: string,
  version: string,
  fingerprint: string,
  publicKey: string,
): CashierInstaller | null {
  if (!existsSync(releaseDir)) return null;
  const last = readdirSync(releaseDir)
    .flatMap((name) => RECORD_NAME.exec(name)?.[1] ?? [])
    .filter((released) => compareVersions(released, version) <= 0)
    .sort(compareVersions)
    .at(-1);
  if (last === undefined) return null;
  const record = readRecord(releaseDir, last);
  if (record?.impressao !== fingerprint) return null;
  const setup = join(releaseDir, setupName(last));
  const isIntact =
    existsSync(setup) &&
    statSync(setup).size === record.manifest.tamanho &&
    sha256File(setup) === record.manifest.sha256;
  return isIntact && isSignedByUs(record.manifest, publicKey) ? record : null;
}

/**
 * Uma versão já lançada não muda de conteúdo: o caixa que a instalou acharia que está em dia e
 * ficaria com o app antigo. Para lançar outro app, a versão tem de subir.
 */
export function assertSameApp(releaseDir: string, version: string, fingerprint: string): void {
  const released = readRecord(releaseDir, version);
  if (released === null || released.impressao === fingerprint) return;
  throw new Error(
    `O app do caixa mudou, mas a versão ${version} já foi lançada com outro app dentro: o caixa ` +
      'que a instalou não receberia a mudança. Suba a versão no package.json.',
  );
}
