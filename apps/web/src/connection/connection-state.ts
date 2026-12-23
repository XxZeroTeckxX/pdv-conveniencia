// Estado da conexão com o servidor: o caixa confere a saúde a
// cada 2 s; duas falhas seguidas mostram o aviso de "sem conexão". Durante uma restauração
// de backup, o servidor responde "em manutenção" e o aviso é outro.
import type { HealthInfo } from '../api/health.ts';
import { PENDING_SALE_KEY } from '../logic/pending-sale.ts';
import { CART_KEY } from '../logic/sale-state.ts';

export const HEALTH_INTERVAL_MS = 2000;
export const FAILURES_BEFORE_OFFLINE = 2;

export type ConnectionStatus = 'connecting' | 'online' | 'offline' | 'maintenance';

export interface ConnectionState {
  status: ConnectionStatus;
  consecutiveFailures: number;
  /** Última resposta boa do servidor (continua visível enquanto reconecta). */
  health: HealthInfo | null;
  /** Mensagem do servidor enquanto está em manutenção. */
  maintenanceMessage: string | null;
  /** Versão do servidor quando a tela carregou. */
  loadedVersion: string | null;
}

export function initialConnectionState(): ConnectionState {
  return {
    status: 'connecting',
    consecutiveFailures: 0,
    health: null,
    maintenanceMessage: null,
    loadedVersion: null,
  };
}

export function onHealthSuccess(state: ConnectionState, health: HealthInfo): ConnectionState {
  return {
    status: 'online',
    consecutiveFailures: 0,
    health,
    maintenanceMessage: null,
    loadedVersion: state.loadedVersion ?? health.version,
  };
}

/**
 * O servidor foi atualizado depois de a tela carregar? Devolve a versão nova. O app do
 * caixa fica aberto dias seguidos: sem recarregar, a interface antiga continuava falando com
 * o servidor novo, e uma mudança na venda podia fazer o servidor recusar toda venda.
 */
export function serverUpdatedTo(
  loadedVersion: string | null,
  health: HealthInfo | null,
): string | null {
  if (loadedVersion === null || health === null || health.version === loadedVersion) return null;
  return health.version;
}

/**
 * Dá para recarregar a tela agora sem atrapalhar ninguém? Sem venda em andamento (carrinho),
 * sem venda pendente e sem texto sendo digitado num campo.
 */
export function canReloadNow(storage: Pick<Storage, 'getItem'>, typingWithText: boolean): boolean {
  return (
    storage.getItem(CART_KEY) === null &&
    storage.getItem(PENDING_SALE_KEY) === null &&
    !typingWithText
  );
}

export function onHealthMaintenance(state: ConnectionState, message: string): ConnectionState {
  return { ...state, status: 'maintenance', consecutiveFailures: 0, maintenanceMessage: message };
}

export function onHealthFailure(state: ConnectionState): ConnectionState {
  const consecutiveFailures = state.consecutiveFailures + 1;
  const status: ConnectionStatus =
    consecutiveFailures >= FAILURES_BEFORE_OFFLINE ? 'offline' : state.status;
  return { ...state, status, consecutiveFailures };
}
