import { describe, expect, it } from 'vitest';
import type { HealthInfo } from '../api/health.ts';
import {
  FAILURES_BEFORE_OFFLINE,
  initialConnectionState,
  onHealthFailure,
  onHealthMaintenance,
  onHealthSuccess,
  serverUpdatedTo,
  canReloadNow,
} from './connection-state.ts';

const health: HealthInfo = {
  version: '0.1.0',
  environment: 'development',
  schemaVersion: 1,
  serverTime: '2026-12-18T21:00:00.000Z',
};

describe('estado da conexão com o servidor', () => {
  it('começa conectando', () => {
    expect(initialConnectionState()).toEqual({
      status: 'connecting',
      consecutiveFailures: 0,
      health: null,
      maintenanceMessage: null,
      loadedVersion: null,
    });
  });

  it('fica conectado na primeira resposta boa', () => {
    expect(onHealthSuccess(initialConnectionState(), health)).toEqual({
      status: 'online',
      consecutiveFailures: 0,
      health,
      maintenanceMessage: null,
      loadedVersion: '0.1.0',
    });
  });

  it('restauração em andamento mostra "em manutenção", não "sem conexão"', () => {
    const online = onHealthSuccess(initialConnectionState(), health);
    const maintenance = onHealthMaintenance(online, 'Restaurando backup.');
    expect(maintenance).toMatchObject({
      status: 'maintenance',
      maintenanceMessage: 'Restaurando backup.',
      health,
    });
    expect(onHealthSuccess(maintenance, health)).toMatchObject({
      status: 'online',
      maintenanceMessage: null,
    });
  });

  it('uma falha isolada não mostra o aviso; duas seguidas mostram', () => {
    const online = onHealthSuccess(initialConnectionState(), health);
    const oneFailure = onHealthFailure(online);
    expect(oneFailure.status).toBe('online');
    expect(FAILURES_BEFORE_OFFLINE).toBe(2);
    const twoFailures = onHealthFailure(oneFailure);
    expect(twoFailures.status).toBe('offline');
    expect(twoFailures.health).toBe(health);
  });

  it('servidor fora do ar desde o início também vira "sem conexão"', () => {
    const state = onHealthFailure(onHealthFailure(initialConnectionState()));
    expect(state.status).toBe('offline');
  });

  it('volta a conectado sozinho quando o servidor responde de novo', () => {
    const offline = onHealthFailure(
      onHealthFailure(onHealthSuccess(initialConnectionState(), health)),
    );
    expect(onHealthSuccess(offline, health)).toMatchObject({
      status: 'online',
      consecutiveFailures: 0,
    });
  });
});

describe('servidor atualizado com a tela aberta', () => {
  function storage(values: Record<string, string> = {}): Pick<Storage, 'getItem'> {
    return { getItem: (key) => values[key] ?? null };
  }

  it('a versão do servidor mudou depois de a tela carregar: a tela sabe', () => {
    const loaded = onHealthSuccess(initialConnectionState(), health);
    const updated = onHealthSuccess(loaded, { ...health, version: '0.2.0' });
    expect(updated.loadedVersion).toBe('0.1.0');
    expect(serverUpdatedTo(updated.loadedVersion, updated.health)).toBe('0.2.0');
    expect(serverUpdatedTo(loaded.loadedVersion, loaded.health)).toBeNull();
    expect(serverUpdatedTo(null, health)).toBeNull();
  });

  it('recarrega só sem venda em andamento, sem pendente e sem texto sendo digitado', () => {
    expect(canReloadNow(storage(), false)).toBe(true);
    expect(canReloadNow(storage({ 'pdv.carrinho': '[]' }), false)).toBe(false);
    expect(canReloadNow(storage({ 'pdv.vendaPendente': '{}' }), false)).toBe(false);
    expect(canReloadNow(storage(), true)).toBe(false);
  });
});
