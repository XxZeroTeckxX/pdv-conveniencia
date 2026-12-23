// Ajustes › Sobre: versão e conexão, para quando alguém for dar suporte.
import { useContext } from 'react';
import type { ConnectionStatus } from '../connection/connection-state.ts';
import { ServerStatusContext } from '../connection/server-status.ts';

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connecting: 'Conectando…',
  online: 'Conectado',
  offline: 'Sem conexão',
  maintenance: 'Em manutenção',
};

export function AboutScreen() {
  const { status, health } = useContext(ServerStatusContext);
  return (
    <section className="card">
      <h2>PDV Conveniência</h2>
      <div>
        <div className="kv">
          <span>Versão</span>
          <strong>{health?.version ?? '—'}</strong>
        </div>
        <div className="kv">
          <span>Servidor</span>
          <strong>{STATUS_TEXT[status]}</strong>
        </div>
        <div className="kv">
          <span>Banco de dados</span>
          <strong>{health === null ? '—' : `esquema ${String(health.schemaVersion)}`}</strong>
        </div>
      </div>
    </section>
  );
}
