// Vendas que o servidor não confirmou, guardadas para conferir. "Enviar de novo" usa o
// mesmo identificador: se a venda já estava gravada, o servidor diz qual é, sem gravar outra
//. Antes, a lista só tinha a data e o valor, e a pessoa refazia a venda no escuro.
import { pendingTotalCents, type SetAsideSale } from '../../logic/pending-sale.ts';
import type { CatalogIndex } from '../../logic/catalog.ts';
import { requestItemsText } from '../../logic/sale-state.ts';
import { amount, dayAndTime } from '../../logic/text.ts';

export function SetAsideCard({
  sales,
  catalog,
  sending,
  onSend,
  onDrop,
}: {
  sales: readonly SetAsideSale[];
  catalog: CatalogIndex;
  /** Uma delas está indo para o servidor. */
  sending: boolean;
  onSend: (sale: SetAsideSale) => void;
  onDrop: (sale: SetAsideSale) => void;
}) {
  return (
    <section className="card sale-aside-list" aria-label="Vendas para conferir">
      <h2>Vendas para conferir</h2>
      <p className="soft">
        O servidor não confirmou. Envie de novo: se a venda já entrou, não entra outra vez.
      </p>
      <ul>
        {sales.map((item) => (
          <li key={item.request.clientId}>
            <p>
              <span>{item.savedAt === null ? 'Sem data' : dayAndTime(item.savedAt)}</span>
              <strong className="money">{amount(pendingTotalCents(item.request))}</strong>
            </p>
            <p className="soft long-text">{requestItemsText(item.request.lines, catalog)}</p>
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={sending}
                onClick={() => {
                  onSend(item);
                }}
              >
                Enviar de novo
              </button>
              <button
                type="button"
                disabled={sending}
                title="Você já refez esta venda, ou viu que ela entrou"
                onClick={() => {
                  onDrop(item);
                }}
              >
                Já conferi
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
