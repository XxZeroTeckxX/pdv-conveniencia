import type { ConnectionStatus } from '../connection/connection-state.ts';

interface ConnectionBannerProps {
  status: ConnectionStatus;
  maintenanceMessage: string | null;
}

/** Aviso de conexão com o servidor. Nada aparece enquanto está tudo certo. */
export function ConnectionBanner({ status, maintenanceMessage }: ConnectionBannerProps) {
  switch (status) {
    case 'online':
      return null;
    case 'connecting':
      return (
        <div className="connection-banner connecting" role="status">
          Conectando…
        </div>
      );
    case 'maintenance':
      return (
        <div className="connection-banner maintenance" role="alert">
          <strong>Sistema em manutenção.</strong> {maintenanceMessage ?? 'Aguarde um instante.'}
        </div>
      );
    case 'offline':
      return (
        <div className="connection-banner offline" role="alert">
          <strong>Sem conexão com o servidor.</strong> Volta sozinho em instantes.
        </div>
      );
  }
}
