import { describe, expect, it } from 'vitest';
import { parseHealth, parseMaintenance } from './health.ts';

const valid = {
  status: 'ok',
  version: '0.1.0',
  environment: 'production',
  schemaVersion: 1,
  serverTime: '2026-12-18T21:00:00.000Z',
};

describe('resposta de saúde do servidor', () => {
  it('aceita a resposta esperada', () => {
    expect(parseHealth(valid)).toEqual({
      version: '0.1.0',
      environment: 'production',
      schemaVersion: 1,
      serverTime: '2026-12-18T21:00:00.000Z',
    });
  });

  it.each([
    null,
    'ok',
    { ...valid, status: 'error' },
    { ...valid, environment: 'producao' },
    { ...valid, schemaVersion: '1' },
    { error: { code: 'DB_UNAVAILABLE', message: 'O banco de dados não está respondendo.' } },
  ])('recusa resposta inesperada %j', (raw) => {
    expect(parseHealth(raw)).toBeNull();
  });
});

describe('resposta de manutenção', () => {
  it('reconhece "em manutenção" e devolve a mensagem do servidor', () => {
    expect(
      parseMaintenance({ error: { code: 'MAINTENANCE', message: 'Restaurando backup.' } }),
    ).toBe('Restaurando backup.');
  });

  it.each([
    null,
    { error: { code: 'DB_UNAVAILABLE', message: 'x' } },
    { error: { code: 'MAINTENANCE' } },
    { status: 'ok' },
  ])('não confunde outra resposta com manutenção %j', (raw) => {
    expect(parseMaintenance(raw)).toBeNull();
  });
});
