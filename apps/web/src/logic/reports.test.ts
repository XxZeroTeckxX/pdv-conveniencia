// Tela Relatórios: período no endereço, de/até digitado, demonstrativo do
// lucro e planilhas.
import { describe, expect, it } from 'vitest';
import { presetPeriod, profitTotals, REPORT_PRESETS, type ReportPreset } from '@pdv/domain';
import type { ClosingsReport, ProfitReport, SalesPeriodReport } from '../api/types.ts';
import {
  averageText,
  closingsCsv,
  customPeriod,
  groupLabel,
  periodText,
  profitBars,
  profitCsv,
  profitLines,
  profitNotes,
  profitShare,
  profitTitle,
  readReportState,
  reportSearch,
  salesCsv,
  soldProfitText,
  stockCsv,
  stockSaleText,
  topProductsCsv,
} from './reports.ts';

const TODAY = '2026-12-20';
const periodOf = (preset: ReportPreset) => ({ preset, period: presetPeriod(preset, TODAY) });

describe('aba e período no endereço', () => {
  const read = (search: string, today = TODAY) =>
    readReportState(new URLSearchParams(search), today);

  it('sem nada, ou com um endereço que não vale: lucro deste mês', () => {
    const month = {
      tab: 'lucro',
      sort: 'unidades',
      period: { from: '2026-12-01', to: TODAY },
      preset: 'month',
    };
    expect(read('')).toEqual(month);
    expect(read('aba=xyz&de=2026-12-20&ate=2026-12-01&periodo=nunca&ordem=x')).toEqual(month);
    expect(read('aba=estoque&de=2026-12-02&ate=2026-12-05')).toMatchObject({
      tab: 'estoque',
      preset: null,
      period: { from: '2026-12-02', to: '2026-12-05' },
    });
  });

  it('o período aceso é o que a pessoa clicou, mesmo igual a outro', () => {
    // 14/12/2026 é segunda: "Esta semana" tem as mesmas datas de "Hoje".
    const monday = '2026-12-14';
    expect(read('periodo=semana', monday)).toMatchObject({
      preset: 'week',
      period: { from: monday, to: monday },
    });
    expect(read('periodo=hoje', monday).preset).toBe('today');
    expect(read('periodo=ano', '2026-01-15').preset).toBe('year');
    // As datas digitadas também: iguais às de "Hoje", continuam sendo as digitadas.
    expect(read(`de=${monday}&ate=${monday}`, monday).preset).toBeNull();
    // Cada período pronto volta do endereço como foi.
    for (const preset of REPORT_PRESETS) {
      const state = { tab: 'vendas', sort: 'lucro', ...periodOf(preset) } as const;
      expect(readReportState(new URLSearchParams(reportSearch(state)), TODAY)).toEqual(state);
    }
    expect(reportSearch({ ...read(''), tab: 'mais-vendidos' })).toBe(
      '?aba=mais-vendidos&periodo=mes',
    );
  });

  it('"hoje" no endereço segue o dia que virou com a tela aberta', () => {
    expect(read('periodo=hoje', '2026-12-20').period.to).toBe('2026-12-20');
    expect(read('periodo=hoje', '2026-12-21').period.to).toBe('2026-12-21');
  });

  it('de/até digitado em dd/mm/aaaa', () => {
    const typed = (from: string, to: string) => customPeriod(from, to, TODAY);
    expect(typed('01/11/2026', '30/11/2026')).toEqual({
      ok: true,
      period: { from: '2026-11-01', to: '2026-11-30' },
    });
    // Ano curto, como a entrada de mercadoria já aceitava.
    expect(typed('01/12/26', '21/12/26')).toEqual({
      ok: true,
      period: { from: '2026-12-01', to: '2026-12-21' },
    });
    expect(typed('30/11/2026', '01/11/2026')).toEqual({
      ok: false,
      error: 'A data inicial passa da final.',
    });
    // Sem o ano, como a lista mostra o dia; o fim vem depois do começo.
    expect(typed('28/11', '05/12')).toEqual({
      ok: true,
      period: { from: '2026-11-28', to: '2026-12-05' },
    });
  });

  it('a mensagem diz o que há de errado com a data digitada', () => {
    const error = (from: string, to: string) => {
      const result = customPeriod(from, to, TODAY);
      return result.ok ? null : result.error;
    };
    expect(error('31/11/2026', '30/11/2026')).toBe(
      'A data "31/11/2026" não existe. Use dd/mm/aaaa.',
    );
    expect(error('01/12/2026', '31/02/2026')).toBe(
      'A data "31/02/2026" não existe. Use dd/mm/aaaa.',
    );
    expect(error('', '01/12/2026')).toBe('Digite a primeira data (dd/mm/aaaa).');
    expect(error('01/12/2026', ' ')).toBe('Digite a segunda data (dd/mm/aaaa).');
  });

  it('datas e meses como se escreve', () => {
    expect(periodText({ from: '2026-12-01', to: '2026-12-20' })).toBe('01/12/2026 a 20/12/2026');
    expect(periodText({ from: TODAY, to: TODAY })).toBe('20/12/2026');
    expect([groupLabel('2026-12-18'), groupLabel('2026-02')]).toEqual(['18/12/2026', 'fev/2026']);
  });
});

const TOTALS = profitTotals({
  grossCents: 6300,
  discountCents: 300,
  refundsCents: 2571,
  salesCostCents: 3000,
  returnedCostCents: 1300,
  returnLossCents: 400,
  feesCents: 36,
  adjustmentLossCents: 700,
  gainsCents: 300,
  settlementCents: -100,
  salesCount: 4,
  cancelledCents: 0,
});

describe('a conta do lucro', () => {
  it('as linhas fecham a conta até o resultado', () => {
    const lines = profitLines(TOTALS, { returnsCount: 2, cancellationsCount: 1 });
    expect(lines.map((line) => [line.label, line.cents, line.kind])).toEqual([
      ['Vendas pelo preço cheio', 6300, 'item'],
      ['Desconto dos combos', -300, 'item'],
      ['Devoluções e cancelamentos', -2571, 'item'],
      ['Vendas', 3429, 'subtotal'],
      ['Custo dos produtos', -1700, 'item'],
      ['Lucro antes das taxas', 1729, 'subtotal'],
      ['Taxas do cartão', -36, 'item'],
      ['Lucro depois das taxas', 1693, 'subtotal'],
      ['Perdas', -1100, 'item'],
      ['Sobras na contagem do estoque', 300, 'item'],
      ['Acerto de vendas sem estoque', -100, 'item'],
      ['Lucro', 793, 'result'],
    ]);
    expect(lines[2]?.hint).toBe('2 devoluções e 1 cancelamento');
    // Cada subtotal é a soma das linhas desde o anterior.
    let running = 0;
    for (const line of lines) {
      if (line.kind === 'item') running += line.cents;
      else expect(line.cents, line.label).toBe(running);
    }
  });

  it('as barras fecham a mesma conta, só com as parcelas que existem', () => {
    const bars = profitBars(TOTALS);
    expect(bars.map((bar) => [bar.label, bar.cents, bar.kind])).toEqual([
      ['Vendas', 3429, 'total'],
      ['Custo dos produtos', -1700, 'minus'],
      ['Taxas do cartão', -36, 'minus'],
      ['Perdas', -1100, 'minus'],
      ['Sobras na contagem do estoque', 300, 'plus'],
      ['Acerto de vendas sem estoque', -100, 'minus'],
      ['Lucro', 793, 'result'],
    ]);
    const parts = bars.slice(0, -1).reduce((sum, bar) => sum + bar.cents, 0);
    expect(parts).toBe(TOTALS.resultCents);
    expect(bars[0]?.width).toBe(100);

    const simple = profitTotals({
      grossCents: 1000,
      discountCents: 0,
      refundsCents: 0,
      salesCostCents: 600,
      returnedCostCents: 0,
      returnLossCents: 0,
      feesCents: 0,
      adjustmentLossCents: 0,
      gainsCents: 0,
      settlementCents: 0,
      salesCount: 1,
      cancelledCents: 0,
    });
    expect(profitBars(simple).map((bar) => [bar.label, bar.cents])).toEqual([
      ['Vendas', 1000],
      ['Custo dos produtos', -600],
      ['Taxas do cartão', 0],
      ['Perdas', 0],
      ['Lucro', 400],
    ]);
  });

  it('título e frase do lucro', () => {
    expect(profitTitle(100, periodOf('month'))).toBe('Lucro deste mês');
    expect(profitTitle(-100, periodOf('yesterday'))).toBe('Prejuízo de ontem');
    // "Lucro do período" não dizia de qual, com outras datas digitadas acima.
    const typed = { period: { from: '2026-12-01', to: '2026-12-05' }, preset: null };
    expect(profitTitle(0, typed)).toBe('Lucro de 01/12/2026 a 05/12/2026');
    expect(profitTitle(-1, { ...typed, period: { from: TODAY, to: TODAY } })).toBe(
      'Prejuízo de 20/12/2026',
    );
    const totals = (revenueCents: number, resultCents: number) => ({
      ...TOTALS,
      revenueCents,
      resultCents,
    });
    expect(profitShare(totals(10_000, 3536))).toBe(
      'De cada R$\u00a0100 vendidos, sobraram R$\u00a035.',
    );
    expect(profitShare(totals(10_000, 100))).toBe(
      'De cada R$\u00a0100 vendidos, sobrou R$\u00a01.',
    );
    expect(profitShare(totals(10_000, -1200))).toBe(
      'De cada R$\u00a0100 vendidos, faltaram R$\u00a012.',
    );
    expect(profitShare(totals(10_000, 0))).toBe('De cada R$\u00a0100 vendidos, não sobrou nada.');
    expect(profitShare(totals(0, -500))).toBeNull();
    // A contagem achou mais do que se vendeu: "sobraram R$ 223 de cada R$ 100" não faz sentido.
    expect(profitShare(totals(2600, 5790))).toBeNull();
  });

  it('a média diz que é antes das devoluções, quando houve', () => {
    const totals = (salesCount: number, refundsCents: number, cancelledCents: number) => ({
      ...TOTALS,
      salesCount,
      refundsCents,
      cancelledCents,
      averageTicketCents: salesCount === 0 ? null : 1622,
    });
    expect(averageText(totals(31, 0, 0))).toBe('31 vendas, em média R$\u00a016,22 cada.');
    expect(averageText(totals(1, 500, 0))).toBe(
      '1 venda, em média R$\u00a016,22 cada (antes das devoluções).',
    );
    // Cancelada no mesmo dia já não conta na média.
    expect(averageText(totals(31, 500, 500))).toBe('31 vendas, em média R$\u00a016,22 cada.');
    expect(averageText(totals(0, 500, 0))).toBeNull();
  });

  it('vendido sem custo e acerto: a conta diz o que são', () => {
    const notes = (revenueCents: number, stillMissing: boolean, settlementCents: number) =>
      profitNotes({
        withoutCost: { revenueCents, stillMissing },
        totals: { ...TOTALS, settlementCents },
      }).map(({ text, warning }) => [text.replaceAll('\u00a0', ' '), warning]);
    expect(notes(0, false, 0)).toEqual([]);
    expect(notes(0, false, 300)).toEqual([]);
    expect(notes(4800, true, 0)).toEqual([
      [
        'R$ 48,00 são de produtos vendidos sem custo: contam inteiros como lucro. Lance a ' +
          'mercadoria em Entrada, ou ponha o custo na página do produto.',
        true,
      ],
    ]);
    // O custo já chegou, em outro dia: nada a fazer.
    expect(notes(4800, false, 0)).toEqual([
      [
        'R$ 48,00 são de produtos vendidos sem custo: contam inteiros como lucro. O custo só ' +
          'entrou no sistema depois.',
        false,
      ],
    ]);
    expect(notes(0, false, -4320)).toEqual([
      [
        'Os R$ 43,20 do acerto não são dinheiro perdido: são custo de mercadoria vendida antes ' +
          'de ser lançada em Entrada. O dinheiro dessas vendas está no dia em que elas foram feitas.',
        false,
      ],
    ]);
    const share = (revenueCents: number, costCents: number) =>
      soldProfitText({ revenueCents, costCents, profitCents: revenueCents - costCents });
    expect([share(800, 200), share(800, 0), share(0, 0), share(-800, 0)]).toEqual([
      '75%',
      'Sem custo',
      '',
      '',
    ]);
  });

  it('estoque que custou mais do que vale: prejuízo, e não "lucro de -R$"', () => {
    const text = (costCents: number, saleValueCents: number): string =>
      stockSaleText({ productsCount: 1, costCents, saleValueCents });
    expect(text(90_000, 150_000)).toBe(
      'Vendendo tudo, entram R$\u00a01.500,00: lucro de R$\u00a0600,00.',
    );
    expect(text(30_000, 17_500)).toBe(
      'Vendendo tudo, entram R$\u00a0175,00: prejuízo de R$\u00a0125,00.',
    );
    expect(text(0, 0)).toBe('Vendendo tudo, entram R$\u00a00,00: nem lucro nem prejuízo.');
  });
});

describe('planilhas', () => {
  it('mais vendidos com a linha do total', () => {
    const row = {
      productId: 1,
      name: 'Bala',
      categoryId: null,
      categoryName: null,
      soldQtyMilli: 5000,
      returnedQtyMilli: 1000,
      salesCents: 1500,
      refundsCents: 300,
      revenueCents: 1200,
      costCents: 400,
      profitCents: 800,
      marginBps: 6667,
      lossCents: 0,
    };
    const other = { ...row, productId: 2, name: 'Gelo', revenueCents: 1800, profitCents: 1400 };
    // Sem custo, a porcentagem fica em branco.
    const free = { ...row, costCents: 0, profitCents: 1200, marginBps: 10_000 };
    expect(topProductsCsv({ from: TODAY, to: TODAY }, [free])).toContain('12,00;0,00;12,00;;0,00');
    const lines = topProductsCsv({ from: TODAY, to: TODAY }, [row, other]).slice(1).split('\r\n');
    expect(lines[0]).toBe('Mais vendidos de 20/12/2026');
    expect(lines.slice(2, 5)).toEqual([
      'Bala;Sem categoria;5;1;12,00;4,00;8,00;66,67;0,00',
      'Gelo;Sem categoria;5;1;18,00;4,00;14,00;77,78;0,00',
      'Total;;10;2;30,00;8,00;22,00;73,33;0,00',
    ]);
  });

  it('lucro: resumo e as tabelas, cada uma com título', () => {
    const report: ProfitReport = {
      period: { from: '2026-12-18', to: '2026-12-19' },
      totals: TOTALS,
      withoutCost: { revenueCents: 1800, stillMissing: true },
      cancellationsCount: 1,
      returnsCount: 2,
      byProduct: [
        {
          productId: 1,
          name: 'Coca-Cola Lata 350ml',
          categoryId: 3,
          categoryName: 'Refrigerantes e sucos',
          soldQtyMilli: 7000,
          returnedQtyMilli: 3000,
          salesCents: 4029,
          refundsCents: 1800,
          revenueCents: 2229,
          costCents: 1200,
          profitCents: 1029,
          marginBps: 4616,
          lossCents: 300,
        },
      ],
      byCategory: [],
      byMethod: [
        {
          method: 'debit',
          salesCents: 1800,
          refundsCents: 771,
          revenueCents: 1029,
          costCents: 600,
          feesCents: 36,
          profitCents: 393,
        },
      ],
      byPromotion: [{ promotionId: 1, name: 'Coca + salgadinho', times: 1, discountCents: 300 }],
    };
    const lines = profitCsv(report).slice(1).split('\r\n');
    expect(lines.slice(0, 3)).toEqual([
      'Lucro de 18/12/2026 a 19/12/2026',
      'Conta;Valor (R$)',
      'Vendas pelo preço cheio;63,00',
    ]);
    expect(lines).toContain('Lucro;7,93');
    expect(lines).toContain('Lucro antes das taxas (%);50,42');
    expect(lines).toContain('Vendido sem custo (R$);18,00');
    expect(lines).toContain('Débito;18,00;7,71;10,29;6,00;0,36;3,93');
    expect(lines).toContain('Coca + salgadinho;1;3,00');
    expect(lines).toContain(
      'Coca-Cola Lata 350ml;Refrigerantes e sucos;7;3;22,29;12,00;10,29;46,16;3,00',
    );
    expect(lines.filter((line) => line === '')).toHaveLength(5);
  });

  it('vendas por mês com a linha do total', () => {
    const row = {
      salesCount: 2,
      grossCents: 1000,
      discountCents: 0,
      salesCents: 1000,
      refundsCents: 0,
      revenueCents: 1000,
      costCents: 600,
      profitCents: 400,
      marginBps: 4000,
      feesCents: 0,
      profitAfterFeesCents: 400,
      averageTicketCents: 500,
    };
    const report: SalesPeriodReport = {
      period: { from: '2026-10-01', to: '2026-12-31' },
      grouping: 'month',
      rows: [{ key: '2026-12', ...row }],
      totals: { key: 'total', ...row },
    };
    expect(salesCsv(report).slice(1).split('\r\n').slice(1, 4)).toEqual([
      'Mês;Número de vendas;Recebido (R$);Devolvido (R$);Vendas (R$);Custo (R$);Lucro (R$);Lucro (%);Taxas (R$);Lucro depois das taxas (R$);Média por venda (R$)',
      'dez/2026;2;10,00;0,00;10,00;6,00;4,00;40;0,00;4,00;5,00',
      'Total;2;10,00;0,00;10,00;6,00;4,00;40;0,00;4,00;5,00',
    ]);
  });

  it('estoque: o valor, o que vence e o preço de cada produto, com a observação', () => {
    const margin = { categoryName: null, priceCents: 500, refCost: 0, costMissing: false };
    const lines = stockCsv(
      {
        at: '2026-12-21T00:30:00.000Z',
        totals: { productsCount: 1, costCents: 900, saleValueCents: 1500 },
        byCategory: [
          { categoryId: null, name: null, productsCount: 1, costCents: 900, saleValueCents: 1500 },
        ],
        products: [
          {
            productId: 1,
            name: 'Bala',
            categoryId: null,
            categoryName: null,
            active: false,
            qtyMilli: 5000,
            costCents: 900,
            saleValueCents: 1500,
          },
        ],
      },
      {
        today: TODAY,
        days: 7,
        totals: { lots: 1, expiredCostCents: 300, expiringCostCents: 0 },
        lots: [
          {
            lotId: 1,
            productId: 1,
            productName: 'Bala',
            expiryDate: '2026-12-19',
            status: 'expired',
            qtyMilli: 2000,
            costCents: 300,
          },
        ],
      },
      [
        {
          ...margin,
          productId: 1,
          name: 'Bala',
          priceCents: 300,
          refCost: 40_000,
          marginBps: -3333,
        },
        { ...margin, productId: 2, name: 'Novo', marginBps: 10_000, costMissing: true },
      ],
    )
      .slice(1)
      .split('\r\n');
    expect(lines).toContain('Bala;Sem categoria;Sim;5;9,00;15,00');
    // De quando é, o total e as categorias, que só a tela mostrava.
    expect(lines[0]).toBe('Valor do estoque em 20/12/2026, às 21:30');
    expect(lines).toContain('Total;;;5;9,00;15,00');
    expect(lines).toContain('Categoria;Produtos;Custo (R$);Venda (R$)');
    expect(lines).toContain('Sem categoria;1;9,00;15,00');
    expect(lines).toContain('Total;1;9,00;15,00');
    expect(lines).toContain('Vencidos e os que vencem em até 7 dias');
    expect(lines).toContain('Bala;19/12/2026;Vencido;2;3,00');
    expect(lines).toContain('Bala;Sem categoria;3,00;4,00;-33,33;Vende abaixo do custo');
    // Sem custo não é lucro de 100%.
    expect(lines).toContain('Novo;Sem categoria;5,00;0,00;;Sem custo');
  });
});

describe('planilha dos caixas', () => {
  it('"Vendido" é o da tela: o recebido menos o devolvido', () => {
    const checked = { systemCents: 0, checkedCents: null };
    const report: ClosingsReport = {
      period: { from: '2026-12-21', to: '2026-12-21' },
      rows: [
        {
          sessionId: 7,
          businessDate: '2026-12-21',
          status: 'closed',
          openedBy: 'Loja',
          closedBy: 'Loja',
          salesCount: 12,
          salesTotalCents: 155_875,
          refundsTotalCents: 14_460,
          withdrawalsCents: 0,
          suppliesCents: 0,
          expectedCashCents: 10_000,
          countedCashCents: 10_000,
          differenceCents: 0,
          methods: { pix: checked, debit: checked, credit: checked },
        },
      ],
      totals: {
        sessions: 1,
        salesTotalCents: 155_875,
        refundsTotalCents: 14_460,
        withdrawalsCents: 0,
        suppliesCents: 0,
        overCents: 0,
        shortCents: 0,
        differenceCents: 0,
      },
    };
    const [, header = '', row = ''] = closingsCsv(report).split('\r\n');
    const cells = (line: string): string[] => line.split(';');
    const value = (name: string): string | undefined => cells(row)[cells(header).indexOf(name)];
    expect(value('Recebido (R$)')).toBe('1558,75');
    expect(value('Devolvido (R$)')).toBe('144,60');
    expect(value('Vendido (R$)')).toBe('1414,15');
  });
});
