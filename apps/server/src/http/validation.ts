// Toda entrada da API passa por um esquema. O erro sai em português
// e com o nome que o campo tem na tela: o texto do zod é em inglês e técnico.
import { isIsoDate } from '@pdv/domain';
import { z } from 'zod';
import { AppError } from '../errors.ts';

/** Como a tela chama cada campo que a pessoa preenche. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  amountCents: 'Valor',
  businessDate: 'Dia',
  code: 'Código',
  coinsCents: 'Total das moedas',
  countedQtyMilli: 'Quantidade contada',
  expiryAlertDays: 'Dias de aviso da validade',
  expiryDate: 'Validade',
  factorMilli: 'Unidades',
  from: 'Data',
  label: 'Nome da embalagem',
  leftInDrawerCents: 'Fica na gaveta',
  minStockMilli: 'Avisar quando restar menos de',
  name: 'Nome',
  note: 'Observação',
  openingFloatCents: 'Dinheiro na gaveta',
  takenOutCents: 'Dinheiro tirado da gaveta',
  ownPriceCents: 'Preço da embalagem',
  packs: 'Quantidade',
  priceCents: 'Preço',
  product: 'Produto vendido',
  productIds: 'Produtos do item',
  q: 'Busca',
  qtyMilli: 'Quantidade',
  reason: 'Motivo',
  refCost: 'Custo',
  to: 'Data',
  totalCostCents: 'Custo',
};

/** Data que existe no calendário ("2026-12-18"). */
export const isoDate = z.string().refine(isIsoDate, 'essa data não existe');

type Issue = z.core.$ZodIssue;

function problem(issue: Issue): string {
  if (issue.code === 'too_big') {
    if (issue.origin === 'string') return `use no máximo ${String(issue.maximum)} letras`;
    if (issue.origin === 'array') return `no máximo ${String(issue.maximum)}`;
    return 'número grande demais';
  }
  if (issue.code === 'too_small') return 'número pequeno demais';
  // `custom` é regra nossa, com a mensagem já em português.
  if (issue.code === 'custom') return issue.message;
  return 'valor que não dá para usar';
}

function describe(issue: Issue): string {
  const [list, index] = issue.path;
  const line = list === 'lines' && typeof index === 'number' ? `Linha ${String(index + 1)}: ` : '';
  const field = issue.path.findLast((part) => typeof part === 'string');
  const label = field === undefined ? undefined : FIELD_LABELS[field];
  if (label === undefined) return `${line}não consegui entender o que foi enviado. Tente de novo.`;
  return `${line}${label}: ${problem(issue)}.`;
}

export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  // Endereço digitado com texto no lugar do número (/produtos/abc).
  if (issue?.path.length === 1 && issue.path[0] === 'id') {
    throw new AppError('NOT_FOUND', 'Não existe nada neste endereço.', { status: 404 });
  }
  const text = issue === undefined ? 'Dados inválidos.' : describe(issue);
  throw new AppError('VALIDATION', text.charAt(0).toUpperCase() + text.slice(1));
}
