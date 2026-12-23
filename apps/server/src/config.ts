// Configuração do servidor por ambiente. Cada ambiente tem seu arquivo; o
// servidor nunca escolhe a produção sozinho: o arquivo é sempre informado com --config.
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { AppError, fileReadReason } from './errors.ts';

export const ENVIRONMENTS = ['development', 'test', 'production'] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

const configFileSchema = z.strictObject({
  environment: z.enum(ENVIRONMENTS),
  host: z.string().min(1),
  port: z.number().int().min(0).max(65_535),
  /** Absoluto, ou relativo à pasta do próprio arquivo de configuração. */
  dataDir: z.string().min(1),
  allowSeed: z.boolean(),
});

export interface ServerConfig {
  environment: Environment;
  host: string;
  port: number;
  /** Sempre absoluto. */
  dataDir: string;
  allowSeed: boolean;
}

/** Valida a configuração e aplica as regras de segurança dos ambientes. */
export function parseConfig(raw: unknown, configPath: string): ServerConfig {
  const result = configFileSchema.safeParse(raw);
  if (!result.success) {
    throw new AppError(
      'CONFIG_INVALID',
      `Configuração inválida em ${configPath}:\n${z.prettifyError(result.error)}`,
    );
  }
  const file = result.data;
  if (file.environment === 'production' && file.allowSeed) {
    throw new AppError('CONFIG_INVALID', 'A produção nunca permite dados de exemplo (allowSeed).');
  }
  if (file.environment === 'development' && !LOOPBACK_HOSTS.has(file.host)) {
    throw new AppError(
      'CONFIG_INVALID',
      `O ambiente de desenvolvimento só escuta neste PC (127.0.0.1), não em "${file.host}".`,
    );
  }
  return {
    environment: file.environment,
    host: file.host,
    port: file.port,
    dataDir: isAbsolute(file.dataDir) ? file.dataDir : resolve(dirname(configPath), file.dataDir),
    allowSeed: file.allowSeed,
  };
}

/**
 * Erro ao ler o arquivo de configuração, com o motivo certo: sem permissão (a linha de
 * comando fora do PowerShell de administrador, na pasta da produção) não é "não encontrado"
 *.
 */
export function configReadError(absolutePath: string, error: unknown): AppError {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOENT') {
    return new AppError(
      'CONFIG_NOT_FOUND',
      `Arquivo de configuração não encontrado: ${absolutePath}`,
      { cause: error },
    );
  }
  if (code === 'EISDIR') {
    return new AppError(
      'CONFIG_NOT_A_FILE',
      `Isto é uma pasta, não o arquivo de configuração: ${absolutePath}`,
      { cause: error },
    );
  }
  return new AppError(
    'CONFIG_UNREADABLE',
    `Não deu para ler o arquivo de configuração (${fileReadReason(error)}): ${absolutePath}`,
    { cause: error },
  );
}

export function loadConfig(configPath: string): ServerConfig {
  const absolutePath = resolve(configPath);
  let text: string;
  try {
    text = readFileSync(absolutePath, 'utf8');
  } catch (error) {
    throw configReadError(absolutePath, error);
  }
  let raw: unknown;
  try {
    // Editores do Windows às vezes gravam o BOM no início do arquivo.
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new AppError('CONFIG_INVALID', `JSON inválido em ${absolutePath}`, { cause: error });
  }
  return parseConfig(raw, absolutePath);
}

/** Lê `--config <caminho>` da linha de comando. */
export function configPathFromArgs(args: readonly string[]): string {
  const { values } = parseArgs({
    args: [...args],
    options: { config: { type: 'string' } },
    allowPositionals: true,
    strict: false,
  });
  const configPath = values.config;
  if (typeof configPath !== 'string' || configPath === '') {
    throw new AppError(
      'CONFIG_MISSING',
      'Informe o arquivo de configuração: --config <caminho>. ' +
        'Em desenvolvimento, use config/dev.json.',
    );
  }
  return configPath;
}
