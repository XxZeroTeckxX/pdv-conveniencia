// Quantas vendas houve. A cancelada no caixa em que foi feita não conta como venda,
// nem entra na média. A cancelada noutro dia continua contando no dia dela: um dia já visto
// não muda depois. O dinheiro segue a A venda soma, e o cancelamento desconta.

const CANCELLED_SAME_DAY =
  '(s.cancellation_id IS NOT NULL AND s.cash_session_id = ' +
  '(SELECT r.cash_session_id FROM returns r WHERE r.id = s.cancellation_id))';

/** Colunas `count` e `cancelled` (o valor das que não contam) de uma consulta em `sales s`. */
export const COUNTED_SALES =
  `coalesce(sum(NOT ${CANCELLED_SAME_DAY}), 0) AS count, ` +
  `coalesce(sum(CASE WHEN ${CANCELLED_SAME_DAY} THEN s.total_cents ELSE 0 END), 0) AS cancelled`;
