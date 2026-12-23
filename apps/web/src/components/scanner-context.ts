// Quem recebe a leitura do leitor: a janela ou a tela que estiver por cima.
import { createContext, useContext, useEffect, useEffectEvent } from 'react';
import type { Scan } from '../logic/scanner.ts';

/** Trata a leitura; `false` diz que não é daqui e passa para quem está embaixo. */
export type ScanHandler = (scan: Scan) => false | undefined;

/** Registra quem trata; devolve como sair. */
export type RegisterScanHandler = (handler: ScanHandler) => () => void;

export const ScannerContext = createContext<RegisterScanHandler>(() => () => undefined);

/** Enquanto a tela estiver aberta, as leituras vêm para cá, com o cursor em qualquer lugar. */
export function useScanner(onScan: ScanHandler): void {
  const register = useContext(ScannerContext);
  const handle = useEffectEvent(onScan);
  useEffect(() => register((scan) => handle(scan)), [register]);
}
