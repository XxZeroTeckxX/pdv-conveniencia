import { describe, expect, it } from 'vitest';
import {
  averageTicket,
  csvMoney,
  csvPercent,
  csvQuantity,
  groupingFor,
  marginOf,
  periodDays,
  periodProblem,
  presetPeriod,
  profitTotals,
  reportFileName,
  splitByMethod,
  toCsv,
  wholePercent,
  type ProfitInput,
} from './reports.ts';

describe('período dos relatórios', () => {
  it('períodos prontos pela data do caixa; a semana começa na segunda', () => {
    // 20/12/2026 é domingo.
    expect(presetPeriod('today', '2026-12-20')).toEqual({ from: '2026-12-20', to: '2026-12-20' });
    expect(presetPeriod('yesterday', '2026-12-01')).toEqual({
      from: '2026-11-30',
      to: '2026-11-30',
    });
    expect(presetPeriod('week', '2026-12-20')).toEqual({ from: '2026-12-14', to: '2026-12-20' });
    expect(presetPeriod('week', '2026-12-14')).toEqual({ from: '2026-12-14', to: '2026-12-14' });
    expect(presetPeriod('month', '2026-12-20')).toEqual({ from: '2026-12-01', to: '2026-12-20' });
    expect(presetPeriod('last-month', '2027-01-05')).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(presetPeriod('last-month', '2028-03-10')).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(presetPeriod('year', '2026-12-20')).toEqual({ from: '2026-01-01', to: '2026-12-20' });
  });

  it('confere o período e escolhe por dia ou por mês', () => {
    expect(periodProblem({ from: '2026-12-01', to: '2026-12-20' })).toBeNull();
    expect(periodProblem({ from: '2026-02-30', to: '2026-12-20' })).toBe(
      'Informe as datas do período (dd/mm/aaaa).',
    );
    expect(periodProblem({ from: '2026-12-21', to: '2026-12-20' })).toBe(
      'A data inicial passa da final.',
    );
    expect(periodProblem({ from: '2020-01-01', to: '2026-12-20' })).toBe(
      'O período passa de 5 anos.',
    );
    expect(periodDays({ from: '2026-12-01', to: '2026-12-01' })).toBe(1);
    expect(periodDays({ from: '2026-01-01', to: '2026-12-31' })).toBe(365);
    expect(groupingFor({ from: '2026-11-01', to: '2027-01-01' })).toBe('day');
    expect(groupingFor({ from: '2026-11-01', to: '2027-01-02' })).toBe('month');
  });
});

describe('contas do lucro', () => {
  const base: ProfitInput = {
    grossCents: 10_000,
    discountCents: 300,
    refundsCents: 700,
    salesCostCents: 6000,
    returnedCostCents: 400,
    returnLossCents: 150,
    feesCents: 120,
    adjustmentLossCents: 250,
    gainsCents: 80,
    settlementCents: -60,
    salesCount: 4,
    cancelledCents: 0,
  };

  it('receita, lucro bruto, depois das taxas e o resultado com as perdas', () => {
    expect(profitTotals(base)).toMatchObject({
      salesCents: 9700,
      revenueCents: 9000,
      costCents: 5600,
      grossProfitCents: 3400,
      grossMarginBps: 3778,
      profitAfterFeesCents: 3280,
      lossesCents: 400,
      // 3280 − 400 + 80 − 60
      resultCents: 2900,
      averageTicketCents: 2425,
    });
  });

  it('venda cancelada no mesmo dia fica fora da média', () => {
    // R$ 97,00 em 4 vendas; uma quinta, de R$ 90,00, foi cancelada no mesmo dia.
    const withCancelled = { ...base, grossCents: base.grossCents + 9000, cancelledCents: 9000 };
    expect(profitTotals(withCancelled).averageTicketCents).toBe(2425);
    expect(averageTicket(9000, 9000, 0)).toBeNull();
  });

  it('sem venda: sem margem nem ticket médio', () => {
    const empty = profitTotals({
      ...base,
      grossCents: 0,
      discountCents: 0,
      salesCostCents: 0,
      feesCents: 0,
      salesCount: 0,
    });
    expect(empty.grossMarginBps).toBeNull();
    expect(empty.averageTicketCents).toBeNull();
    expect(empty.revenueCents).toBe(-700);
    expect(marginOf(-100, 1000)).toBe(-1000);
  });

  it('percentual inteiro arredondado uma vez só', () => {
    // R$ 33,86 de R$ 90,30 são 37,497%: passando antes por 37,50%, a tela mostrava 38%.
    expect(marginOf(3386, 9030)).toBe(3750);
    expect(wholePercent(3386, 9030)).toBe(37);
    expect(wholePercent(1, 2)).toBe(50);
    expect(wholePercent(-1, 3)).toBe(-33);
    expect(wholePercent(100, 0)).toBeNull();
    expect(wholePercent(-100, -50)).toBeNull();
  });

  it('custo dividido entre as formas pelo valor pago, sem centavo perdido', () => {
    expect(
      splitByMethod(1001, { cash: 2000, pix: 1000 }, ['cash', 'pix', 'debit', 'credit']),
    ).toEqual({ cash: 667, pix: 334, debit: 0, credit: 0 });
    // Pesos com casas decimais (vêm do SQL) e valores de anos inteiros.
    expect(
      splitByMethod(250_000_000, { cash: 1250.4, pix: 749.6 }, ['cash', 'pix', 'debit', 'credit']),
    ).toEqual({ cash: 156_300_000, pix: 93_700_000, debit: 0, credit: 0 });
    expect(splitByMethod(500, {}, ['cash', 'pix', 'debit', 'credit'])).toEqual({
      cash: 0,
      pix: 0,
      debit: 0,
      credit: 0,
    });
  });
});

describe('planilha CSV', () => {
  it('números com vírgula, sem milhar; percentual e quantidade', () => {
    expect(csvMoney(123_456)).toEqual({ number: '1234,56' });
    expect(csvMoney(-1290)).toEqual({ number: '-12,90' });
    expect(csvMoney(5)).toEqual({ number: '0,05' });
    expect(csvQuantity(12_000)).toEqual({ number: '12' });
    expect(csvQuantity(1500)).toEqual({ number: '1,5' });
    expect(csvQuantity(-3000)).toEqual({ number: '-3' });
    expect(csvPercent(2550)).toEqual({ number: '25,5' });
    expect(csvPercent(null)).toBeNull();
  });

  it('separador ponto e vírgula, aspas quando precisa e proteção contra fórmula', () => {
    const csv = toCsv(
      ['Produto', 'Receita'],
      [
        ['Água; com gás', csvMoney(350)],
        ['Bala "de teste"', csvMoney(-60)],
        ['=HYPERLINK("x")', null],
      ],
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv.slice(1).split('\r\n')).toEqual([
      'Produto;Receita',
      '"Água; com gás";3,50',
      '"Bala ""de teste""";-0,60',
      `"'=HYPERLINK(""x"")";`,
      '',
    ]);
  });

  it('nome do arquivo sem acento, com o período', () => {
    expect(reportFileName('Mais vendidos', { from: '2026-12-01', to: '2026-12-20' })).toBe(
      'mais-vendidos_2026-12-01_a_2026-12-20.csv',
    );
    // A do estoque não dizia de que dia era.
    expect(reportFileName('Estoque', { from: '2026-12-20', to: '2026-12-20' })).toBe(
      'estoque_2026-12-20.csv',
    );
  });
});
