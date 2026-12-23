// A troca rápida de usuário (F12) está aberta? As telas com teclas próprias (a venda) param
// de tratar teclas e de puxar o foco enquanto ela estiver aberta: antes, o Esc que
// fechava a troca abria "Limpar a venda?", o Del tirava uma linha por trás e os dígitos do
// PIN caíam no campo de leitura.
import { createContext, useContext } from 'react';

export const QuickSwitchOpenContext = createContext(false);

export function useQuickSwitchOpen(): boolean {
  return useContext(QuickSwitchOpenContext);
}
