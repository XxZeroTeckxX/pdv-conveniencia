import { describe, expect, it } from 'vitest';
import { checkCode, isValidGtin, normalizeCode } from './codes.ts';
import {
  formatUnitCost,
  formatUnitCostNumber,
  marginBps,
  MAX_UNIT_COST,
  normalizeName,
  packPriceCents,
  parseUnitCost,
  saleDescription,
} from './products.ts';
import { searchKey, searchTerms } from './search.ts';

describe('busca sem acento', () => {
  it('tira acento, cedilha e maiúsculas e junta os espaços', () => {
    expect(searchKey('  Açúcar   Cristal UNIÃO ')).toBe('acucar cristal uniao');
    expect(searchKey('Pão de Queijo')).toBe('pao de queijo');
    expect(searchKey('Água Mineral 500ml')).toBe('agua mineral 500ml');
  });

  it('a busca vira palavras sem repetição, em qualquer ordem', () => {
    expect(searchTerms('  coca   LATA coca ')).toEqual(['coca', 'lata']);
    expect(searchTerms('Pão')).toEqual(['pao']);
    expect(searchTerms('   ')).toEqual([]);
  });
});

describe('códigos', () => {
  it('normaliza: maiúsculas, sem acento e sem espaços', () => {
    expect(normalizeCode(' pão 1 ')).toBe('PAO1');
    expect(normalizeCode('café-g')).toBe('CAFE-G');
  });

  it('confere o dígito verificador dos códigos de barras', () => {
    expect(isValidGtin('7894900011517')).toBe(true); // EAN-13
    expect(isValidGtin('7894900011518')).toBe(false);
    expect(isValidGtin('96385074')).toBe(true); // EAN-8
    expect(isValidGtin('036000291452')).toBe(true); // UPC-A
    expect(isValidGtin('17894900011514')).toBe(true); // GTIN-14 (caixa)
    expect(isValidGtin('1234567890')).toBe(false); // tamanho fora do padrão
  });

  it('só números com 8 a 14 dígitos é código de barras; o resto é código interno', () => {
    expect(checkCode('7894900011517')).toEqual({
      ok: true,
      code: '7894900011517',
      kind: 'barcode',
      warning: null,
    });
    expect(checkCode('pão')).toEqual({ ok: true, code: 'PAO', kind: 'internal', warning: null });
    expect(checkCode('1234567')).toMatchObject({ kind: 'internal', warning: null });
    expect(checkCode('CAFE1')).toMatchObject({ kind: 'internal' });
    expect(checkCode('123456789012345')).toMatchObject({ kind: 'internal' });
  });

  it('código de barras fora do padrão passa com um aviso', () => {
    const wrongDigit = checkCode('7894900011518');
    expect(wrongDigit).toMatchObject({ ok: true, kind: 'barcode' });
    expect(wrongDigit.ok && wrongDigit.warning).toContain('dígito verificador');
    const oddLength = checkCode('1234567890');
    expect(oddLength.ok && oddLength.warning).toContain('10 dígitos');
  });

  it('recusa código vazio, longo demais ou com símbolos', () => {
    expect(checkCode('   ')).toMatchObject({ ok: false });
    expect(checkCode('A'.repeat(21))).toMatchObject({ ok: false });
    expect(checkCode('A'.repeat(20))).toMatchObject({ ok: true });
    expect(checkCode('PAO*2')).toMatchObject({ ok: false });
    expect(checkCode('-PAO')).toMatchObject({ ok: false });
  });
});

it('como a venda chama o produto: pela unidade, o nome; pelo fardo, também a embalagem', () => {
  expect(saleDescription('Água', 'Garrafa', 1000)).toBe('Água');
  expect(saleDescription('Água', 'Fardo 6', 6000)).toBe('Água (Fardo 6)');
  expect(saleDescription('Água', null, 12_000)).toBe('Água (Fardo com 12)');
});

describe('custo de referência com 4 casas', () => {
  it('lê o custo digitado', () => {
    expect(parseUnitCost('2,0833')).toBe(20833);
    expect(parseUnitCost('R$\u00a02,08')).toBe(20800);
    expect(parseUnitCost('2.5')).toBe(25000);
    expect(parseUnitCost('2')).toBe(20000);
    expect(parseUnitCost('0')).toBe(0);
    for (const bad of ['', 'abc', '2,12345', '-1', ',', '.', '1.23,4', '1.234.56'])
      expect(parseUnitCost(bad), bad).toBeNull();
    expect(parseUnitCost('100000')).toBe(MAX_UNIT_COST);
    expect(parseUnitCost('100000,0001')).toBeNull();
  });

  it('lê o que a própria tela escreve, com milhar', () => {
    for (const cost of [0, 5, 5000, 20_833, 9_999_999, 21_000_000, 12_345_678, MAX_UNIT_COST]) {
      expect(parseUnitCost(formatUnitCostNumber(cost))).toBe(cost);
    }
    expect(parseUnitCost('2.100,00')).toBe(21_000_000);
    expect(parseUnitCost(',50')).toBe(5000);
    expect(parseUnitCost('.50')).toBe(5000);
    // Como no preço: ponto com três dígitos depois é milhar.
    expect(parseUnitCost('1.234')).toBe(12_340_000);
    expect(parseUnitCost('2.0833')).toBe(20_833);
  });

  it('"0.583" da calculadora são 58 centavos, e não 583 reais', () => {
    expect(parseUnitCost('0.583')).toBe(5830);
    expect(parseUnitCost('.583')).toBe(5830);
    for (const bad of ['0.583,00', '00.583', '012.345']) {
      expect(parseUnitCost(bad), bad).toBeNull();
    }
  });

  it('mostra com pelo menos 2 e até 4 casas', () => {
    expect(formatUnitCost(20833)).toBe('R$\u00a02,0833');
    expect(formatUnitCost(20000)).toBe('R$\u00a02,00');
    expect(formatUnitCost(20830)).toBe('R$\u00a02,083');
    expect(formatUnitCost(12_345_678)).toBe('R$\u00a01.234,5678');
    expect(formatUnitCost(0)).toBe('R$\u00a00,00');
  });
});

describe('preço do fardo e margem', () => {
  it('sem preço próprio, o fardo custa fator × preço da unidade', () => {
    expect(packPriceCents(350, 12_000, null)).toBe(4200);
    expect(packPriceCents(350, 12_000, 3990)).toBe(3990);
    expect(packPriceCents(350, 1000, null)).toBe(350);
  });

  it('margem sobre o preço, em pontos-base', () => {
    expect(marginBps(1000, 60_000)).toBe(4000); // R$ 10,00 com custo de R$ 6,00: 40%
    expect(marginBps(350, 20833)).toBe(4048); // 40,48%
    expect(marginBps(500, 60_000)).toBe(-2000); // vendendo abaixo do custo
    expect(marginBps(0, 10_000)).toBeNull();
  });
});

describe('nomes', () => {
  it('nome sem espaços sobrando e com limite', () => {
    expect(normalizeName('  Coca-Cola   Lata  ', 80)).toBe('Coca-Cola Lata');
    expect(normalizeName('   ', 80)).toBeNull();
    expect(normalizeName('x'.repeat(41), 40)).toBeNull();
  });
});
