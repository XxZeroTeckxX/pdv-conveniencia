import { useEffect, useState } from 'react';
import { fetchHealth } from '../api/health.ts';
import {
  HEALTH_INTERVAL_MS,
  initialConnectionState,
  onHealthFailure,
  onHealthMaintenance,
  onHealthSuccess,
  type ConnectionState,
} from './connection-state.ts';

/** Confere a saúde do servidor agora e depois a cada 2 s, enquanto a tela estiver aberta. */
export function useServerConnection(): ConnectionState {
  const [state, setState] = useState(initialConnectionState);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const check = async (): Promise<void> => {
      try {
        const result = await fetchHealth();
        if (!stopped) {
          setState((current) =>
            result.kind === 'ok'
              ? onHealthSuccess(current, result.health)
              : onHealthMaintenance(current, result.message),
          );
        }
      } catch {
        if (!stopped) setState(onHealthFailure);
      }
      if (!stopped) {
        timer = setTimeout(() => void check(), HEALTH_INTERVAL_MS);
      }
    };

    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, []);

  return state;
}
