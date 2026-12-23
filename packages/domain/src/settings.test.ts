import { describe, expect, it } from 'vitest';
import {
  canEditSetting,
  DEFAULT_SETTINGS,
  parseSettingValue,
  SETTING_KEYS,
  settingsSchema,
  type SettingKey,
} from './settings.ts';

describe('configurações', () => {
  it('os valores padrão passam no esquema e seguem as decisões', () => {
    expect(settingsSchema.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS.storeHours[0]).toEqual({
      open: true,
      opensAt: '18:00',
      closesAt: '00:00',
    });
    expect(DEFAULT_SETTINGS.storeHours[5]?.closesAt).toBe('02:00'); // sexta
    expect(DEFAULT_SETTINGS.storeHours[6]?.closesAt).toBe('02:00'); // sábado
    expect(DEFAULT_SETTINGS.openCashWarningMinutes).toBe(60);
    expect(DEFAULT_SETTINGS.stockPolicy).toBe('allow-with-warning');
    expect(DEFAULT_SETTINGS.backupTimes).toEqual(['03:00', '15:00']);
    expect(DEFAULT_SETTINGS.exportReminderDays).toBe(7);
    expect(SETTING_KEYS).toHaveLength(7);
  });

  it('recusa horário fora de HH:MM, abertura igual ao fechamento e horários de backup repetidos', () => {
    expect(parseSettingValue('backupTimes', ['3:00'])).toEqual({
      ok: false,
      message: 'Cópias automáticas: preencha o horário (ex.: 18:00).',
    });
    expect(parseSettingValue('backupTimes', ['03:00', '03:00'])).toMatchObject({ ok: false });
    expect(parseSettingValue('backupTimes', [])).toMatchObject({ ok: false });
    const sameTime = DEFAULT_SETTINGS.storeHours.map((day) => ({ ...day, closesAt: day.opensAt }));
    expect(parseSettingValue('storeHours', sameTime)).toMatchObject({ ok: false });
    expect(parseSettingValue('storeHours', DEFAULT_SETTINGS.storeHours.slice(0, 6))).toMatchObject({
      ok: false,
    });
  });

  it('a mensagem é em português e diz qual dia, qual taxa ou qual ajuste', () => {
    const problem = (key: SettingKey, value: unknown): string => {
      const result = parseSettingValue(key, value);
      return result.ok ? 'passou' : result.message;
    };
    const monday = (changes: object) =>
      DEFAULT_SETTINGS.storeHours.map((day, index) => (index === 1 ? { ...day, ...changes } : day));
    expect(problem('storeHours', monday({ closesAt: '18:00' }))).toBe(
      'Segunda: abre e fecha no mesmo horário.',
    );
    expect(problem('storeHours', monday({ opensAt: '' }))).toBe(
      'Segunda: preencha o horário (ex.: 18:00).',
    );
    for (const credit of [Number.NaN, null, 'abc', -1, 10_001, 1.5]) {
      expect(problem('paymentFeesBps', { ...DEFAULT_SETTINGS.paymentFeesBps, credit })).toBe(
        'Crédito: escreva a taxa em %, de 0 a 100 (ex.: 1,5).',
      );
    }
    for (const days of [Number.NaN, null, 'sete', -1, 366, 7.5]) {
      expect(problem('expiryAlertDays', days)).toBe(
        'Avisar antes de um produto vencer: escreva um número de 0 a 365.',
      );
    }
    expect(problem('exportReminderDays', 0)).toBe(
      'Lembrar do Google Drive: escreva um número de 1 a 365.',
    );
    expect(problem('openCashWarningMinutes', 1441)).toBe(
      'Lembrar de fechar o caixa: escreva um número de 0 a 1440.',
    );
    expect(problem('backupTimes', [])).toBe('Cópias automáticas: escolha pelo menos um horário.');
    expect(problem('backupTimes', ['03:00', '03:00'])).toBe(
      'Cópias automáticas: há horários repetidos.',
    );
    expect(problem('stockPolicy', 'talvez')).toBe(
      'Produto sem estoque no sistema: escolha o que fazer.',
    );
  });

  it('taxas inteiras de 0 a 100%; dias e minutos inteiros dentro dos limites', () => {
    expect(
      parseSettingValue('paymentFeesBps', { cash: 0, pix: 99, debit: 150, credit: 10_000 }),
    ).toMatchObject({ ok: true });
    expect(
      parseSettingValue('paymentFeesBps', { cash: 0, pix: 0, debit: 1.5, credit: 0 }),
    ).toMatchObject({ ok: false });
    expect(
      parseSettingValue('paymentFeesBps', { cash: 0, pix: 0, debit: 0, credit: 10_001 }),
    ).toMatchObject({ ok: false });
    expect(parseSettingValue('exportReminderDays', 0)).toMatchObject({ ok: false });
    expect(parseSettingValue('expiryAlertDays', 0)).toMatchObject({ ok: true });
    expect(parseSettingValue('openCashWarningMinutes', -1)).toMatchObject({ ok: false });
    expect(parseSettingValue('stockPolicy', 'block')).toEqual({ ok: true, value: 'block' });
    expect(parseSettingValue('stockPolicy', 'bloquear')).toMatchObject({ ok: false });
  });

  it('donos mudam as de negócio; horários de backup e prazo do lembrete só o administrador', () => {
    for (const key of SETTING_KEYS) expect(canEditSetting('admin', key)).toBe(true);
    expect(canEditSetting('owner', 'storeHours')).toBe(true);
    expect(canEditSetting('owner', 'paymentFeesBps')).toBe(true);
    expect(canEditSetting('owner', 'stockPolicy')).toBe(true);
    expect(canEditSetting('owner', 'expiryAlertDays')).toBe(true);
    expect(canEditSetting('owner', 'openCashWarningMinutes')).toBe(true);
    expect(canEditSetting('owner', 'backupTimes')).toBe(false);
    expect(canEditSetting('owner', 'exportReminderDays')).toBe(false);
  });
});
