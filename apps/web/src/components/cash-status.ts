// O caixa aberto e o dia de hoje da loja, os mesmos em todas as telas.
import { createContext, useContext } from 'react';
import type { CashStatus } from '../api/types.ts';

export interface CashStatusValue {
  /** `null` até a primeira resposta. */
  status: CashStatus | null;
  /** Confere agora: o caixa acabou de abrir, de fechar ou de reabrir. */
  refresh: () => void;
  /**
   * Uma tela acabou de perguntar ao servidor: a faixa de cima passa a dizer o mesmo. Vender
   * dizia "o caixa está fechado" com a faixa ainda dizendo que ele estava aberto.
   */
  report: (status: CashStatus) => void;
}

export const CashStatusContext = createContext<CashStatusValue>({
  status: null,
  refresh: () => undefined,
  report: () => undefined,
});

export function useCashStatus(): CashStatusValue {
  return useContext(CashStatusContext);
}

/**
 * O dia de hoje para a loja: a noite do caixa vai além da meia-noite. Quem diz é o servidor; o
 * dia ficava o de quando a tela abriu, pelo relógio de cada computador.
 */
export function useStoreToday(): string | null {
  return useCashStatus().status?.today ?? null;
}
