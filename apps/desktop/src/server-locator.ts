// Procura o servidor: o IP reservado primeiro, o nome do PC depois.
//
// A ordem importa: o carrinho e a venda pendente ficam no armazenamento da página, que é
// separado por origem (endereço + porta). Abrindo ora pelo nome, ora pelo IP, a venda
// pendente ficava "presa" na outra origem. O IP reservado no roteador não depende de o nome
// resolver na rede, e não deixa outro aparelho responder pelo nome (LLMNR/NetBIOS) e colher
// PINs. O nome só é tentado quando o IP não responde (ou não foi configurado).
import type { ConnectionConfig } from './connection-config.ts';

export interface Candidate {
  label: string;
  origin: string;
}

/** Diz se há um servidor do PDV respondendo nesse endereço. */
export type Probe = (origin: string) => Promise<boolean>;

export function candidatesFor(config: ConnectionConfig): Candidate[] {
  const byName: Candidate = {
    label: config.servidor,
    origin: `http://${config.servidor}:${String(config.porta)}`,
  };
  if (config.ipReserva === null || config.ipReserva === config.servidor) return [byName];
  return [
    { label: config.ipReserva, origin: `http://${config.ipReserva}:${String(config.porta)}` },
    byName,
  ];
}

export async function locateServer(
  config: ConnectionConfig,
  probe: Probe,
): Promise<Candidate | null> {
  for (const candidate of candidatesFor(config)) {
    if (await probe(candidate.origin)) return candidate;
  }
  return null;
}

/**
 * Sonda real: /api/health respondendo "ok", ou "em manutenção" (o servidor está lá; a
 * própria interface mostra o aviso de manutenção).
 */
export function httpProbe(timeoutMs = 1500): Probe {
  return async (origin) => {
    try {
      const response = await fetch(`${origin}/api/health`, {
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      });
      const body = (await response.json()) as { status?: unknown; error?: { code?: unknown } };
      if (response.ok) return body.status === 'ok';
      return response.status === 503 && body.error?.code === 'MAINTENANCE';
    } catch {
      return false;
    }
  };
}
