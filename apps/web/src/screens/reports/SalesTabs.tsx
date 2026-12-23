// Abas Vendas por dia e Mais vendidos.
import { Link } from 'react-router';
import { reportFileName, type ReportPeriod } from '@pdv/domain';
import type { ProductProfit, ReportPeriodBody, SalesPeriodReport } from '../../api/types.ts';
import { useScrollRestore } from '../../components/scroll-memory.ts';
import {
  groupLabel,
  PRODUCT_SORTS,
  salesCsv,
  soldProfitText,
  topProductsCsv,
  type ProductSort,
} from '../../logic/reports.ts';
import { shortDay } from '../../logic/text.ts';
import {
  categoryLabel,
  quantityText,
  DownloadButton,
  LoadState,
  Money,
  useReport,
  useShowAll,
  type Frame,
} from './common.tsx';

function NoSales() {
  return (
    <section className="card">
      <p className="soft centered">Nenhuma venda no período.</p>
    </section>
  );
}

export function SalesTab({ period, frame }: { period: ReportPeriod; frame: Frame }) {
  const loaded = useReport<SalesPeriodReport>(
    `/api/reports/sales?from=${period.from}&to=${period.to}`,
  );
  const report = loaded.data;
  if (report === null) return frame(null, <LoadState loaded={loaded} />);
  const top = Math.max(1, ...report.rows.map((row) => row.revenueCents));
  const byDay = report.grouping === 'day';
  // Do mais novo para o mais antigo, só os dias com movimento (a planilha traz todos).
  const rows = report.rows.filter((row) => row.salesCount > 0 || row.refundsCents > 0).reverse();
  if (rows.length === 0) return frame(null, <NoSales />);
  return frame(
    <DownloadButton
      fileName={reportFileName('vendas', report.period)}
      build={() => salesCsv(report)}
    />,
    <>
      <section className="card flush">
        <table className="table compact sales-period">
          <thead>
            <tr>
              <th>{byDay ? 'Dia' : 'Mês'}</th>
              <th aria-hidden="true" />
              <th className="money">Vendas (R$)</th>
              <th className="money">Lucro (R$)</th>
              <th className="money">Quantas vendas</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="nowrap">{byDay ? shortDay(row.key) : groupLabel(row.key)}</td>
                <td className="bar-cell" aria-hidden="true">
                  <span
                    className="bar"
                    style={{ width: `${String(Math.max(0, (row.revenueCents / top) * 100))}%` }}
                  />
                </td>
                <td className="money">
                  <Money cents={row.revenueCents} />
                </td>
                <td className="money">
                  <Money cents={row.profitAfterFeesCents} />
                </td>
                <td className="money">{row.salesCount}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th>Total</th>
              <th />
              <th className="money">
                <Money cents={report.totals.revenueCents} />
              </th>
              <th className="money">
                <Money cents={report.totals.profitAfterFeesCents} />
              </th>
              <th className="money">{report.totals.salesCount}</th>
            </tr>
          </tfoot>
        </table>
      </section>
      <p className="soft">
        {byDay ? 'Dias' : 'Meses'} sem venda não aparecem. Este lucro já desconta o custo e as taxas
        do cartão. Perdas, sobras e acertos do estoque entram só na aba Lucro.
      </p>
    </>,
  );
}

/** O número que a coluna mostra é o que manda na ordem. */
const SORTS: Readonly<
  Record<ProductSort, { label: string; value: (row: ProductProfit) => number }>
> = {
  unidades: { label: 'Unidades', value: (row) => row.soldQtyMilli - row.returnedQtyMilli },
  vendas: { label: 'Vendas (R$)', value: (row) => row.revenueCents },
  lucro: { label: 'Lucro (R$)', value: (row) => row.profitCents },
};

function returnedText(qtyMilli: number): string {
  return `já sem ${quantityText(qtyMilli)} ${qtyMilli === 1000 ? 'devolvida' : 'devolvidas'}`;
}

export function TopProductsTab({
  period,
  sort,
  onSort,
  frame,
}: {
  period: ReportPeriod;
  sort: ProductSort;
  onSort: (sort: ProductSort) => void;
  frame: Frame;
}) {
  const loaded = useReport<{ period: ReportPeriodBody; products: ProductProfit[] }>(
    `/api/reports/products?from=${period.from}&to=${period.to}`,
  );
  const sorted = [...(loaded.data?.products ?? [])].sort(
    (a, b) => SORTS[sort].value(b) - SORTS[sort].value(a) || a.name.localeCompare(b.name, 'pt-BR'),
  );
  const list = useShowAll(sorted, 50);
  const report = loaded.data;
  useScrollRestore(report !== null);
  if (report === null) return frame(null, <LoadState loaded={loaded} />);
  if (sorted.length === 0) return frame(null, <NoSales />);
  return frame(
    <DownloadButton
      fileName={reportFileName('mais vendidos', report.period)}
      build={() => topProductsCsv(report.period, sorted)}
    />,
    <>
      <section className="card flush">
        <table className="table compact">
          <thead>
            <tr>
              <th>Produto</th>
              {PRODUCT_SORTS.map((item) => (
                <th
                  key={item}
                  className="money"
                  aria-sort={item === sort ? 'descending' : undefined}
                >
                  <button
                    type="button"
                    title="Colocar os maiores primeiro"
                    onClick={() => {
                      onSort(item);
                    }}
                  >
                    {SORTS[item].label}
                    {item === sort && ' ↓'}
                  </button>
                </th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {list.visible.map((row) => (
              <tr key={row.productId} className="opens">
                <td>
                  <Link className="row-link" to={`/produtos/${String(row.productId)}`}>
                    {row.name}
                  </Link>
                  <small>{categoryLabel(row.categoryName)}</small>
                </td>
                <td className="money">
                  {quantityText(SORTS.unidades.value(row))}
                  {row.returnedQtyMilli > 0 && <small>{returnedText(row.returnedQtyMilli)}</small>}
                </td>
                <td className="money">
                  <Money cents={row.revenueCents} />
                </td>
                <td className="money">
                  <Money cents={row.profitCents} />
                </td>
                <td className="money soft">{soldProfitText(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {list.more !== null && <div className="actions">{list.more}</div>}
      <p className="soft">Lucro antes das taxas do cartão e das perdas.</p>
    </>,
  );
}
