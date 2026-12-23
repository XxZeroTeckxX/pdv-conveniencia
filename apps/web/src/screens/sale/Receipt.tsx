// Comprovante na tela: número da venda, itens, pagamentos e o troco em letra
// grande. Fica no lugar do carrinho vazio até o próximo produto ser lido (ou Enter): o campo
// de leitura continua ativo, para a leitura do próximo cliente não perder nenhum dígito.
// Não é cupom fiscal nem é impresso.
import { formatBRL, PAYMENT_METHOD_LABELS } from '@pdv/domain';
import type { FinalizeResult } from '../../api/types.ts';
import { amount, timeOf } from '../../logic/text.ts';

const WARNING_TEXT = {
  no_stock: 'vendido sem estoque. Falta lançar a mercadoria em Entrada.',
  expired_only: 'pode estar vencido. Confira a validade.',
} as const;

export function Receipt({ result }: { result: FinalizeResult }) {
  const { sale } = result;
  return (
    <section className="card sale-receipt" aria-label="Comprovante">
      <div className="card-header">
        <h2>Venda nº {sale.id} concluída</h2>
        <span className="soft">{timeOf(sale.at)}</span>
      </div>
      {sale.changeCents > 0 && (
        <p className="sale-change sale-change-big">
          Troco <strong>{formatBRL(sale.changeCents)}</strong>
        </p>
      )}
      <table className="table compact">
        <tbody>
          {sale.items.map((item) => (
            <tr key={item.lineNo}>
              <td>
                {item.packs} × {item.description}
              </td>
              <td className="money">{amount(item.grossCents)}</td>
            </tr>
          ))}
          {sale.promotions.map((promotion) => (
            <tr key={`combo-${String(promotion.promotionId)}`}>
              <td>
                Combo {promotion.name}
                {promotion.times > 1 && ` × ${String(promotion.times)}`}
              </td>
              <td className="money">{amount(-promotion.discountCents)}</td>
            </tr>
          ))}
          <tr>
            <td>
              <strong>Total</strong>
            </td>
            <td className="money">
              <strong>{amount(sale.totalCents)}</strong>
            </td>
          </tr>
          {sale.payments.map((payment) => (
            <tr key={payment.method}>
              <td>{PAYMENT_METHOD_LABELS[payment.method]}</td>
              <td className="money">{amount(payment.tenderedCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {result.warnings.map((warning) => (
        <p key={warning.lineNo} className="field-warning">
          {warning.description}: {WARNING_TEXT[warning.warning]}
        </p>
      ))}
    </section>
  );
}
