import { describe, expect, it } from 'vitest';
import {
  buildCount,
  checkedMethodsSummary,
  checkedText,
  differenceText,
  emptyCountForm,
  lostMovementText,
  movementDoneText,
  noteLabel,
  nothingCounted,
  parseCheckedAmount,
  parseNoteCount,
  parseOptionalAmount,
  spansDays,
} from './cash-form.ts';

describe('somador de cédulas', () => {
  it('soma as notas digitadas e as moedas; vazio é zero', () => {
    const form = emptyCountForm();
    form.notes['5000'] = '3';
    form.notes['200'] = ' 2 ';
    form.coins = '4,75';
    const result = buildCount(form);
    expect(result).toEqual({
      ok: true,
      count: {
        notes: { '20000': 0, '10000': 0, '5000': 3, '2000': 0, '1000': 0, '500': 0, '200': 2 },
        coinsCents: 475,
      },
      totalCents: 15875,
    });
  });

  it('nada digitado: zero, mas ninguém contou; gaveta vazia se diz com um 0', () => {
    const form = emptyCountForm();
    const result = buildCount(form);
    expect(result.ok && result.totalCents).toBe(0);
    expect(nothingCounted(form)).toBe(true);
    expect(nothingCounted({ ...form, coins: ' ' })).toBe(true);
    expect(nothingCounted({ ...form, coins: '0' })).toBe(false);
    expect(nothingCounted({ ...form, notes: { ...form.notes, '200': '0' } })).toBe(false);
  });

  it('diz qual cédula está errada', () => {
    const form = emptyCountForm();
    form.notes['2000'] = '2,5';
    expect(buildCount(form)).toEqual({
      ok: false,
      error: 'Quantidade de notas de R$\u00a020 inválida.',
    });
    const coins = emptyCountForm();
    coins.coins = 'abc';
    const error = 'Confira o total das moedas. Ex.: 12,50.';
    expect(buildCount(coins)).toEqual({ ok: false, error });
    // Acima do limite (ou um código de barras no campo), a tela ficava em branco.
    for (const text of ['123456', '7891000100103']) {
      expect(buildCount({ ...emptyCountForm(), coins: text })).toEqual({ ok: false, error });
    }
  });

  it('quantidade de notas: inteiro de 0 a 10 mil', () => {
    expect(parseNoteCount('')).toBe(0);
    expect(parseNoteCount('12')).toBe(12);
    expect(parseNoteCount('-1')).toBeNull();
    expect(parseNoteCount('10001')).toBeNull();
  });

  it('rótulo da cédula', () => {
    expect(noteLabel(20000)).toBe('R$\u00a0200');
    expect(noteLabel(200)).toBe('R$\u00a02');
  });
});

describe('valores e textos do fechamento', () => {
  it('valor opcional: vazio, válido ou inválido', () => {
    expect(parseOptionalAmount('  ')).toBeNull();
    expect(parseOptionalAmount('12,50')).toBe(1250);
    expect(parseOptionalAmount('doze')).toBeUndefined();
  });

  it('acima do limite do caixa, o valor não vale: era um código de barras', () => {
    expect(parseOptionalAmount('100.000,00')).toBe(10_000_000);
    expect(parseOptionalAmount('100.000,01')).toBeUndefined();
    expect(parseOptionalAmount('789100')).toBeUndefined();
  });

  it('Pix e cartão aceitam o sinal de menos: saiu mais do que entrou', () => {
    expect(parseCheckedAmount(' ')).toBeNull();
    expect(parseCheckedAmount('20')).toBe(2000);
    expect(parseCheckedAmount('-20,50')).toBe(-2050);
    expect(parseCheckedAmount(' − 1.000,00 ')).toBe(-100_000);
    expect(parseCheckedAmount('-0')).toBe(0);
    for (const text of ['-', '--2', '-vinte', '-100.000,01', '2-']) {
      expect(parseCheckedAmount(text), text).toBeUndefined();
    }
  });

  it('caixa aberto mais de uma noite: só a hora não diz o dia', () => {
    // Domingo, 20/12: fecha à meia-noite, com 60 minutos de margem.
    const deadline = '2026-12-21T04:00:00.000Z';
    const closedAt = (at: string) => ({
      overdue: false,
      session: { deadline, closing: { closedAt: at } },
    });
    expect(spansDays({ overdue: false, session: { deadline, closing: null } })).toBe(false);
    expect(spansDays({ overdue: true, session: { deadline, closing: null } })).toBe(true);
    expect(spansDays(closedAt('2026-12-21T03:50:00.000Z'))).toBe(false);
    expect(spansDays(closedAt('2026-12-21T21:01:00.000Z'))).toBe(true);
  });

  it('sobrou, faltou ou certo', () => {
    expect(differenceText(0)).toBe('Certo');
    expect(differenceText(50)).toBe('Sobrou R$\u00a00,50');
    expect(differenceText(-1000)).toBe('Faltou R$\u00a010,00');
  });

  it('conferência da maquininha', () => {
    expect(checkedText(1000, null)).toBe('Não conferido');
    expect(checkedText(1000, 1000)).toBe('Certo');
    expect(checkedText(1000, 1250)).toBe('R$\u00a02,50 a mais');
    expect(checkedText(1000, 900)).toBe('R$\u00a01,00 a menos');
  });
});

describe('dinheiro retirado e colocado', () => {
  it('confirma o valor e o sentido', () => {
    expect(movementDoneText('withdrawal', 3000)).toBe('R$\u00a030,00 retirados da gaveta.');
    expect(movementDoneText('supply', 5000)).toBe('R$\u00a050,00 colocados na gaveta.');
  });
});

describe('lançamento sem resposta', () => {
  const sent = { type: 'withdrawal', amountCents: 3000, reason: 'Gelo' } as const;
  const lost = { sent, known: [1] };

  it('entrou: é um novo, igual ao que foi enviado', () => {
    const text = 'O lançamento entrou: R$\u00a030,00 retirados da gaveta.';
    expect(
      lostMovementText(
        [
          { ...sent, id: 1 },
          { ...sent, id: 2 },
        ],
        lost,
      ),
    ).toEqual({
      entered: true,
      text,
    });
  });

  it('não entrou: só há o de antes, ou outro diferente', () => {
    const other = { ...sent, id: 2, amountCents: 5000 };
    expect(lostMovementText([{ ...sent, id: 1 }, other], lost)).toEqual({
      entered: false,
      text: 'O lançamento não entrou. Faça de novo.',
    });
    expect(lostMovementText(null, lost)).toMatchObject({ entered: false });
  });
});

describe('Pix e cartão nos dias anteriores', () => {
  const method = (systemCents: number, checkedCents: number | null) => ({
    systemCents,
    checkedCents,
  });

  it('nada conferido, tudo certo ou só uma parte conferida', () => {
    expect(
      checkedMethodsSummary({
        pix: method(1000, null),
        debit: method(0, null),
        credit: method(0, null),
      }),
    ).toEqual([{ text: 'Não conferido', color: null }]);
    expect(
      checkedMethodsSummary({ pix: method(1000, 1000), debit: method(0, 0), credit: method(5, 5) }),
    ).toEqual([{ text: 'Certo', color: 'green' }]);
    expect(
      checkedMethodsSummary({
        pix: method(1000, 1000),
        debit: method(700, null),
        credit: method(0, null),
      }),
    ).toEqual([{ text: 'Pix: certo', color: 'green' }]);
  });

  it('a diferença aparece com a forma e o valor', () => {
    expect(
      checkedMethodsSummary({
        pix: method(1000, 800),
        debit: method(700, 700),
        credit: method(500, 600),
      }),
    ).toEqual([
      { text: 'Pix: R$\u00a02,00 a menos', color: 'red' },
      { text: 'Crédito: R$\u00a01,00 a mais', color: 'orange' },
    ]);
  });
});
