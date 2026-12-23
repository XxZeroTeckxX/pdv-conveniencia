// Lista de vendas, usada no caixa de hoje, no dia escolhido e na procura. Clicar abre a venda.
import { Link } from 'react-router';
import { PAYMENT_METHOD_LABELS } from '@pdv/domain';
import type { SaleSummary } from '../api/types.ts';
import { amount, cashDayAndTime, dayAndTime, timeOf } from '../logic/text.ts';
import { useSingleUser } from '../session/SessionContext.tsx';

/** Marca da venda que não ficou como foi feita. */
export function SaleMark({ sale }: { sale: Pick<SaleSummary, 'status' | 'refundedCents'> }) {
  if (sale.status === 'cancelled') return <span className="badge red">Cancelada</span>;
  if (sale.refundedCents > 0) {
    return <span className="badge orange">Devolvido {amount(sale.refundedCents)}</span>;
  }
  return null;
}

/**
 * O dia ao lado da hora: `cash`, o do caixa (procura em várias datas); `calendar`, o da
 * folhinha (um caixa que ficou aberto mais de uma noite).
 */
type ShownDay = 'cash' | 'calendar';

function whenOf(sale: SaleSummary, day: ShownDay | undefined): string {
  if (day === undefined) return timeOf(sale.at);
  return day === 'cash' ? cashDayAndTime(sale.businessDate, sale.at) : dayAndTime(sale.at);
}

export function SalesTable({
  sales,
  day,
}: {
  sales: readonly SaleSummary[];
  day?: ShownDay | undefined;
}) {
  const singleUser = useSingleUser();
  return (
    <table className="table">
      <thead>
        <tr>
          <th>{day === undefined ? 'Hora' : 'Quando'}</th>
          <th>Pagamento</th>
          {!singleUser && <th>Quem</th>}
          <th className="money">Itens</th>
          <th className="money">Total</th>
        </tr>
      </thead>
      <tbody>
        {sales.map((sale) => (
          <tr key={sale.id} className={`opens${sale.status === 'cancelled' ? ' inactive' : ''}`}>
            <td className="nowrap">
              <Link className="row-link" to={`/vendas/${String(sale.id)}`}>
                {whenOf(sale, day)}
              </Link>
            </td>
            <td>
              {sale.methods.map((method) => PAYMENT_METHOD_LABELS[method]).join(', ')}{' '}
              <SaleMark sale={sale} />
            </td>
            {!singleUser && <td className="who">{sale.actor}</td>}
            <td className="money">{sale.itemCount}</td>
            <td className="money">{amount(sale.totalCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
