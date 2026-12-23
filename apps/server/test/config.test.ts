import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { configPathFromArgs, configReadError, loadConfig, parseConfig } from '../src/config.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';

const base = {
  environment: 'development',
  host: '127.0.0.1',
  port: 8471,
  dataDir: '../.data/dev',
  allowSeed: true,
};

describe('configuração por ambiente', () => {
  it('resolve dataDir relativo à pasta do arquivo de configuração', () => {
    const config = parseConfig(base, 'C:\\repo\\config\\dev.json');
    expect(config.dataDir).toBe('C:\\repo\\.data\\dev');
  });

  it('mantém dataDir absoluto como está', () => {
    const config = parseConfig(
      {
        ...base,
        environment: 'production',
        host: '0.0.0.0',
        dataDir: 'D:\\dados',
        allowSeed: false,
      },
      'C:\\x\\config.json',
    );
    expect(config.dataDir).toBe('D:\\dados');
  });

  it('lê arquivo gravado com BOM (editores do Windows)', () => {
    const dir = writeFiles(makeTempDir(), { 'c.json': `\uFEFF${JSON.stringify(base)}` });
    expect(loadConfig(join(dir, 'c.json')).environment).toBe('development');
  });

  it('recusa produção com dados de exemplo liberados', () => {
    expect(() =>
      parseConfig({ ...base, environment: 'production', host: '0.0.0.0' }, 'c.json'),
    ).toThrow(/nunca permite dados de exemplo/);
  });

  it('recusa DEV escutando na rede (só 127.0.0.1)', () => {
    expect(() => parseConfig({ ...base, host: '0.0.0.0' }, 'c.json')).toThrow(/só escuta neste PC/);
  });

  it.each([
    [{ ...base, environment: 'producao' }],
    [{ ...base, port: 70_000 }],
    [{ ...base, port: 84.71 }],
    [{ ...base, extra: true }],
    [{ ...base, dataDir: '' }],
  ])('recusa configuração inválida %j', (raw) => {
    expect(() => parseConfig(raw, 'c.json')).toThrow(/Configuração inválida/);
  });

  it('explica quando o arquivo não existe ou não é JSON', () => {
    const dir = writeFiles(makeTempDir(), { 'ruim.json': '{ isto não é json' });
    expect(() => loadConfig(join(dir, 'nao-existe.json'))).toThrow(/não encontrado/);
    expect(() => loadConfig(join(dir, 'ruim.json'))).toThrow(/JSON inválido/);
  });

  it('pasta ou arquivo que não abre não vira "não encontrado"', () => {
    const dir = makeTempDir();
    expect(() => loadConfig(dir)).toThrow(
      expect.objectContaining({
        code: 'CONFIG_NOT_A_FILE',
        message: `Isto é uma pasta, não o arquivo de configuração: ${dir}`,
      }),
    );
    // Sem permissão (a linha de comando fora do PowerShell de administrador, na pasta de
    // dados da produção) ou arquivo travado: diz o motivo, não "não encontrado".
    const denied = Object.assign(new Error('EACCES'), { code: 'EACCES' });
    expect(configReadError('C:\\x\\production.json', denied)).toMatchObject({
      code: 'CONFIG_UNREADABLE',
      message: 'Não deu para ler o arquivo de configuração (sem permissão): C:\\x\\production.json',
    });
  });

  it('exige --config: o servidor nunca escolhe o ambiente sozinho', () => {
    expect(configPathFromArgs(['--config', 'config/dev.json'])).toBe('config/dev.json');
    expect(configPathFromArgs(['--config=config/dev.json'])).toBe('config/dev.json');
    expect(() => configPathFromArgs([])).toThrow(/--config/);
  });
});
