// Aba Valor do estoque: quanto dinheiro está parado na loja, onde, e
// quanto está para vencer. A planilha traz também as validades e o preço de cada produto.
import { Link } from 'react-router';
import { reportFileName } from '@pdv/domain';
import type { ExpiryReport, MarginRow, StockValueReport } from '../../api/types.ts';
import { useScrollRestore } from '../../components/scroll-memory.ts';
import { stockCsv, stockSaleText } from '../../logic/reports.ts';
import { amount, count, storeDay } from '../../logic/text.ts';
import { BigPrice } from '../cash/CashParts.tsx';
import {
  categoryLabel,
  quantityText,
  DownloadButton,
  LoadState,
  useReport,
  useShowAll,
  type Frame,
} from './common.tsx';

export function StockTab({ frame }: { frame: Frame }) {
  const loaded = useReport<StockValueReport>('/api/reports/stock');
  const expiry = useReport<ExpiryReport>('/api/reports/expiry').data;
  const margins = useReport<{ products: MarginRow[] }>('/api/reports/margins').data;
  const list = useShowAll(loaded.data?.products ?? [], 50);
  const report = loaded.data;
  useScrollRestore(report !== null);
  if (report === null) return frame(null, <LoadState loaded={loaded} />);
  const { totals } = report;
  const day = storeDay(report.at);
  return frame(
    expiry !== null && margins !== null && (
      <DownloadButton
        fileName={reportFileName('estoque', { from: day, to: day })}
        build={() => stockCsv(report, expiry, margins.products)}
      />
    ),
    <>
      <div className="cols">
        <section className="card">
          <h2>Por categoria</h2>
          <table className="table compact">
            <thead>
              <tr>
                <th>Categoria</th>
                <th className="money">Custo (R$)</th>
                <th className="money">Venda (R$)</th>
              </tr>
            </thead>
            <tbody>
              {report.byCategory.map((row) => (
                <tr key={row.categoryId ?? 'sem'}>
                  <td>
                    {categoryLabel(row.name)}
                    <small>{count(row.productsCount, 'produto', 'produtos')}</small>
                  </td>
                  <td className="money">{amount(row.costCents)}</td>
                  <td className="money">{amount(row.saleValueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <div className="stack">
          <section className="tag stack" aria-label="Valor do estoque">
            <div>
              <p>O estoque custou</p>
              <BigPrice cents={totals.costCents} medium />
            </div>
            <p>{stockSaleText(totals)}</p>
          </section>
          {expiry !== null && expiry.lots.length > 0 && (
            <section className="card">
              <h2>Para vencer</h2>
              {expiry.totals.expiredCostCents > 0 && (
                <div className="kv">
                  <Link to="/produtos?ver=expired">Já vencido</Link>
                  <strong className="negative">{amount(expiry.totals.expiredCostCents)}</strong>
                </div>
              )}
              {expiry.totals.expiringCostCents > 0 && (
                <div className="kv">
                  <Link to="/produtos?ver=expiring">
                    Vence em até {count(expiry.days, 'dia', 'dias')}
                  </Link>
                  <strong>{amount(expiry.totals.expiringCostCents)}</strong>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      <section className="card">
        <h2>Onde está o dinheiro</h2>
        {report.products.length === 0 ? (
          <p className="soft">Nenhum produto em estoque.</p>
        ) : (
          <table className="table compact">
            <thead>
              <tr>
                <th>Produto</th>
                <th className="money">Quantidade</th>
                <th className="money">Custo (R$)</th>
                <th className="money">Venda (R$)</th>
              </tr>
            </thead>
            <tbody>
              {list.visible.map((row) => (
                <tr key={row.productId} className={row.active ? 'opens' : 'opens inactive'}>
                  <td>
                    <Link className="row-link" to={`/produtos/${String(row.productId)}`}>
                      {row.name}
                    </Link>
                    <small>
                      {categoryLabel(row.categoryName)}
                      {!row.active && ' · Fora de linha'}
                    </small>
                  </td>
                  <td className="money">{quantityText(row.qtyMilli)}</td>
                  <td className="money">{amount(row.costCents)}</td>
                  <td className="money">{amount(row.saleValueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {list.more !== null && <div className="actions">{list.more}</div>}
      </section>
      <p className="soft">O que foi vendido sem estoque não entra nesta conta.</p>
    </>,
  );
}
