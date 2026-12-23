// Confere o caixa e o dia de hoje a cada minuto, a cada troca de tela e ao voltar para a janela.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { businessDateFor, DEFAULT_SETTINGS } from '@pdv/domain';
import { apiGet } from '../api/client.ts';
import type { CashStatus } from '../api/types.ts';
import { CashStatusContext } from './cash-status.ts';
import { useRefresh } from './useRefresh.ts';

/** Sem resposta nenhuma ainda: o relógio daqui serve, para a tela abrir e dizer o que houve. */
function guess(): CashStatus {
  const today = businessDateFor(new Date(), DEFAULT_SETTINGS.storeHours);
  return { open: null, today, canReopen: false };
}

export function CashStatusProvider({ children }: { children: ReactNode }) {
  const { key } = useLocation();
  const [status, setStatus] = useState<CashStatus | null>(null);
  // Só a resposta do último pedido vale.
  const request = useRef(0);
  const refresh = useCallback(() => {
    request.current += 1;
    const mine = request.current;
    apiGet<CashStatus>('/api/cash/status', { background: true })
      .then((next) => {
        if (mine === request.current) setStatus(next);
      })
      .catch(() => {
        setStatus((current) => current ?? guess());
      });
  }, []);
  const report = useCallback((next: CashStatus) => {
    request.current += 1;
    setStatus(next);
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh, key]);
  useRefresh(refresh);
  const value = useMemo(() => ({ status, refresh, report }), [status, refresh, report]);
  return <CashStatusContext value={value}>{children}</CashStatusContext>;
}
