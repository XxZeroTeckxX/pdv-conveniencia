// Instalação dos arquivos, atualização e reversão do servidor.
// O que mexe no Windows (serviço, saúde, linha de comando) chega por `UpdateEnvironment`,
// para que o fluxo inteiro seja testado sem administrador.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { compareVersions } from '@pdv/domain';
import { assertDatabaseNotEmpty, removeLeftover } from '../backups/files.ts';
import { dataPaths } from '../data-paths.ts';
import { AppError } from '../errors.ts';
import {
  appendHistory,
  copyPackageToVersion,
  currentVersion,
  installationPaths,
  pruneVersions,
  readHistory,
  SERVICE_EXE_NAME,
  switchCurrent,
  type InstallationPaths,
  type UpdateRecord,
} from './installation.ts';
import { readPackageInfo, sha256OfFile, verifyChecksums } from './package-files.ts';

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface UpdateEnvironment {
  stopService(): Promise<void>;
  startService(): Promise<void>;
  /** Espera /api/health responder com essa versão. `false` se o tempo acabar. */
  waitForHealth(version: string, timeoutMs: number): Promise<boolean>;
  /** Roda a linha de comando (cli.mjs) da versão instalada em `versionDir`. */
  runCli(versionDir: string, args: string[]): Promise<CliResult>;
  log(message: string): void;
  now?: () => Date;
}

export interface DeployLocations {
  installRoot: string;
  dataDir: string;
}

export const HEALTH_TIMEOUT_MS = 120_000;

function configFile(dataDir: string): string {
  return join(dataDir, 'config.json');
}

function productionConfig(dataDir: string): string {
  return `${JSON.stringify(
    {
      environment: 'production',
      host: '0.0.0.0',
      port: 8470,
      dataDir,
      allowSeed: false,
    },
    null,
    2,
  )}\n`;
}

function serviceExeInPackage(packageDir: string): string {
  return join(packageDir, 'servico', SERVICE_EXE_NAME);
}

/** Copia o PDVConveniencia.exe da versão para a pasta estável do serviço, se mudou. */
function refreshServiceExe(paths: InstallationPaths, versionDir: string): boolean {
  const source = serviceExeInPackage(versionDir);
  if (!existsSync(source)) return false;
  if (existsSync(paths.serviceExe) && sha256OfFile(paths.serviceExe) === sha256OfFile(source)) {
    return false;
  }
  mkdirSync(paths.serviceDir, { recursive: true });
  if (existsSync(paths.serviceExe)) copyFileSync(paths.serviceExe, `${paths.serviceExe}.anterior`);
  copyFileSync(source, paths.serviceExe);
  return true;
}

export interface InstallFilesResult {
  version: string;
  versionDir: string;
  createdConfig: boolean;
  alreadyInstalled: boolean;
  configFile: string;
  serviceExe: string;
}

/**
 * Primeira instalação dos arquivos (o script instalar-servidor.ps1 cuida do resto do
 * Windows). Pode rodar de novo sem estragar nada: não troca uma versão já ativa e nunca
 * sobrescreve o config.json existente.
 */
export function installFiles(packageDir: string, locations: DeployLocations): InstallFilesResult {
  verifyChecksums(packageDir);
  const info = readPackageInfo(packageDir);
  const paths = installationPaths(locations.installRoot);
  const active = currentVersion(paths);
  if (active !== null && active !== info.versao) {
    throw new AppError(
      'ALREADY_INSTALLED',
      `Já está instalada a versão ${active}. Para trocar de versão, use atualizar.ps1.`,
    );
  }
  const versionDir = paths.versionDir(info.versao);
  if (active === null) {
    copyPackageToVersion(paths, packageDir, info.versao);
    switchCurrent(paths, info.versao);
  }
  refreshServiceExe(paths, versionDir);

  mkdirSync(locations.dataDir, { recursive: true });
  const config = configFile(locations.dataDir);
  const createdConfig = !existsSync(config);
  if (createdConfig) writeFileSync(config, productionConfig(locations.dataDir), 'utf8');

  return {
    version: info.versao,
    versionDir,
    createdConfig,
    alreadyInstalled: active !== null,
    configFile: config,
    serviceExe: paths.serviceExe,
  };
}

export type UpdateOutcome =
  | { status: 'already-current'; version: string }
  | { status: 'updated'; from: string; to: string; backup: string };

/** Faz o backup pré-atualização com a versão ANTIGA (mesmo esquema do banco atual). */
async function preUpdateBackup(
  env: UpdateEnvironment,
  versionDir: string,
  dataDir: string,
): Promise<string> {
  // Até a 1.2.0, a linha de comando criava um banco novo no lugar do vazio e copiava esse.
  assertDatabaseNotEmpty(dataPaths(dataDir).dbFile);
  const result = await env.runCli(versionDir, [
    '--config',
    configFile(dataDir),
    'backup',
    '--tipo',
    'pre-update',
  ]);
  const path = /Backup criado: (.+)$/m.exec(result.stdout)?.[1]?.trim();
  if (result.code !== 0 || path === undefined) {
    throw new AppError(
      'UPDATE_BACKUP_FAILED',
      `O backup pré-atualização falhou: ${result.stderr.trim() || result.stdout.trim()}`,
    );
  }
  return path;
}

/** Quantas cópias do backup de atualização ficam guardadas fora da rotação. */
export const UPDATE_BACKUPS_KEPT = 2;

export function updateBackupsDir(dataDir: string): string {
  return join(dataDir, 'instalacao', 'backups-atualizacao');
}

/**
 * Guarda uma cópia do backup pré-atualização fora da rotação dos backups. A rotação
 * mantém só os 5 pré-atualização mais novos, e cada início do servidor com migração
 * pendente (ou cada restauração de backup antigo) pode gerar mais um. A reversão, automática
 * ou manual, usa sempre esta cópia. Ficam as `UPDATE_BACKUPS_KEPT` mais novas.
 */
function keepUpdateBackup(dataDir: string, backup: string, log: (message: string) => void): string {
  const dir = updateBackupsDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const kept = join(dir, basename(backup));
  copyFileSync(backup, kept);
  if (sha256OfFile(kept) !== sha256OfFile(backup)) {
    throw new AppError(
      'UPDATE_BACKUP_FAILED',
      `A cópia do backup pré-atualização (${kept}) não confere.`,
    );
  }
  const copies = readdirSync(dir)
    .filter((name) => name.endsWith('.zip'))
    .map((name) => ({ path: join(dir, name), time: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const old of copies.slice(UPDATE_BACKUPS_KEPT)) {
    if (old.path !== kept) removeLeftover(old.path, log);
  }
  return kept;
}

async function restoreWithVersion(
  env: UpdateEnvironment,
  versionDir: string,
  dataDir: string,
  backup: string,
): Promise<void> {
  const result = await env.runCli(versionDir, [
    '--config',
    configFile(dataDir),
    'restore',
    '--arquivo',
    backup,
  ]);
  if (result.code !== 0) {
    throw new AppError(
      'UPDATE_RESTORE_FAILED',
      `Não consegui restaurar o backup pré-atualização: ${result.stderr.trim()}`,
    );
  }
}

/** O registro de atualização mais recente (reversões não contam). */
function lastUpdateRecord(dataDir: string): UpdateRecord | undefined {
  return readHistory(dataDir)
    .filter((record) => record.action === 'atualizacao')
    .at(-1);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface UpdateAttempt {
  from: string;
  to: string;
  backup: string;
}

/**
 * Volta para a versão anterior depois de uma atualização que não deu certo. A ordem
 * importa: primeiro restaura o banco (com a linha de comando da versão antiga) e só depois
 * troca a versão. Se a restauração falhar, o sistema fica na versão nova, que é a que entende
 * o banco atual; nada é apagado e o histórico conta o que aconteceu. Cada passo é protegido:
 * um erro no caminho não impede os seguintes nem o registro no histórico.
 */
async function rollBack(
  attempt: UpdateAttempt,
  reason: string,
  paths: InstallationPaths,
  locations: DeployLocations,
  env: UpdateEnvironment,
  now: () => Date,
): Promise<never> {
  const { from, to, backup } = attempt;
  const oldDir = paths.versionDir(from);
  env.log(`A versão ${to} não deu certo (${reason}). Voltando para a ${from}...`);
  const problems: string[] = [];
  try {
    await env.stopService();
  } catch (error) {
    problems.push(`parar o serviço: ${errorMessage(error)}`);
  }
  let restored = false;
  try {
    await restoreWithVersion(env, oldDir, locations.dataDir, backup);
    restored = true;
  } catch (error) {
    problems.push(errorMessage(error));
  }
  let switched = false;
  if (restored) {
    try {
      switchCurrent(paths, from);
      refreshServiceExe(paths, oldDir);
      switched = true;
    } catch (error) {
      problems.push(`voltar para a versão ${from}: ${errorMessage(error)}`);
    }
  }
  try {
    await env.startService();
  } catch (error) {
    problems.push(`iniciar o serviço: ${errorMessage(error)}`);
  }
  const active = currentVersion(paths) ?? to;
  const online = await env.waitForHealth(active, HEALTH_TIMEOUT_MS).catch(() => false);
  const message = switched
    ? `A versão ${to} não deu certo (${reason}); o sistema voltou para a ${from} com os dados ` +
      `de antes da atualização (backup ${backup}).` +
      (online ? '' : ` ATENÇÃO: a versão ${from} também não respondeu; confira os logs.`) +
      (problems.length > 0 ? ` Problemas no caminho: ${problems.join('; ')}.` : '')
    : `A versão ${to} não deu certo (${reason}), e NÃO foi possível voltar para a ${from}: ` +
      `${problems.join('; ')}. O sistema continua na versão ${active} com os dados atuais ` +
      '(nada foi apagado). Confira os logs; depois, rode reverter.ps1 -Confirmar.';
  appendHistory(locations.dataDir, {
    at: now().toISOString(),
    action: 'atualizacao',
    from,
    to,
    status: switched ? 'revertida' : 'falhou',
    backup,
    message,
  });
  throw new AppError(switched ? 'UPDATE_ROLLED_BACK' : 'UPDATE_ROLLBACK_FAILED', message);
}

/** Com o serviço já iniciado na versão nova: espera a saúde e conclui, ou volta tudo. */
async function confirmUpdate(
  attempt: UpdateAttempt,
  paths: InstallationPaths,
  locations: DeployLocations,
  env: UpdateEnvironment,
  now: () => Date,
): Promise<UpdateOutcome> {
  let healthy = false;
  let reason = 'não respondeu em 2 minutos';
  try {
    healthy = await env.waitForHealth(attempt.to, HEALTH_TIMEOUT_MS);
  } catch (error) {
    reason = errorMessage(error);
  }
  if (!healthy) return rollBack(attempt, reason, paths, locations, env, now);

  // Daqui em diante a atualização deu certo: um erro ao apagar versões antigas não a desfaz.
  let note = '';
  try {
    // A versão de origem fica: é para ela que o reverter volta.
    const removed = pruneVersions(paths, 2, [attempt.from]);
    if (removed.length > 0) note = `Versões antigas removidas: ${removed.join(', ')}`;
  } catch (error) {
    note = `Não consegui apagar versões antigas (${errorMessage(error)}); não atrapalha.`;
  }
  appendHistory(locations.dataDir, {
    at: now().toISOString(),
    action: 'atualizacao',
    from: attempt.from,
    to: attempt.to,
    status: 'ok',
    backup: attempt.backup,
    message: note,
  });
  env.log(`Atualizado: ${attempt.from} → ${attempt.to}.`);
  return { status: 'updated', ...attempt };
}

/**
 * Atualiza o servidor:
 *  1. confere o pacote (SHA-256 de cada arquivo) antes de tocar em qualquer coisa;
 *  2. copia a versão nova ao lado da atual;
 *  3. para o serviço e faz o backup pré-atualização com a versão antiga (com cópia fora da
 *     rotação);
 *  4. registra a atualização como "em andamento", aponta `current` para a nova e inicia;
 *  5. espera a saúde com a versão nova. Se não vier, ou se qualquer passo depois da troca der
 *     erro: restaura o backup com a versão antiga, volta `current` e inicia a antiga.
 * Se a execução anterior foi interrompida no meio (janela fechada, Ctrl+C), rodar de novo
 * confere a versão ativa e conclui ou volta.
 */
export async function update(
  packageDir: string,
  locations: DeployLocations,
  env: UpdateEnvironment,
): Promise<UpdateOutcome> {
  const now = env.now ?? (() => new Date());
  verifyChecksums(packageDir);
  const info = readPackageInfo(packageDir);
  const paths = installationPaths(locations.installRoot);
  const from = currentVersion(paths);
  if (from === null) {
    throw new AppError(
      'NOT_INSTALLED',
      'O servidor não está instalado. Use instalar-servidor.ps1.',
    );
  }

  const pending = lastUpdateRecord(locations.dataDir);
  if (pending?.status === 'em-andamento' && pending.backup !== null) {
    if (pending.to === from) {
      env.log(
        `A atualização ${pending.from} → ${from} foi interrompida no meio. ` +
          `Conferindo a versão ${from}...`,
      );
      if (info.versao !== from) {
        env.log(`Depois disso, rode atualizar.ps1 de novo para instalar a ${info.versao}.`);
      }
      const attempt = { from: pending.from, to: from, backup: pending.backup };
      try {
        await env.startService();
      } catch (error) {
        return rollBack(attempt, errorMessage(error), paths, locations, env, now);
      }
      return confirmUpdate(attempt, paths, locations, env, now);
    }
    // Parou antes da troca: a versão antiga continua ativa, com o banco dela.
    appendHistory(locations.dataDir, {
      ...pending,
      at: now().toISOString(),
      status: 'falhou',
      message: 'Atualização interrompida antes de trocar a versão; nada foi trocado.',
    });
  }

  if (from === info.versao) {
    env.log(`A versão ${from} já está instalada.`);
    await env.startService();
    return { status: 'already-current', version: from };
  }
  if (compareVersions(info.versao, from) < 0) {
    throw new AppError(
      'UPDATE_DOWNGRADE',
      `O pacote (${info.versao}) é mais antigo que a versão instalada (${from}). ` +
        'Para voltar uma versão, use reverter.ps1.',
    );
  }

  env.log(`Copiando a versão ${info.versao} ao lado da ${from}...`);
  const newDir = copyPackageToVersion(paths, packageDir, info.versao);
  const oldDir = paths.versionDir(from);

  // Da parada do serviço até a troca, qualquer erro (o serviço que parou mas "falhou", o
  // backup, o histórico) deixa a versão atual e a inicia de novo antes de desistir:
  // antes, um erro aqui deixava a loja sem servidor, com a mensagem de que nada foi feito.
  let attempt: UpdateAttempt;
  try {
    env.log('Parando o serviço...');
    await env.stopService();
    let backup: string;
    try {
      env.log(`Backup pré-atualização (feito pela versão ${from})...`);
      backup = keepUpdateBackup(
        locations.dataDir,
        await preUpdateBackup(env, oldDir, locations.dataDir),
        (message) => {
          env.log(message);
        },
      );
    } catch (error) {
      env.log('O backup falhou: nada foi trocado.');
      throw error;
    }
    attempt = { from, to: info.versao, backup };
    appendHistory(locations.dataDir, {
      at: now().toISOString(),
      action: 'atualizacao',
      from,
      to: info.versao,
      status: 'em-andamento',
      backup,
      message: '',
    });
  } catch (error) {
    env.log(`Iniciando de novo a versão ${from}...`);
    try {
      await env.startService();
    } catch (startError) {
      env.log(
        `ATENÇÃO: não consegui iniciar o serviço (${errorMessage(startError)}). ` +
          'Inicie pelo services.msc ou reinicie o PC.',
      );
    }
    throw error;
  }
  env.log(`Ativando a versão ${info.versao}...`);
  try {
    switchCurrent(paths, info.versao);
    refreshServiceExe(paths, newDir);
    await env.startService();
  } catch (error) {
    return rollBack(attempt, errorMessage(error), paths, locations, env, now);
  }
  return confirmUpdate(attempt, paths, locations, env, now);
}

/**
 * Reversão manual da última atualização: volta para a versão anterior e restaura o backup
 * pré-atualização. Tudo o que foi gravado depois da atualização se perde, por isso exige
 * confirmação explícita. Vale também para uma atualização interrompida no meio ou cuja volta
 * automática falhou.
 *
 * Ordem segura: confere o backup antes de parar qualquer coisa; restaura com a versão
 * antiga e só depois troca a versão. Se a restauração falhar, a versão atual volta a rodar
 * com os dados dela. Da parada em diante, todo erro fica no histórico e diz como o sistema
 * ficou e o que fazer, e o serviço é sempre iniciado de novo.
 */
export async function revert(
  locations: DeployLocations,
  env: UpdateEnvironment,
  confirmed: boolean,
): Promise<{ from: string; to: string; backup: string }> {
  const now = env.now ?? (() => new Date());
  const paths = installationPaths(locations.installRoot);
  const active = currentVersion(paths);
  const last = lastUpdateRecord(locations.dataDir);
  if (active === null || last === undefined || last.backup === null || last.to !== active) {
    throw new AppError(
      'REVERT_UNAVAILABLE',
      'Não há uma atualização para reverter (a versão ativa não veio da última atualização).',
    );
  }
  const backup = last.backup;
  const target = last.from;
  const oldDir = paths.versionDir(target);
  if (!confirmed) {
    throw new AppError(
      'REVERT_NOT_CONFIRMED',
      `Reverter volta para a versão ${target} e restaura o backup de antes da atualização ` +
        `(${backup}). Vendas e cadastros feitos depois da atualização serão perdidos. ` +
        'Rode de novo com -Confirmar para seguir.',
    );
  }
  if (!existsSync(oldDir)) {
    throw new AppError('REVERT_UNAVAILABLE', `A versão ${target} não está mais instalada.`);
  }
  if (!existsSync(backup)) {
    throw new AppError(
      'REVERT_UNAVAILABLE',
      `O backup de antes da atualização (${backup}) não existe mais. ` +
        `Nada foi mexido: a versão ${active} continua como está.`,
    );
  }
  const check = await env.runCli(oldDir, [
    '--config',
    configFile(locations.dataDir),
    'verify',
    '--arquivo',
    backup,
  ]);
  if (check.code !== 0) {
    throw new AppError(
      'REVERT_UNAVAILABLE',
      `O backup de antes da atualização (${backup}) não passou na verificação: ` +
        `${check.stderr.trim() || check.stdout.trim()}. Nada foi mexido: a versão ${active} ` +
        'continua como está.',
    );
  }

  const record = (status: 'ok' | 'falhou', message: string): void => {
    appendHistory(locations.dataDir, {
      at: now().toISOString(),
      action: 'reversao',
      from: active,
      to: target,
      status,
      backup,
      message,
    });
  };
  const failed = (message: string): AppError => {
    record('falhou', message);
    return new AppError('REVERT_FAILED', message);
  };
  /** Inicia o serviço; devolve o que dizer se ele não iniciar. */
  const start = async (): Promise<string> => {
    try {
      await env.startService();
      return '';
    } catch (error) {
      return (
        ` ATENÇÃO: o serviço não iniciou (${errorMessage(error)}). ` +
        'Inicie o PDVConveniencia pelo services.msc ou reinicie o PC.'
      );
    }
  };

  try {
    await env.stopService();
    await restoreWithVersion(env, oldDir, locations.dataDir, backup);
  } catch (error) {
    throw failed(
      `A reversão não foi feita (${errorMessage(error)}). O sistema continua na versão ` +
        `${active}, com os dados atuais (nada foi apagado).${await start()}`,
    );
  }
  try {
    switchCurrent(paths, target);
  } catch (error) {
    throw failed(
      'O backup de antes da atualização voltou, mas não consegui trocar para a versão ' +
        `${target} (${errorMessage(error)}). O sistema continua na versão ${active}, com os ` +
        `dados de antes da atualização. Antes de vender, rode a reversão de novo.${await start()}`,
    );
  }
  try {
    refreshServiceExe(paths, oldDir);
  } catch (error) {
    env.log(`O programa do serviço ficou o da versão ${active} (${errorMessage(error)}).`);
  }
  const startProblem = await start();
  const online =
    startProblem === '' && (await env.waitForHealth(target, HEALTH_TIMEOUT_MS).catch(() => false));
  if (!online) {
    throw failed(
      `O sistema está na versão ${target}, com os dados de antes da atualização, mas ` +
        `${startProblem === '' ? 'não respondeu; confira os logs' : 'está parado'}.${startProblem}`,
    );
  }
  record('ok', '');
  return { from: active, to: target, backup };
}
