// Protege a separação DEV x PRODUÇÃO e o que nunca pode entrar no repositório.
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../apps/server/src/config.ts';

const root = join(import.meta.dirname, '..');
const readText = (relativePath: string): string => readFileSync(join(root, relativePath), 'utf8');
const readJson = (relativePath: string): unknown => JSON.parse(readText(relativePath));

interface EnvironmentConfig {
  environment: string;
  host: string;
  port: number;
  dataDir: string;
  allowSeed: boolean;
}

const dev = readJson('config/dev.json') as EnvironmentConfig;
const production = readJson('config/production.example.json') as EnvironmentConfig;
const gitignoreLines = readText('.gitignore')
  .split(/\r?\n/)
  .map((line) => line.trim());

describe('separação DEV x PRODUÇÃO', () => {
  it('identifica cada ambiente pelo nome', () => {
    expect(dev.environment).toBe('development');
    expect(production.environment).toBe('production');
  });

  it('usa portas diferentes para os dois ambientes', () => {
    expect(dev.port).not.toBe(production.port);
  });

  it('guarda os dados de DEV no repositório, numa pasta ignorada pelo git', () => {
    expect(isAbsolute(dev.dataDir)).toBe(false);
    expect(loadConfig(join(root, 'config', 'dev.json')).dataDir).toBe(join(root, '.data', 'dev'));
    expect(gitignoreLines).toContain('/.data/');
  });

  it('DEV só escuta neste PC; a produção escuta na rede local', () => {
    expect(dev.host).toBe('127.0.0.1');
    expect(production.host).toBe('0.0.0.0');
  });

  it('guarda os dados de PRODUÇÃO fora do repositório e nunca permite seed', () => {
    const config = loadConfig(join(root, 'config', 'production.example.json'));
    expect(config.dataDir).toBe('C:\\ProgramData\\PDV-Conveniencia');
    expect(config.allowSeed).toBe(false);
  });
});

describe('travas do repositório', () => {
  it('o git ignora segredos e arquivos de banco', () => {
    for (const pattern of ['.env', '.env.*', '*.sqlite', '*.sqlite-wal', '*.db']) {
      expect(gitignoreLines).toContain(pattern);
    }
  });
});
