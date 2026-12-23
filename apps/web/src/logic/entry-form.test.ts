import { describe, expect, it } from 'vitest';
import {
  addScanned,
  buildEntry,
  costWarning,
  entryTotal,
  extraLine,
  lineQtyMilli,
  lineTotalCents,
  lineUnitCost,
  newEntryLine,
  packLabel,
  refreshLine,
  setPackCost,
  setPacks,
  setTotal,
  splitLine,
  type EntryLineForm,
} from './entry-form.ts';

const COCA = { id: 1, name: 'Coca-Cola Lata', tracksExpiry: true, priceCents: 450 };
const GELO = { id: 2, name: 'Gelo', tracksExpiry: false, priceCents: 1500 };
const FARDO = { code: '17894900011514', factorMilli: 12_000, label: 'Fardo 12' };
const UNIDADE = { code: '7894900011517', factorMilli: 1000, label: null };
const TODAY = '2026-12-20';

describe('entrada de mercadoria: linhas', () => {
  it('o nome da embalagem vem do código', () => {
    expect(packLabel(FARDO)).toBe('Fardo 12');
    expect(packLabel(UNIDADE)).toBe('Unidade');
    expect(packLabel(null)).toBe('Unidade');
    expect(packLabel({ code: 'X', factorMilli: 6000, label: null })).toBe('Fardo com 6');
  });

  it('ler o mesmo código de novo soma uma embalagem; outro código é outra linha', () => {
    let lines = addScanned([], COCA, FARDO);
    lines = addScanned(lines, COCA, FARDO);
    lines = addScanned(lines, COCA, FARDO);
    expect(lines.map((line) => [line.packCode, line.packs])).toEqual([[FARDO.code, '3']]);
    lines = addScanned(lines, COCA, UNIDADE);
    lines = addScanned(lines, GELO, null);
    expect(lines.map((line) => [line.productName, line.packLabel, line.packs])).toEqual([
      ['Coca-Cola Lata', 'Fardo 12', '3'],
      ['Coca-Cola Lata', 'Unidade', '1'],
      ['Gelo', 'Unidade', '1'],
    ]);
    expect(lineQtyMilli(lines[0] ?? newEntryLine(COCA, null))).toBe(36_000);
  });

  it('"3*" e o leitor somam três', () => {
    const lines = addScanned(addScanned([], COCA, FARDO, 3), COCA, FARDO, 2);
    expect(lines.map((line) => line.packs)).toEqual(['5']);
  });

  it('desconfia do custo do fardo na lata, e do da lata no fardo', () => {
    const warning = (code: typeof FARDO | typeof UNIDADE | null, cost: string, packs = '6') =>
      costWarning(setPackCost(setPacks(newEntryLine(COCA, code), packs), cost));
    expect(warning(UNIDADE, '38,40')).toBe(
      'Cada unidade custa R$ 38,40, mais que o preço de venda (R$\u00a04,50). ' +
        'É o custo do fardo?',
    );
    expect(warning(FARDO, '60')).toBe(
      'Cada unidade custa R$ 5,00, mais que o preço de venda (R$\u00a04,50).',
    );
    expect(warning(FARDO, '3,20')).toBe(
      'Fardo 12 custa menos que uma unidade vendida (R$\u00a04,50). É o custo de uma só?',
    );
    // O certo, o que ainda falta digitar e o brinde não incomodam.
    for (const [code, cost, packs] of [
      [UNIDADE, '3,20'],
      [UNIDADE, '4,50'],
      [FARDO, '38,40'],
      [FARDO, '0'],
      [null, ''],
      [UNIDADE, '38,40', ''],
      [UNIDADE, 'abc'],
    ] as const) {
      expect(warning(code, cost, packs), cost).toBeNull();
    }
    // Pelo total da nota também; guardada por uma versão anterior, sem o preço, não diz nada.
    const line = setTotal(setPacks(newEntryLine(COCA, UNIDADE), '24'), '921,60');
    expect(costWarning(line)).toContain('R$ 38,40');
    expect(costWarning({ ...line, priceCents: undefined })).toBeNull();
  });

  it('outra validade: separa parte da linha sem mudar o total da nota', () => {
    let line = setPackCost(setPacks(newEntryLine(COCA, UNIDADE), '24'), '2,50');
    line = { ...line, expiry: '31/01/2027' };
    const [rest, other] = splitLine(line, 10, '15/02/2027');
    expect(rest).toMatchObject({ key: line.key, packs: '14', total: '35,00', packCost: '2,50' });
    expect(rest.expiry).toBe('31/01/2027');
    expect(other).toMatchObject({ packs: '10', total: '25,00', packCost: '2,50' });
    expect(other.expiry).toBe('15/02/2027');
    expect(other.key).not.toBe(line.key);
    expect(entryTotal([rest, other])).toBe(entryTotal([line]));
  });

  it('outra validade: o total que não divide se reparte ao centavo', () => {
    for (const [packs, total] of [
      [3, '10,00'],
      [7, '0,05'],
      [24, '59,99'],
      [100, '1.234,57'],
    ] as const) {
      const line = setTotal(setPacks(newEntryLine(COCA, UNIDADE), String(packs)), total);
      for (let taken = 1; taken < packs; taken += 1) {
        const parts = splitLine(line, taken, '15/02/2027');
        expect(entryTotal([...parts])).toBe(lineTotalCents(line));
        expect(Number(parts[0].packs) + Number(parts[1].packs)).toBe(packs);
      }
    }
    // Custo de cada com 4 casas: as duas metades arredondadas não podem passar do total.
    const line = setPackCost(setPacks(newEntryLine(COCA, UNIDADE), '5'), '0,3335');
    expect(lineTotalCents(line)).toBe(167);
    expect(entryTotal([...splitLine(line, 2, '')])).toBe(167);
    // Sem custo digitado, só a quantidade se reparte.
    const free = splitLine(setPacks(newEntryLine(COCA, UNIDADE), '5'), 2, '');
    expect(free.map((part) => [part.packs, part.total])).toEqual([
      ['3', ''],
      ['2', ''],
    ]);
  });

  it('uma linha com 1 só: a outra validade é mais uma, com o mesmo custo', () => {
    const line = { ...setPackCost(newEntryLine(COCA, FARDO), '25'), expiry: '31/01/2027' };
    const extra = extraLine(line);
    expect(extra).toMatchObject({ packs: '1', packCost: '25', total: '25,00', expiry: '' });
    expect(extra.key).not.toBe(line.key);
  });

  it('embalagem e validade que mudaram no cadastro passam para a linha', () => {
    const line = setPacks(newEntryLine(COCA, FARDO), '2');
    const fresh = refreshLine(line, { packFactorMilli: 6000, tracksExpiry: false });
    expect(fresh).toMatchObject({ packLabel: 'Fardo com 6', tracksExpiry: false, packs: '2' });
    expect(lineQtyMilli(fresh)).toBe(12_000);
    expect(refreshLine(line, {})).toEqual(line);
  });
});

describe('entrada de mercadoria: custo', () => {
  it('custo da embalagem calcula o total, e o total calcula a embalagem', () => {
    let line = setPacks(newEntryLine(COCA, FARDO), '3');
    line = setPackCost(line, '25');
    expect(line).toMatchObject({ total: '75,00', costBasis: 'pack' });
    expect(lineTotalCents(line)).toBe(7500);
    line = setTotal(line, '80,00');
    expect(line).toMatchObject({ packCost: '26,67', costBasis: 'total' });
    // Vale o total digitado, não 3 × 26,67.
    expect(lineTotalCents(line)).toBe(8000);
    line = setPacks(line, '4');
    expect(line).toMatchObject({ packCost: '20,00', total: '80,00' });
  });

  it('o texto que volta a ser o que era não troca o custo que vale', () => {
    /** O leitor escreve o código no campo, e a tela devolve o que havia. */
    const scanOver = (
      set: (line: EntryLineForm, text: string) => EntryLineForm,
      line: EntryLineForm,
      text: string,
    ): EntryLineForm => ['7', '78', '7894900011517', text].reduce(set, line);
    // Custo de cada digitado, cursor no Total calculado: a leitura seguinte soma um fardo.
    const each = setPackCost(newEntryLine(COCA, FARDO), '30,00');
    const [twice] = addScanned([scanOver(setTotal, each, '30,00')], COCA, FARDO);
    expect(twice).toMatchObject({ packs: '2', packCost: '30,00', total: '60,00' });
    // Total digitado, cursor no custo calculado (10,00 ÷ 3 = 3,33).
    const whole = setTotal(setPacks(newEntryLine(GELO, UNIDADE), '3'), '10,00');
    const back = scanOver(setPackCost, whole, '3,33');
    expect(back).toMatchObject({ packCost: '3,33', total: '10,00', costBasis: 'total' });
    // O que a pessoa digitou de verdade continua valendo depois de uma leitura por cima.
    const typed = scanOver(setTotal, setTotal(each, '45'), '45');
    expect(typed).toMatchObject({ packCost: '45,00', total: '45', costBasis: 'total' });
    // Com a quantidade mudada no meio, vale o que está na linha agora.
    const more = scanOver(setTotal, setPacks(setTotal(each, '7'), '2'), '7');
    expect(more).toMatchObject({ packCost: '3,50', total: '7', costBasis: 'total' });
    const [rest] = splitLine(setPacks(each, '3'), 1, '30/06/2027');
    expect(scanOver(setTotal, rest, '60,00')).toMatchObject({ packCost: '30,00', total: '60,00' });
  });

  it('custo de cada com 3 ou 4 casas, como vem na nota', () => {
    const line = setPackCost(setPacks(newEntryLine(COCA, UNIDADE), '100'), '3,2417');
    expect(line.total).toBe('324,17');
    expect(lineTotalCents(line)).toBe(32_417);
    expect(lineUnitCost(line)).toBe(32_417);
    expect(setPackCost(setPacks(newEntryLine(COCA, UNIDADE), '3'), '1.234,56').total).toBe(
      '3.703,68',
    );
  });

  it('sem quantidade, o custo calculado fica em branco, igual ao rodapé', () => {
    const typedEach = setPackCost(newEntryLine(COCA, FARDO), '25');
    expect(setPacks(typedEach, '')).toMatchObject({ packCost: '25', total: '' });
    expect(entryTotal([setPacks(typedEach, '')])).toBe(0);
    const typedTotal = setTotal(newEntryLine(COCA, FARDO), '80');
    expect(setPacks(typedTotal, '1,5')).toMatchObject({ packCost: '', total: '80' });
    expect(entryTotal([setPacks(typedTotal, '1,5')])).toBe(8000);
    expect(setPacks(setPacks(typedTotal, ''), '2')).toMatchObject({ packCost: '40,00' });
  });

  it('custo por unidade da linha (o novo custo de referência)', () => {
    const line = setPackCost(setPacks(newEntryLine(COCA, FARDO), '2'), '25,00');
    expect(lineUnitCost(line)).toBe(20_833);
    expect(lineUnitCost(newEntryLine(COCA, FARDO))).toBeNull();
  });

  it('total da entrada soma as linhas com custo', () => {
    const a = setPackCost(newEntryLine(COCA, FARDO), '25');
    const b = setTotal(setPacks(newEntryLine(GELO, null), '10'), '30');
    expect(entryTotal([a, b, newEntryLine(GELO, null)])).toBe(5500);
  });
});

describe('entrada de mercadoria: validade e envio', () => {
  it('monta a entrada para a API', () => {
    const coca = {
      ...setPackCost(setPacks(newEntryLine(COCA, FARDO), '2'), '25'),
      expiry: '31/01/27',
    };
    const gelo = setTotal(setPacks(newEntryLine(GELO, null), '10'), '30');
    expect(buildEntry('  Distribuidora ', [coca, gelo], TODAY)).toEqual({
      ok: true,
      body: {
        note: 'Distribuidora',
        lines: [
          {
            productId: 1,
            packCode: FARDO.code,
            packFactorMilli: 12_000,
            packs: 2,
            totalCostCents: 5000,
            expiryDate: '2027-01-31',
          },
          {
            productId: 2,
            packCode: null,
            packFactorMilli: 1000,
            packs: 10,
            totalCostCents: 3000,
            expiryDate: null,
          },
        ],
      },
    });
  });

  it('diz em que linha está o problema e o que há de errado', () => {
    const good = { ...setPackCost(newEntryLine(COCA, FARDO), '25'), expiry: '31/01/2027' };
    const errorOf = (line: EntryLineForm): string => {
      const result = buildEntry('', [good, line], TODAY);
      if (result.ok) return '';
      expect(result.problem?.key).toBe(line.key);
      return `${result.problem?.field ?? '?'} | ${result.error}`;
    };
    const line = { ...good, key: -1 };
    const packs = (text: string): string => errorOf(setPacks(line, text));
    expect(packs('')).toBe('packs | Linha 2 (Coca-Cola Lata): digite quantos chegaram.');
    expect(packs('0')).toContain('digite quantos chegaram');
    expect(packs('1,5')).toContain('a quantidade "1,5" não é um número inteiro');
    expect(packs('10a')).toContain('a quantidade "10a" não é um número inteiro');
    expect(packs('900')).toContain('no máximo 10.000 unidades por linha');
    expect(packs('1.000')).toContain('no máximo 10.000'); // mil fardos de 12
    // "1000000 não é um número inteiro" não dizia o motivo.
    expect(packs('1000000')).toContain('no máximo 10.000');

    const cost = (text: string): string => errorOf(setPackCost(line, text));
    expect(cost('')).toContain('cost | Linha 2 (Coca-Cola Lata): digite o custo de cada um');
    expect(cost('abc')).toContain('não entendi o custo "abc". Ex.: 12,50');
    expect(cost('3,24175')).toContain('não entendi o custo "3,24175"');
    expect(errorOf(setTotal(line, '12,345'))).toContain('não entendi o custo "12,345"');
    expect(cost('1.234.567,89')).toContain('o total passa de R$\u00a01.000.000,00');
    expect(errorOf(setTotal(line, '1.234.567,89'))).toContain('o total passa de R$');

    const expiry = (text: string): string => errorOf({ ...line, expiry: text });
    expect(expiry('')).toContain('expiry | Linha 2 (Coca-Cola Lata): digite a validade');
    expect(expiry('31/11/2027')).toContain('a data "31/11/2027" não existe');
    expect(expiry('15/03/0027')).toContain('confira o ano em "15/03/0027"');
    expect(expiry('19/12/2026')).toContain('a validade já passou');
    // 2072 no lugar de 2027: o produto venceria sem a loja saber.
    expect(expiry('30/06/2072')).toContain('a validade 30/06/2072 está longe demais');
    expect(expiry('30/06/2036')).toBe('');
    expect(expiry('20/12/2026')).toBe(''); // vence hoje: ainda vale

    expect(buildEntry('', [], TODAY)).toMatchObject({ ok: false, problem: null });
    expect(buildEntry('', [good], TODAY)).toMatchObject({ ok: true, body: { note: null } });
  });
});
