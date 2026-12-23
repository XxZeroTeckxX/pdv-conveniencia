// As janelas da venda que está indo para o servidor: gravando, sem resposta e
// pendente de antes. Nenhuma fecha com Esc: a pessoa decide o que fazer com a venda.
import type { ReactNode } from 'react';
import { formatBRL } from '@pdv/domain';
import type { CashStatus } from '../../api/types.ts';
import { OpenCashLink } from '../../components/OpenCashLink.tsx';
import { Overlay } from '../../components/Overlay.tsx';
import type { CatalogIndex } from '../../logic/catalog.ts';
import { pendingTotalCents, type PendingMeta, type SaleRequest } from '../../logic/pending-sale.ts';
import { requestItemsText } from '../../logic/sale-state.ts';
import { count, dayAndTime, shortDay } from '../../logic/text.ts';

/** As janelas da venda deixam a leitura chegar à tela, que decide pelo momento da venda. */
const passScan = (): false => false;

function SaleOverlay({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Overlay label={label} onScan={passScan}>
      <div className="card form">{children}</div>
    </Overlay>
  );
}

/** Produtos do próximo cliente, lidos antes de esta venda terminar. */
export function WaitingNote({ scans }: { scans: number }) {
  if (scans === 0) return null;
  return (
    <p className="field-warning" role="status">
      {count(scans, 'produto já passado espera', 'produtos já passados esperam')} esta venda
      terminar.
    </p>
  );
}

export function ConfirmingDialog({
  retries,
  changeCents,
  waiting,
}: {
  retries: number;
  changeCents: number;
  /** Leituras que esperam a venda terminar. */
  waiting: number;
}) {
  return (
    <SaleOverlay label="Confirmando venda">
      <h2>Gravando a venda…</h2>
      {changeCents > 0 && (
        <p className="sale-change">
          Troco <strong>{formatBRL(changeCents)}</strong>
        </p>
      )}
      {retries > 0 && (
        <p className="field-warning" role="alert">
          O servidor não respondeu. Tentando de novo ({retries + 1}). Não feche o programa: a venda
          não é cobrada duas vezes.
        </p>
      )}
      <WaitingNote scans={waiting} />
    </SaleOverlay>
  );
}

export function StuckDialog({
  problem,
  waiting,
  onRetry,
  onSetAside,
}: {
  /** O que o servidor respondeu. */
  problem: string | null;
  waiting: number;
  onRetry: () => void;
  onSetAside: () => void;
}) {
  return (
    <SaleOverlay label="Venda não confirmada">
      <h2>A venda não foi confirmada</h2>
      <p className="form-error" role="alert">
        O servidor deu erro{problem !== null ? `: ${problem}` : '.'}
      </p>
      <p className="soft">
        Tente de novo. Se continuar, guarde a venda: ela fica em “Vendas para conferir”, para enviar
        depois.
      </p>
      <WaitingNote scans={waiting} />
      <div className="actions">
        <button type="button" onClick={onSetAside}>
          Guardar para conferir
        </button>
        <button type="button" className="primary" autoFocus onClick={onRetry}>
          Tentar de novo
        </button>
      </div>
    </SaleOverlay>
  );
}

export function PendingAskDialog({
  request,
  meta,
  catalog,
  open,
  waiting,
  onSend,
  onSetAside,
}: {
  request: SaleRequest;
  meta: PendingMeta | null;
  catalog: CatalogIndex;
  open: CashStatus['open'];
  waiting: number;
  onSend: () => void;
  onSetAside: () => void;
}) {
  const savedAt = meta?.savedAt ?? null;
  return (
    <SaleOverlay label="Venda pendente">
      <h2>Uma venda ficou sem confirmar</h2>
      <p>
        Venda de <strong>{savedAt === null ? 'data desconhecida' : dayAndTime(savedAt)}</strong>,
        total <strong>{formatBRL(pendingTotalCents(request))}</strong>:{' '}
        {requestItemsText(request.lines, catalog)}.
      </p>
      <p className="soft">
        {open === null
          ? 'Para enviar agora, abra o caixa. Ou guarde para conferir depois.'
          : 'Se ela já foi refeita, guarde para conferir. Se não, envie: ela entra no caixa de ' +
            `${shortDay(open.businessDate).toLowerCase()}.`}
      </p>
      <WaitingNote scans={waiting} />
      <div className="actions">
        <button type="button" autoFocus onClick={onSetAside}>
          Guardar para conferir
        </button>
        {open === null ? (
          <OpenCashLink className="button primary" />
        ) : (
          <button type="button" className="primary" onClick={onSend}>
            Enviar agora
          </button>
        )}
      </div>
    </SaleOverlay>
  );
}
