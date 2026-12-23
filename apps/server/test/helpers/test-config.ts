import type { Environment, ServerConfig } from '../../src/config.ts';

/** Configuração de teste numa pasta temporária; porta 0 = qualquer porta livre. */
export function testConfig(
  dataDir: string,
  environment: Environment = 'test',
  overrides: Partial<ServerConfig> = {},
): ServerConfig {
  return {
    environment,
    host: '127.0.0.1',
    port: 0,
    dataDir,
    allowSeed: environment === 'development',
    ...overrides,
  };
}
