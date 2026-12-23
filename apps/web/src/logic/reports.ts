// Tela Relatórios: a aba e o período no endereço (voltar e recarregar não
// perdem a escolha), o período de/até digitado, a conta do lucro em palavras de todo dia
// e a planilha CSV de cada aba.
import {
  csvDate,
  csvMoney,
  csvPercent,
  csvQuantity,
  divideRoundHalfUp,
  formatBRL,
  formatDate,
  formatUnitCostNumber,
  marginOf,
  PAYMENT_METHOD_LABELS,
  periodProblem,
  presetPeriod,
  REPORT_PRESETS,
  toCsv,
  type CsvCell,
  type ProfitTotals,
  type ReportPeriod,
  type ReportPreset,
} from '@pdv/domain';
import type {
  ClosingsReport,
  ExpiryReport,
  MarginRow,
  ProductProfit,
  ProfitReport,
  SalesPeriodReport,
  StockValueReport,
} from '../api/types.ts';
import { percentText } from './product-list.ts';
import { count, storeDay, timeOf } from './text.ts';
import { dateProblem, parseEndDate, parsePastDate } from './typed-date.ts';

export const REPORT_TABS = ['lucro', 'vendas', 'mais-vendidos', 'estoque'] as const;
export type ReportTab = (typeof REPORT_TABS)[number];

export const REPORT_TAB_LABELS: Readonly<Record<ReportTab, string>> = {
  lucro: 'Lucro',
  vendas: 'Vendas por dia',
  'mais-vendidos': 'Mais vendidos',
  estoque: 'Valor do estoque',
};

/** As abas que usam o período (o valor do estoque é o de agora). */
export const TABS_WITH_PERIOD: ReadonlySet<ReportTab> = new Set([
  'lucro',
  'vendas',
  'mais-vendidos',
]);

/** As ordens de "Mais vendidos": o que mais vendeu, o que mais rendeu ou o que mais lucrou. */
export const PRODUCT_SORTS = ['unidades', 'vendas', 'lucro'] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export interface PeriodState {
  period: ReportPeriod;
  /** O período pronto que a pessoa escolheu; `null` para as datas digitadas. */
  preset: ReportPreset | null;
}

export interface ReportState extends PeriodState {
  tab: ReportTab;
  sort: ProductSort;
}

/** Cada período pronto no endereço (`?periodo=`). */
const PRESET_NAMES: Readonly<Record<ReportPreset, string>> = {
  today: 'hoje',
  yesterday: 'ontem',
  week: 'semana',
  month: 'mes',
  'last-month': 'mes-passado',
  year: 'ano',
};

/**
 * Lê o período do endereço: o pronto pelo nome (`?periodo=semana`) ou as datas digitadas
 * (`?de=&ate=`); sem nenhum que valha, este mês. Guardando só as datas, na segunda-feira "Esta
 * semana" acendia "Hoje", e o título dizia "Lucro de hoje".
 */
export function readPeriod(params: URLSearchParams, today: string): PeriodState {
  const name = params.get('periodo');
  const preset = REPORT_PRESETS.find((item) => PRESET_NAMES[item] === name);
  if (preset !== undefined) return { period: presetPeriod(preset, today), preset };
  const from = params.get('de');
  const to = params.get('ate');
  if (from !== null && to !== null && periodProblem({ from, to }) === null) {
    return { period: { from, to }, preset: null };
  }
  return { period: presetPeriod('month', today), preset: 'month' };
}

/** O período no endereço. O pronto vai pelo nome: "hoje" continua hoje quando o dia muda. */
export function periodParams({ period, preset }: PeriodState): Record<string, string> {
  return preset === null ? { de: period.from, ate: period.to } : { periodo: PRESET_NAMES[preset] };
}

/** A aba (`?aba=`), o período e a ordem dos mais vendidos (`?ordem=`). */
export function readReportState(params: URLSearchParams, today: string): ReportState {
  const tab = REPORT_TABS.find((item) => item === params.get('aba')) ?? 'lucro';
  const sort = PRODUCT_SORTS.find((item) => item === params.get('ordem')) ?? 'unidades';
  return { tab, sort, ...readPeriod(params, today) };
}

/** O endereço da aba, do período e da ordem. */
export function reportSearch(state: ReportState): string {
  const search = new URLSearchParams({ aba: state.tab, ...periodParams(state) });
  if (state.sort !== 'unidades') search.set('ordem', state.sort);
  return `?${search.toString()}`;
}

/** Período digitado em dd/mm/aaaa, ou sem o ano ("28/12 a 05/01"). */
export function customPeriod(
  fromText: string,
  toText: string,
  today: string,
): { ok: true; period: ReportPeriod } | { ok: false; error: string } {
  const from = parsePastDate(fromText, today);
  if (from === null) {
    return {
      ok: false,
      error: dateProblem(fromText, 'Digite a primeira data (dd/mm/aaaa).') ?? '',
    };
  }
  const to = parseEndDate(toText, from, today);
  if (to === null) {
    return { ok: false, error: dateProblem(toText, 'Digite a segunda data (dd/mm/aaaa).') ?? '' };
  }
  const period = { from, to };
  const problem = periodProblem(period);
  return problem === null ? { ok: true, period } : { ok: false, error: problem };
}

/** "01/12/2026 a 20/12/2026" ou "20/12/2026". */
export function periodText(period: ReportPeriod): string {
  return period.from === period.to
    ? formatDate(period.from)
    : `${formatDate(period.from)} a ${formatDate(period.to)}`;
}

// ---------------------------------------------------------------------------------------
// A conta do lucro

export interface ProfitLine {
  label: string;
  cents: number;
  /** `item` é uma parcela (com sinal); `subtotal` e `result`, um resultado da conta. */
  kind: 'item' | 'subtotal' | 'result';
  hint?: string;
}

/** A conta inteira, de cima para baixo. */
export function profitLines(
  totals: ProfitTotals,
  counts: { returnsCount: number; cancellationsCount: number },
): ProfitLine[] {
  const returns = [
    counts.returnsCount > 0 ? count(counts.returnsCount, 'devolução', 'devoluções') : null,
    counts.cancellationsCount > 0
      ? count(counts.cancellationsCount, 'cancelamento', 'cancelamentos')
      : null,
  ].filter((item) => item !== null);
  return [
    { label: 'Vendas pelo preço cheio', cents: totals.grossCents, kind: 'item' },
    { label: 'Desconto dos combos', cents: -totals.discountCents, kind: 'item' },
    {
      label: 'Devoluções e cancelamentos',
      cents: -totals.refundsCents,
      kind: 'item',
      ...(returns.length > 0 ? { hint: returns.join(' e ') } : {}),
    },
    { label: 'Vendas', cents: totals.revenueCents, kind: 'subtotal' },
    { label: 'Custo dos produtos', cents: -totals.costCents, kind: 'item' },
    { label: 'Lucro antes das taxas', cents: totals.grossProfitCents, kind: 'subtotal' },
    { label: 'Taxas do cartão', cents: -totals.feesCents, kind: 'item' },
    { label: 'Lucro depois das taxas', cents: totals.profitAfterFeesCents, kind: 'subtotal' },
    {
      label: 'Perdas',
      cents: -totals.lossesCents,
      kind: 'item',
      hint: 'perda, quebra, vencido, falta na contagem e devolução que não voltou ao estoque',
    },
    {
      label: 'Sobras na contagem do estoque',
      cents: totals.gainsCents,
      kind: 'item',
      hint: 'havia mais na loja do que no sistema',
    },
    {
      label: 'Acerto de vendas sem estoque',
      cents: totals.settlementCents,
      kind: 'item',
      hint: 'diferença entre o custo usado na venda e o da mercadoria que chegou depois',
    },
    { label: 'Lucro', cents: totals.resultCents, kind: 'result' },
  ];
}

export interface ProfitBar {
  label: string;
  cents: number;
  kind: 'total' | 'minus' | 'plus' | 'result';
  /** Largura da barra, de 0 a 100, em proporção à maior parcela. */
  width: number;
}

/**
 * A conta resumida, para as barras: vendas menos custo, taxas e perdas dá o lucro. Sobra e
 * acerto só aparecem quando existem.
 */
export function profitBars(totals: ProfitTotals): ProfitBar[] {
  const extra = (label: string, cents: number): Omit<ProfitBar, 'width'>[] =>
    cents === 0 ? [] : [{ label, cents, kind: cents < 0 ? 'minus' : 'plus' }];
  const bars: Omit<ProfitBar, 'width'>[] = [
    { label: 'Vendas', cents: totals.revenueCents, kind: 'total' },
    { label: 'Custo dos produtos', cents: -totals.costCents, kind: 'minus' },
    { label: 'Taxas do cartão', cents: -totals.feesCents, kind: 'minus' },
    { label: 'Perdas', cents: -totals.lossesCents, kind: 'minus' },
    ...extra('Sobras na contagem do estoque', totals.gainsCents),
    ...extra('Acerto de vendas sem estoque', totals.settlementCents),
    { label: 'Lucro', cents: totals.resultCents, kind: 'result' },
  ];
  const top = Math.max(1, ...bars.map((bar) => Math.abs(bar.cents)));
  return bars.map((bar) => ({
    ...bar,
    cents: bar.cents === 0 ? 0 : bar.cents, // −0 viraria "−0,00"
    width: (Math.abs(bar.cents) / top) * 100,
  }));
}

export interface ProfitNote {
  text: string;
  /** Pede ação; os outros só explicam. */
  warning: boolean;
}

/**
 * O que os números não dizem sozinhos: o vendido sem custo conta inteiro como lucro, e o
 * acerto é de vendas já feitas. Vendia sem custo num dia, "sobraram R$ 100 de cada R$ 100"; no
 * dia de lançar a mercadoria, "Prejuízo de hoje", sem ter vendido nada.
 */
export function profitNotes({
  totals,
  withoutCost,
}: Pick<ProfitReport, 'totals' | 'withoutCost'>): ProfitNote[] {
  const notes: ProfitNote[] = [];
  if (withoutCost.revenueCents > 0) {
    notes.push({
      text:
        `${formatBRL(withoutCost.revenueCents)} são de produtos vendidos sem custo: contam ` +
        'inteiros como lucro. ' +
        (withoutCost.stillMissing
          ? 'Lance a mercadoria em Entrada, ou ponha o custo na página do produto.'
          : 'O custo só entrou no sistema depois.'),
      warning: withoutCost.stillMissing,
    });
  }
  if (totals.settlementCents < 0) {
    notes.push({
      text:
        `Os ${formatBRL(-totals.settlementCents)} do acerto não são dinheiro perdido: são custo ` +
        'de mercadoria vendida antes de ser lançada em Entrada. O dinheiro dessas vendas está no ' +
        'dia em que elas foram feitas.',
      warning: false,
    });
  }
  return notes;
}

type SoldFigures = Pick<ProductProfit, 'revenueCents' | 'costCents' | 'profitCents'>;

/** "37%" das vendas; vendido sem custo, "Sem custo": 100% seria mentira. */
export function soldProfitText(row: SoldFigures): string {
  return soldWithoutCost(row) ? 'Sem custo' : percentText(row.profitCents, row.revenueCents);
}

function soldWithoutCost({ revenueCents, costCents }: Omit<SoldFigures, 'profitCents'>): boolean {
  return costCents === 0 && revenueCents > 0;
}

const PROFIT_TITLES: Readonly<Record<ReportPreset, string>> = {
  today: 'de hoje',
  yesterday: 'de ontem',
  week: 'desta semana',
  month: 'deste mês',
  'last-month': 'do mês passado',
  year: 'deste ano',
};

/** "Lucro deste mês", "Prejuízo de ontem"; das datas digitadas, "Lucro de 01/12/2026 a …". */
export function profitTitle(resultCents: number, { period, preset }: PeriodState): string {
  const when = preset === null ? `de ${periodText(period)}` : PROFIT_TITLES[preset];
  return `${resultCents < 0 ? 'Prejuízo' : 'Lucro'} ${when}`;
}

/**
 * "31 vendas, em média R$ 16,22 cada."; `null` sem venda. A média é do que cada cliente levou:
 * dividir as Vendas da tela, já sem o devolvido, dava outro número.
 */
export function averageText(totals: ProfitTotals): string | null {
  if (totals.averageTicketCents === null) return null;
  const returned = totals.refundsCents > totals.cancelledCents;
  return (
    `${count(totals.salesCount, 'venda', 'vendas')}, em média ` +
    `${formatBRL(totals.averageTicketCents)} cada${returned ? ' (antes das devoluções)' : ''}.`
  );
}

/** "Vendendo tudo, entram R$ 1.500,00: lucro de R$ 600,00." */
export function stockSaleText(totals: StockValueReport['totals']): string {
  const profit = totals.saleValueCents - totals.costCents;
  const result =
    profit === 0
      ? 'nem lucro nem prejuízo'
      : `${profit < 0 ? 'prejuízo' : 'lucro'} de ${formatBRL(Math.abs(profit))}`;
  return `Vendendo tudo, entram ${formatBRL(totals.saleValueCents)}: ${result}.`;
}

/** "De cada R$\u00a0100 vendidos, sobraram R$ 35."; `null` sem venda. */
export function profitShare(totals: ProfitTotals): string | null {
  if (totals.revenueCents <= 0) return null;
  const share = divideRoundHalfUp(totals.resultCents * 100, totals.revenueCents);
  // Sobra grande na contagem dá lucro maior que as vendas: a frase não faria sentido.
  if (share > 100) return null;
  const reais = Math.abs(share);
  const verb =
    share < 0 ? (reais === 1 ? 'faltou' : 'faltaram') : reais === 1 ? 'sobrou' : 'sobraram';
  return share === 0
    ? 'De cada R$\u00a0100 vendidos, não sobrou nada.'
    : `De cada R$\u00a0100 vendidos, ${verb} R$\u00a0${String(reais)}.`;
}

// ---------------------------------------------------------------------------------------
// Planilhas

interface CsvSection {
  title: string | null;
  header: readonly string[];
  rows: readonly (readonly CsvCell[])[];
}

/** Várias tabelas numa planilha só, com o título de cada uma e uma linha em branco entre. */
export function csvSections(sections: readonly CsvSection[]): string {
  const parts = sections.map((section) => {
    const title = section.title === null ? '' : toCsv([section.title], []).slice(1);
    return title + toCsv(section.header, section.rows).slice(1);
  });
  return `\uFEFF${parts.join('\r\n')}`;
}

const categoryName = (name: string | null): string => name ?? 'Sem categoria';

type ProductFigures = Pick<
  ProductProfit,
  'soldQtyMilli' | 'returnedQtyMilli' | 'revenueCents' | 'costCents' | 'profitCents' | 'lossCents'
>;

function productCells(name: string, category: string | null, item: ProductFigures): CsvCell[] {
  return [
    name,
    category,
    csvQuantity(item.soldQtyMilli),
    csvQuantity(item.returnedQtyMilli),
    csvMoney(item.revenueCents),
    csvMoney(item.costCents),
    csvMoney(item.profitCents),
    soldWithoutCost(item) ? null : csvPercent(marginOf(item.profitCents, item.revenueCents)),
    csvMoney(item.lossCents),
  ];
}

function productRows(products: readonly ProductProfit[]): CsvCell[][] {
  const sum = (key: keyof ProductFigures): number =>
    products.reduce((total, item) => total + item[key], 0);
  return [
    ...products.map((item) => productCells(item.name, categoryName(item.categoryName), item)),
    productCells('Total', null, {
      soldQtyMilli: sum('soldQtyMilli'),
      returnedQtyMilli: sum('returnedQtyMilli'),
      revenueCents: sum('revenueCents'),
      costCents: sum('costCents'),
      profitCents: sum('profitCents'),
      lossCents: sum('lossCents'),
    }),
  ];
}

const PRODUCT_HEADER = [
  'Produto',
  'Categoria',
  'Vendidos',
  'Devolvidos',
  'Vendas (R$)',
  'Custo (R$)',
  'Lucro (R$)',
  'Lucro (%)',
  'Perdas (R$)',
] as const;

export function profitCsv(report: ProfitReport): string {
  return csvSections([
    {
      title: `Lucro de ${periodText(report.period)}`,
      header: ['Conta', 'Valor (R$)'],
      rows: [
        ...profitLines(report.totals, report).map((line) => [line.label, csvMoney(line.cents)]),
        ['Lucro antes das taxas (%)', csvPercent(report.totals.grossMarginBps)],
        ['Vendido sem custo (R$)', csvMoney(report.withoutCost.revenueCents)],
        ['Número de vendas', { number: String(report.totals.salesCount) }],
        [
          'Média por venda (R$)',
          report.totals.averageTicketCents === null
            ? null
            : csvMoney(report.totals.averageTicketCents),
        ],
      ],
    },
    {
      title: 'Como os clientes pagaram',
      header: [
        'Forma',
        'Recebido (R$)',
        'Devolvido (R$)',
        'Vendas (R$)',
        'Custo (R$)',
        'Taxas (R$)',
        'Lucro depois das taxas (R$)',
      ],
      rows: report.byMethod.map((row) => [
        PAYMENT_METHOD_LABELS[row.method],
        csvMoney(row.salesCents),
        csvMoney(row.refundsCents),
        csvMoney(row.revenueCents),
        csvMoney(row.costCents),
        csvMoney(row.feesCents),
        csvMoney(row.profitCents),
      ]),
    },
    {
      title: 'Por categoria',
      header: ['Categoria', 'Vendas (R$)', 'Custo (R$)', 'Lucro (R$)', 'Lucro (%)', 'Perdas (R$)'],
      rows: report.byCategory.map((row) => [
        categoryName(row.name),
        csvMoney(row.revenueCents),
        csvMoney(row.costCents),
        csvMoney(row.profitCents),
        soldWithoutCost(row) ? null : csvPercent(row.marginBps),
        csvMoney(row.lossCents),
      ]),
    },
    {
      title: 'Combos',
      header: ['Combo', 'Vezes', 'Desconto dado (R$)'],
      rows: report.byPromotion.map((row) => [
        row.name,
        { number: String(row.times) },
        csvMoney(row.discountCents),
      ]),
    },
    { title: 'Por produto', header: PRODUCT_HEADER, rows: productRows(report.byProduct) },
  ]);
}

export function topProductsCsv(period: ReportPeriod, products: readonly ProductProfit[]): string {
  return csvSections([
    {
      title: `Mais vendidos de ${periodText(period)}`,
      header: PRODUCT_HEADER,
      rows: productRows(products),
    },
  ]);
}

export function salesCsv(report: SalesPeriodReport): string {
  const row = (key: string, item: SalesPeriodReport['totals']): CsvCell[] => [
    key,
    { number: String(item.salesCount) },
    csvMoney(item.salesCents),
    csvMoney(item.refundsCents),
    csvMoney(item.revenueCents),
    csvMoney(item.costCents),
    csvMoney(item.profitCents),
    csvPercent(item.marginBps),
    csvMoney(item.feesCents),
    csvMoney(item.profitAfterFeesCents),
    item.averageTicketCents === null ? null : csvMoney(item.averageTicketCents),
  ];
  return csvSections([
    {
      title: `Vendas de ${periodText(report.period)}`,
      header: [
        report.grouping === 'day' ? 'Dia' : 'Mês',
        'Número de vendas',
        'Recebido (R$)',
        'Devolvido (R$)',
        'Vendas (R$)',
        'Custo (R$)',
        'Lucro (R$)',
        'Lucro (%)',
        'Taxas (R$)',
        'Lucro depois das taxas (R$)',
        'Média por venda (R$)',
      ],
      rows: [
        ...report.rows.map((item) => row(groupLabel(item.key), item)),
        row('Total', report.totals),
      ],
    },
  ]);
}

const MONTHS = [
  'jan',
  'fev',
  'mar',
  'abr',
  'mai',
  'jun',
  'jul',
  'ago',
  'set',
  'out',
  'nov',
  'dez',
] as const;

/** "2026-12-18" → "18/12/2026"; "2026-12" → "dez/2026". */
export function groupLabel(key: string): string {
  if (key.length === 10) return formatDate(key);
  return `${MONTHS[Number(key.slice(5, 7)) - 1] ?? key.slice(5, 7)}/${key.slice(0, 4)}`;
}

/** O estoque de agora, o que vence e o preço de cada produto, numa planilha só. */
export function stockCsv(
  stock: StockValueReport,
  expiry: ExpiryReport,
  margins: readonly MarginRow[],
): string {
  return csvSections([
    {
      // Sem a data, duas planilhas do estoque não diziam qual era a mais nova.
      title: `Valor do estoque em ${formatDate(storeDay(stock.at))}, às ${timeOf(stock.at)}`,
      header: ['Produto', 'Categoria', 'Fora de linha', 'Quantidade', 'Custo (R$)', 'Venda (R$)'],
      rows: [
        ...stock.products.map((row) => [
          row.name,
          categoryName(row.categoryName),
          row.active ? null : 'Sim',
          csvQuantity(row.qtyMilli),
          csvMoney(row.costCents),
          csvMoney(row.saleValueCents),
        ]),
        [
          'Total',
          null,
          null,
          csvQuantity(stock.products.reduce((sum, row) => sum + row.qtyMilli, 0)),
          csvMoney(stock.totals.costCents),
          csvMoney(stock.totals.saleValueCents),
        ],
      ],
    },
    {
      title: 'Por categoria',
      header: ['Categoria', 'Produtos', 'Custo (R$)', 'Venda (R$)'],
      rows: [
        ...stock.byCategory.map((row) => [
          categoryName(row.name),
          { number: String(row.productsCount) },
          csvMoney(row.costCents),
          csvMoney(row.saleValueCents),
        ]),
        [
          'Total',
          { number: String(stock.totals.productsCount) },
          csvMoney(stock.totals.costCents),
          csvMoney(stock.totals.saleValueCents),
        ],
      ],
    },
    {
      title: `Vencidos e os que vencem em até ${count(expiry.days, 'dia', 'dias')}`,
      header: ['Produto', 'Validade', 'Situação', 'Quantidade', 'Custo (R$)'],
      rows: expiry.lots.map((row) => [
        row.productName,
        csvDate(row.expiryDate),
        row.status === 'expired' ? 'Vencido' : 'Vencendo',
        csvQuantity(row.qtyMilli),
        csvMoney(row.costCents),
      ]),
    },
    {
      title: 'Preço e lucro de cada produto',
      header: ['Produto', 'Categoria', 'Preço (R$)', 'Custo (R$)', 'Lucro (%)', 'Observação'],
      rows: margins.map((row) => [
        row.name,
        categoryName(row.categoryName),
        csvMoney(row.priceCents),
        { number: formatUnitCostNumber(row.refCost).replace(/\./g, '') },
        // Sem custo não há lucro a dizer: 100% seria mentira.
        row.costMissing ? null : csvPercent(row.marginBps),
        row.costMissing ? 'Sem custo' : (row.marginBps ?? 0) < 0 ? 'Vende abaixo do custo' : null,
      ]),
    },
  ]);
}

export function closingsCsv(report: ClosingsReport): string {
  const money = (cents: number | null): CsvCell => (cents === null ? null : csvMoney(cents));
  return csvSections([
    {
      title: `Caixa de ${periodText(report.period)}`,
      header: [
        'Dia',
        'Situação',
        'Aberto por',
        'Fechado por',
        'Vendas',
        // Os nomes das outras planilhas; "Vendido" é o da tela, sem o devolvido.
        'Recebido (R$)',
        'Devolvido (R$)',
        'Vendido (R$)',
        'Retirado da gaveta (R$)',
        'Colocado na gaveta (R$)',
        'Devia ter na gaveta (R$)',
        'Contado na gaveta (R$)',
        'Diferença (R$)',
        'Pix no sistema (R$)',
        'Pix no banco (R$)',
        'Débito no sistema (R$)',
        'Débito na maquininha (R$)',
        'Crédito no sistema (R$)',
        'Crédito na maquininha (R$)',
      ],
      rows: report.rows.map((row) => [
        csvDate(row.businessDate),
        row.status === 'open' ? 'Aberto' : 'Fechado',
        row.openedBy,
        row.closedBy,
        { number: String(row.salesCount) },
        csvMoney(row.salesTotalCents),
        csvMoney(row.refundsTotalCents),
        csvMoney(row.salesTotalCents - row.refundsTotalCents),
        csvMoney(row.withdrawalsCents),
        csvMoney(row.suppliesCents),
        csvMoney(row.expectedCashCents),
        money(row.countedCashCents),
        money(row.differenceCents),
        csvMoney(row.methods.pix.systemCents),
        money(row.methods.pix.checkedCents),
        csvMoney(row.methods.debit.systemCents),
        money(row.methods.debit.checkedCents),
        csvMoney(row.methods.credit.systemCents),
        money(row.methods.credit.checkedCents),
      ]),
    },
  ]);
}
