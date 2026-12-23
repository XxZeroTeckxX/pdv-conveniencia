// Venda que ainda não tem resposta do servidor, avisada fora da tela Vender. Antes, só
// Vender falava dela: dava para fechar o caixa sem a venda, e ela sobrava na conferência.
import { useSyncExternalStore } from 'react';
import { Link, useLocation } from 'react-router';
import { formatBRL } from '@pdv/domain';
import {
  PENDING_SALE_KEY,
  pendingTotalCents,
  SET_ASIDE_KEY,
  storagePendingStore,
} from '../logic/pending-sale.ts';

/** O armazenamento não avisa o que muda nesta mesma aba: olha de tempos em tempos. */
const LOOK_EVERY_MS = 2000;

function subscribe(onChange: () => void): () => void {
  const timer = window.setInterval(onChange, LOOK_EVERY_MS);
  window.addEventListener('storage', onChange);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('storage', onChange);
  };
}

/** O texto guardado, que só muda quando a venda muda. */
function useStored(key: string): string | null {
  return useSyncExternalStore(subscribe, () => window.localStorage.getItem(key));
}

export function PendingSaleBanner() {
  const path = useLocation().pathname;
  const hasPending = useStored(PENDING_SALE_KEY) !== null;
  const hasAside = useStored(SET_ASIDE_KEY) !== null;
  if (path === '/venda') return null;
  const store = storagePendingStore(window.localStorage);
  const pending = hasPending ? store.load() : null;
  if (pending !== null) {
    return (
      <div className="reminder-banner" role="alert">
        <strong>Uma venda de {formatBRL(pendingTotalCents(pending))} ainda não foi gravada.</strong>{' '}
        <Link to="/venda">Gravar agora</Link>
      </div>
    );
  }
  // As guardadas para conferir importam onde se confere o dinheiro, e no Início.
  const shown = path === '/' || path.startsWith('/caixa');
  const waiting = hasAside && shown ? store.setAsideList().length : 0;
  if (waiting === 0) return null;
  return (
    <div className="reminder-banner" role="alert">
      {waiting === 1 ? 'Há 1 venda' : `Há ${String(waiting)} vendas`} para conferir.{' '}
      <Link to="/venda">Conferir em Vender</Link>
    </div>
  );
}
