// As entradas de mercadoria anteriores: a lista e o detalhe, com "Desfazer" enquanto
// nada da entrada saiu depois.
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { formatBRL, formatDate, formatQuantity, MILLI_PER_UNIT } from '@pdv/domain';
import { apiGet, apiSend, errorText } from '../api/client.ts';
import type { Entry, EntryLine, EntrySummary } from '../api/types.ts';
import { BackLink } from '../components/BackLink.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { ErrorMessage, OkMessage } from '../components/Message.tsx';
import { MoreButton } from '../components/MoreButton.tsx';
import { useNotice } from '../components/useNotice.ts';
import { usePagedList, type ListPage } from '../components/usePagedList.ts';
import { amount, dayAndTime } from '../logic/text.ts';
import { useSingleUser } from '../session/SessionContext.tsx';

const FAILURE = 'Não consegui carregar as entradas.';
const idOf = (entry: EntrySummary): number => entry.id;

async function fetchEntries(cursor: number | null): Promise<ListPage<EntrySummary>> {
  const params = new URLSearchParams({ limit: '50' });
  if (cursor !== null) params.set('beforeId', String(cursor));
  const page = await apiGet<{ entries: EntrySummary[]; nextBeforeId: number | null }>(
    `/api/stock/entries?${params.toString()}`,
  );
  return { items: page.entries, next: page.nextBeforeId };
}

export function EntriesScreen() {
  const singleUser = useSingleUser();
  const { items: entries, more, error } = usePagedList('entradas', fetchEntries, idOf, FAILURE);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <BackLink to="/entrada" />
          <h1>Entradas anteriores</h1>
        </div>
        <Link className="button primary" to="/entrada">
          Receber mercadoria
        </Link>
      </div>
      <ErrorMessage text={error} />
      {entries !== null && (
        <section className="card flush">
          {entries.length === 0 ? (
            <p className="soft centered">Nenhuma mercadoria recebida ainda.</p>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>Quando</th>
                  <th>Fornecedor ou nota</th>
                  {!singleUser && <th>Quem</th>}
                  <th className="money">Linhas</th>
                  <th className="money">Total</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr
                    key={entry.id}
                    className={entry.reversedAt === null ? 'opens' : 'opens inactive'}
                  >
                    <td className="nowrap">
                      <Link className="row-link" to={`/entradas/${String(entry.id)}`}>
                        {dayAndTime(entry.at)}
                      </Link>
                      {entry.reversedAt !== null && <small>Desfeita</small>}
                    </td>
                    <td className="long-text">{entry.note ?? '—'}</td>
                    {!singleUser && <td className="who">{entry.actor}</td>}
                    <td className="money">{entry.lineCount}</td>
                    <td className="money">{amount(entry.totalCostCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      <MoreButton onMore={more} />
    </div>
  );
}

/** "2 × 12 unidades"; solto, nada a dizer além da quantidade. */
function packText(line: EntryLine): string | null {
  if (line.packFactorMilli === MILLI_PER_UNIT) return null;
  return `${String(line.packs)} × ${formatQuantity(line.packFactorMilli)} unidades`;
}

/** "2 já tinham sido vendidas sem estoque": entraram e já saíram, e isso não é erro. */
function settledText(line: EntryLine): string | null {
  if (line.settledMilli === 0) return null;
  const sold = line.settledMilli === MILLI_PER_UNIT ? 'tinha sido vendida' : 'tinham sido vendidas';
  return `${formatQuantity(line.settledMilli)} já ${sold} sem estoque`;
}

export function EntryDetailScreen() {
  const { id } = useParams();
  const singleUser = useSingleUser();
  const passed = useNotice();
  const [notice, setNotice] = useState(passed);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState<string | null>(null);

  const load = useCallback((): void => {
    apiGet<{ entry: Entry }>(`/api/stock/entries/${id ?? ''}`)
      .then((response) => {
        setEntry(response.entry);
      })
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui abrir a entrada.'));
      });
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  const undo = (): void => {
    if (undoing) return;
    setUndoing(true);
    setNotice(null);
    apiSend<{ entry: Entry }>('POST', `/api/stock/entries/${id ?? ''}/undo`)
      .then((response) => {
        setEntry(response.entry);
        setNotice('Entrada desfeita.');
        setConfirming(false);
      })
      .catch((reason: unknown) => {
        setUndoError(errorText(reason, 'Não consegui desfazer.'));
        load(); // pode ter sido desfeita, e só a resposta se perdeu
      })
      .finally(() => {
        setUndoing(false);
      });
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <BackLink to="/entradas" />
          <h1>{entry === null ? 'Entrada' : `Entrada de ${dayAndTime(entry.at)}`}</h1>
          {entry !== null && (entry.note !== null || !singleUser) && (
            <p className="soft long-text">
              {[entry.note, singleUser ? null : entry.actor]
                .filter((text) => text !== null)
                .join(' · ')}
            </p>
          )}
        </div>
        {entry !== null && (
          <div className="actions">
            {entry.canUndo && (
              <button
                type="button"
                onClick={() => {
                  setUndoError(null);
                  setConfirming(true);
                }}
              >
                Desfazer entrada
              </button>
            )}
            <Link className="button primary" to="/entrada">
              Receber mais
            </Link>
          </div>
        )}
      </div>
      <OkMessage text={notice} />
      <ErrorMessage text={error} />
      {entry !== null && (
        <>
          {entry.reversedAt !== null && (
            <p className="field-warning">
              Desfeita em {dayAndTime(entry.reversedAt)}
              {!singleUser && entry.reversedBy !== null && ` por ${entry.reversedBy}`}.
            </p>
          )}
          <section className="card flush">
            <table className="table">
              <thead>
                <tr>
                  <th>Produto</th>
                  <th className="money">Quantidade</th>
                  <th>Validade</th>
                  <th className="money">Custo</th>
                </tr>
              </thead>
              <tbody>
                {entry.lines.map((line) => {
                  const packs = packText(line);
                  const settled = settledText(line);
                  return (
                    <tr key={line.lotId}>
                      <td>
                        <Link to={`/produtos/${String(line.productId)}`}>{line.productName}</Link>
                        {packs !== null && <small>{packs}</small>}
                        {settled !== null && <small>{settled}</small>}
                      </td>
                      <td className="money">{formatQuantity(line.qtyMilli)}</td>
                      <td>
                        {line.expiryDate === null ? (
                          <span className="soft">Sem validade</span>
                        ) : (
                          formatDate(line.expiryDate)
                        )}
                      </td>
                      <td className="money">{amount(line.totalCostCents)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>Total</td>
                  <td className="money">
                    <strong>{formatBRL(entry.totalCostCents)}</strong>
                  </td>
                </tr>
              </tfoot>
            </table>
          </section>
          {!entry.canUndo && entry.reversedAt === null && (
            <p className="soft">
              Parte desta entrada já saiu do estoque: não dá mais para desfazer. Se a quantidade
              estava errada, abra o produto e use Corrigir quantidade.
            </p>
          )}
        </>
      )}
      {confirming && entry !== null && entry.reversedAt === null && (
        <Dialog
          title="Desfazer esta entrada?"
          busy={undoing}
          error={undoError}
          actions={
            <button type="button" className="danger" disabled={undoing} onClick={undo}>
              {undoing ? 'Desfazendo…' : 'Desfazer entrada'}
            </button>
          }
          onClose={() => {
            setConfirming(false);
          }}
        >
          <p>
            Tudo o que ela trouxe sai do estoque, e o custo dos produtos volta ao de antes, se nada
            o mudou depois dela. Em seguida, lance a entrada certa.
          </p>
        </Dialog>
      )}
    </div>
  );
}
