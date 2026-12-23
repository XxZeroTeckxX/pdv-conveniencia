// Estrutura da instalação no servidor:
//
//   <instalação>\versions\v0.3.0\   uma pasta por versão, lado a lado
//   <instalação>\current            junção (atalho de pasta) para a versão ativa
//   <instalação>\servico\           o PDVConveniencia.exe que o Windows usa
//   <dados>\instalacao\             histórico de atualizações
import {
  closeSync,
  cpSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { compareVersions } from '@pdv/domain';
import { AppError } from '../errors.ts';

export const SERVICE_EXE_NAME = 'PDVConveniencia.exe';

export interface InstallationPaths {
  root: string;
  versionsDir: string;
  current: string;
  serviceDir: string;
  serviceExe: string;
  versionDir: (version: string) => string;
}

export function installationPaths(root: string): InstallationPaths {
  const versionsDir = join(root, 'versions');
  const serviceDir = join(root, 'servico');
  return {
    root,
    versionsDir,
    current: join(root, 'current'),
    serviceDir,
    serviceExe: join(serviceDir, SERVICE_EXE_NAME),
    versionDir: (version) => join(versionsDir, `v${version}`),
  };
}

/** Versão para a qual a junção `current` aponta, ou `null` se não há instalação. */
export function currentVersion(paths: InstallationPaths): string | null {
  if (!existsSync(paths.current)) return null;
  if (!lstatSync(paths.current).isSymbolicLink()) {
    throw new AppError('INSTALL_BROKEN', `${paths.current} existe, mas não é uma junção.`);
  }
  const name = basename(readlinkSync(paths.current).replace(/[\\/]+$/, ''));
  const match = /^v(\d+\.\d+\.\d+)$/.exec(name);
  if (!match?.[1]) throw new AppError('INSTALL_BROKEN', `Junção current aponta para ${name}.`);
  return match[1];
}

/** Aponta `current` para a versão. Só remove a junção, nunca o conteúdo da pasta. */
export function switchCurrent(paths: InstallationPaths, version: string): void {
  const target = paths.versionDir(version);
  if (!existsSync(target)) throw new AppError('INSTALL_BROKEN', `Versão ausente: ${target}`);
  if (existsSync(paths.current) || isDanglingLink(paths.current)) {
    if (!lstatSync(paths.current).isSymbolicLink()) {
      throw new AppError('INSTALL_BROKEN', `${paths.current} não é uma junção; nada foi trocado.`);
    }
    unlinkSync(paths.current);
  }
  symlinkSync(target, paths.current, 'junction');
}

function isDanglingLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Copia o pacote para versions\v<versão>. Pasta antiga da mesma versão é refeita. */
export function copyPackageToVersion(
  paths: InstallationPaths,
  packageDir: string,
  version: string,
): string {
  const target = paths.versionDir(version);
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  mkdirSync(paths.versionsDir, { recursive: true });
  cpSync(packageDir, target, { recursive: true });
  return target;
}

/**
 * Mantém a versão ativa e `keepPrevious` anteriores: primeiro as de `keep` (a versão para
 * onde o reverter voltaria), depois as mais novas; apaga o resto. Sem o `keep`,
 * versões que falharam ou foram revertidas, de número mais alto, tomavam o lugar do alvo da
 * reversão.
 */
export function pruneVersions(
  paths: InstallationPaths,
  keepPrevious = 2,
  keep: readonly string[] = [],
): string[] {
  const active = currentVersion(paths);
  if (!existsSync(paths.versionsDir)) return [];
  const versions = readdirSync(paths.versionsDir)
    .map((name) => /^v(\d+\.\d+\.\d+)$/.exec(name)?.[1])
    .filter(
      (version): version is string =>
        version !== undefined && version !== active && !keep.includes(version),
    )
    .sort((a, b) => compareVersions(b, a));
  const keptAlready = keep.filter(
    (version) => version !== active && existsSync(paths.versionDir(version)),
  ).length;
  const removed = versions.slice(Math.max(0, keepPrevious - keptAlready));
  for (const version of removed) {
    rmSync(paths.versionDir(version), { recursive: true, force: true });
  }
  return removed;
}

export interface UpdateRecord {
  at: string;
  action: 'atualizacao' | 'reversao';
  from: string;
  to: string;
  /** `em-andamento`: gravado antes de trocar a versão; fica se a execução parar no meio. */
  status: 'ok' | 'revertida' | 'falhou' | 'em-andamento';
  backup: string | null;
  message: string;
}

export function historyFile(dataDir: string): string {
  return join(dataDir, 'instalacao', 'historico-atualizacoes.jsonl');
}

/** Grava uma linha no histórico, já no disco (fsync): uma queda de energia não a corta. */
export function appendHistory(dataDir: string, record: UpdateRecord): void {
  mkdirSync(join(dataDir, 'instalacao'), { recursive: true });
  const fd = openSync(historyFile(dataDir), 'a');
  try {
    writeSync(fd, `${JSON.stringify(record)}\n`, null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Lê o histórico. Linha que não é JSON válido (cortada ou cheia de NUL por uma queda de
 * energia) é ignorada: antes, ela travava o atualizar e o reverter para sempre.
 */
export function readHistory(dataDir: string): UpdateRecord[] {
  const file = historyFile(dataDir);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.replace(/\0/g, '').trim())
    .filter((line) => line !== '')
    .flatMap((line) => {
      try {
        const record = JSON.parse(line) as unknown;
        return typeof record === 'object' && record !== null ? [record as UpdateRecord] : [];
      } catch {
        return [];
      }
    });
}
