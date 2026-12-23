// O estado da conexão e a versão do servidor, para a tela Sobre.
import { createContext } from 'react';
import type { HealthInfo } from '../api/health.ts';
import type { ConnectionStatus } from './connection-state.ts';

export interface ServerStatus {
  status: ConnectionStatus;
  health: HealthInfo | null;
}

export const ServerStatusContext = createContext<ServerStatus>({
  status: 'connecting',
  health: null,
});
