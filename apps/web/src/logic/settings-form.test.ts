import { DEFAULT_SETTINGS, type Settings } from '@pdv/domain';
import { describe, expect, it } from 'vitest';
import {
  changedSettings,
  closesNextDay,
  feeFields,
  mergeSettings,
  scheduleFields,
  settingsProblem,
  storeFields,
} from './settings-form.ts';

const fees = (changes: Partial<Settings['paymentFeesBps']>): Settings => ({
  ...DEFAULT_SETTINGS,
  paymentFeesBps: { cash: 0, pix: 99, debit: 199, credit: 349, ...changes },
});

const day = (index: number, changes: object): Settings => ({
  ...DEFAULT_SETTINGS,
  storeHours: DEFAULT_SETTINGS.storeHours.map((item, i) =>
    i === index ? { ...item, ...changes } : item,
  ),
});

describe('campos dos ajustes', () => {
  it('o que está gravado vai e volta sem mudar', () => {
    const saved = fees({});
    for (const { read, parse } of [storeFields, feeFields, scheduleFields]) {
      const back = { ...saved, ...parse(read(saved) as never, saved) };
      expect(back).toEqual(saved);
    }
  });

  it('número que não dá para entender é recusado dizendo qual, e não vira outro', () => {
    const form = storeFields.read(DEFAULT_SETTINGS);
    // Antes, "7.5" virava 5, "-3" virava 3 e o campo vazio virava 0.
    for (const expiryAlertDays of ['', '7.5', '7,5', '-3', '1e3', 'sete', '7894900011517']) {
      const parsed = storeFields.parse({ ...form, expiryAlertDays }, DEFAULT_SETTINGS);
      expect(settingsProblem(parsed)).toBe(
        'Avisar antes de um produto vencer: escreva um número de 0 a 365.',
      );
    }
    expect(storeFields.parse({ ...form, expiryAlertDays: '015' }, DEFAULT_SETTINGS)).toMatchObject({
      expiryAlertDays: 15,
    });
  });

  it('taxa vazia ou errada diz de qual forma de pagamento é', () => {
    const form = feeFields.read(fees({}));
    expect(form).toEqual({ cash: '0,00', pix: '0,99', debit: '1,99', credit: '3,49' });
    const parsed = (credit: string) => feeFields.parse({ ...form, credit }, DEFAULT_SETTINGS);
    for (const credit of ['', '3.5.1', '100,01', 'abc']) {
      expect(settingsProblem(parsed(credit))).toBe(
        'Crédito: escreva a taxa em %, de 0 a 100 (ex.: 1,5).',
      );
    }
    expect(parsed(',5')).toMatchObject({ paymentFeesBps: { credit: 50 } });
    expect(parsed('3,')).toMatchObject({ paymentFeesBps: { credit: 300 } });
  });

  it('dia fechado guarda as horas gravadas: nenhum erro escondido', () => {
    const form = storeFields.read(DEFAULT_SETTINGS);
    const hours = (changes: object) => {
      const storeHours = form.storeHours.map((item, i) =>
        i === 1 ? { ...item, ...changes } : item,
      );
      return storeFields.parse({ ...form, storeHours }, DEFAULT_SETTINGS);
    };
    expect(settingsProblem(hours({ closesAt: '18:00' }))).toBe(
      'Segunda: abre e fecha no mesmo horário.',
    );
    const closed = hours({ open: false, opensAt: '', closesAt: '18:00' });
    expect(settingsProblem(closed)).toBeNull();
    expect(closed.storeHours?.[1]).toEqual({ open: false, opensAt: '18:00', closesAt: '00:00' });
  });

  it('manda só o que mudou e o que a pessoa pode mudar', () => {
    const edited: Settings = { ...fees({ credit: 499 }), backupTimes: ['04:00'] };
    const { paymentFeesBps, backupTimes } = edited;
    expect(changedSettings(fees({}), edited, ['paymentFeesBps', 'stockPolicy'])).toEqual({
      paymentFeesBps,
    });
    expect(changedSettings(fees({}), edited, ['paymentFeesBps', 'backupTimes'])).toEqual({
      paymentFeesBps,
      backupTimes,
    });
  });
});

describe('juntar com o que outro computador salvou', () => {
  it('taxas diferentes, dias diferentes: ficam as duas mudanças', () => {
    expect(mergeSettings(fees({}), fees({ debit: 250 }), fees({ credit: 499 }))).toEqual({
      settings: fees({ debit: 250, credit: 499 }),
      taken: ['Crédito (agora 4,99%)'],
      clashes: [],
    });
    const both = mergeSettings(
      DEFAULT_SETTINGS,
      day(5, { closesAt: '03:00' }),
      day(2, { closesAt: '23:30' }),
    );
    expect(both.settings.storeHours[2]?.closesAt).toBe('23:30');
    expect(both.settings.storeHours[5]?.closesAt).toBe('03:00');
    expect(both.taken).toEqual(['Terça (agora 18:00 às 23:30)']);
  });

  it('a mesma taxa nos dois: fica a daqui, e diz qual está gravada', () => {
    expect(mergeSettings(fees({}), fees({ credit: 399 }), fees({ credit: 499 }))).toEqual({
      settings: fees({ credit: 399 }),
      taken: [],
      clashes: ['Crédito (agora 4,99%)'],
    });
  });

  it('o mesmo valor nos dois não é mudança para ninguém', () => {
    const same = mergeSettings(fees({}), fees({ credit: 499 }), fees({ credit: 499 }));
    expect(same).toEqual({ settings: fees({ credit: 499 }), taken: [], clashes: [] });
  });

  it('o que não é por partes vai inteiro', () => {
    const current: Settings = {
      ...day(1, { open: false }),
      stockPolicy: 'block',
      expiryAlertDays: 15,
      backupTimes: ['04:00', '16:00'],
    };
    const merge = mergeSettings(DEFAULT_SETTINGS, DEFAULT_SETTINGS, current);
    expect(merge.settings).toEqual(current);
    expect(merge.taken).toEqual([
      'Segunda (agora fechada)',
      'Avisar antes de um produto vencer (agora 15)',
      'Produto sem estoque no sistema (agora não vende)',
      'Cópias automáticas (agora 04:00 e 16:00)',
    ]);
  });
});

it('fecha no dia seguinte: só com as duas horas preenchidas', () => {
  expect(closesNextDay('18:00', '02:00')).toBe(true);
  expect(closesNextDay('18:00', '00:00')).toBe(true);
  expect(closesNextDay('08:00', '18:00')).toBe(false);
  expect(closesNextDay('18:00', '')).toBe(false);
});
