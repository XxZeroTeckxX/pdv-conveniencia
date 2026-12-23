// Os formulários de Ajustes (Loja, Taxas e Backup): o que os campos mostram, o que eles dizem e
// como juntar com o que outro computador salvou enquanto a tela estava aberta.
import {
  formatBps,
  parseBps,
  parseSettingValue,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  SETTING_LABELS,
  WEEKDAY_LABELS,
  type PaymentMethod,
  type SettingKey,
  type Settings,
  type StockPolicy,
  type StoreDay,
} from '@pdv/domain';
import { typedWhole } from './typed-number.ts';

/** Um formulário: os campos a partir do que está gravado, e o caminho de volta. */
export interface SettingsFields<Form> {
  read: (settings: Settings) => Form;
  /** O que não se entende vira um valor que o esquema recusa, com a mensagem dele. */
  parse: (form: Form, saved: Settings) => Partial<Settings>;
}

export interface StoreForm {
  storeHours: StoreDay[];
  openCashWarningMinutes: string;
  expiryAlertDays: string;
  stockPolicy: StockPolicy;
}

export const storeFields: SettingsFields<StoreForm> = {
  read: ({ storeHours, openCashWarningMinutes, expiryAlertDays, stockPolicy }) => ({
    storeHours,
    openCashWarningMinutes: String(openCashWarningMinutes),
    expiryAlertDays: String(expiryAlertDays),
    stockPolicy,
  }),
  parse: (form, saved) => ({
    // Dia fechado esconde as horas: vão as gravadas, e não um erro que a tela não mostra.
    storeHours: form.storeHours.map((day, index) =>
      day.open ? day : { ...(saved.storeHours[index] ?? day), open: false },
    ),
    openCashWarningMinutes: typedWhole(form.openCashWarningMinutes) ?? Number.NaN,
    expiryAlertDays: typedWhole(form.expiryAlertDays) ?? Number.NaN,
    stockPolicy: form.stockPolicy,
  }),
};

export type FeesForm = Record<PaymentMethod, string>;

function eachMethod<T>(value: (method: PaymentMethod) => T): Record<PaymentMethod, T> {
  return Object.fromEntries(PAYMENT_METHODS.map((method) => [method, value(method)])) as Record<
    PaymentMethod,
    T
  >;
}

function typedBps(text: string): number {
  try {
    return parseBps(text);
  } catch {
    return Number.NaN;
  }
}

export const feeFields: SettingsFields<FeesForm> = {
  read: ({ paymentFeesBps }) =>
    eachMethod((method) => formatBps(paymentFeesBps[method]).replace('%', '')),
  parse: (form) => ({ paymentFeesBps: eachMethod((method) => typedBps(form[method])) }),
};

export interface ScheduleForm {
  backupTimes: string[];
  exportReminderDays: string;
}

export const scheduleFields: SettingsFields<ScheduleForm> = {
  read: ({ backupTimes, exportReminderDays }) => ({
    backupTimes,
    exportReminderDays: String(exportReminderDays),
  }),
  parse: (form) => ({
    backupTimes: form.backupTimes,
    exportReminderDays: typedWhole(form.exportReminderDays) ?? Number.NaN,
  }),
};

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Só o que mudou e o que o papel pode mudar. */
export function changedSettings(
  original: Settings,
  edited: Settings,
  editable: readonly SettingKey[],
): Partial<Settings> {
  return Object.fromEntries(
    editable
      .filter((key) => !same(original[key], edited[key]))
      .map((key) => [key, edited[key]] as const),
  );
}

/** O primeiro problema do que vai ser salvo, com a mensagem do servidor; `null` se está certo. */
export function settingsProblem(changes: Partial<Settings>): string | null {
  for (const [key, value] of Object.entries(changes) as [SettingKey, unknown][]) {
    const result = parseSettingValue(key, value);
    if (!result.ok) return result.message;
  }
  return null;
}

/** Um pedaço que se muda sozinho: um dia da semana, uma taxa ou um ajuste inteiro. */
interface Part {
  get: (settings: Settings) => unknown;
  copy: (from: Settings, to: Settings) => void;
  /** "Crédito (agora 4,99%)". */
  describe: (settings: Settings) => string;
}

function wholeSetting<K extends SettingKey>(key: K, show: (value: Settings[K]) => string): Part {
  return {
    get: (settings) => settings[key],
    copy: (from, to) => {
      to[key] = from[key];
    },
    describe: (settings) => `${SETTING_LABELS[key]} (agora ${show(settings[key])})`,
  };
}

const PARTS: readonly Part[] = [
  ...WEEKDAY_LABELS.map((name, index): Part => ({
    get: (settings) => settings.storeHours[index],
    copy: (from, to) => {
      to.storeHours = to.storeHours.map((day, i) =>
        i === index ? (from.storeHours[i] ?? day) : day,
      );
    },
    describe: (settings) => {
      const day = settings.storeHours[index];
      const hours = day?.open === true ? `${day.opensAt} às ${day.closesAt}` : 'fechada';
      return `${name} (agora ${hours})`;
    },
  })),
  ...PAYMENT_METHODS.map((method): Part => ({
    get: (settings) => settings.paymentFeesBps[method],
    copy: (from, to) => {
      to.paymentFeesBps = { ...to.paymentFeesBps, [method]: from.paymentFeesBps[method] };
    },
    describe: (settings) =>
      `${PAYMENT_METHOD_LABELS[method]} (agora ${formatBps(settings.paymentFeesBps[method])})`,
  })),
  wholeSetting('openCashWarningMinutes', String),
  wholeSetting('expiryAlertDays', String),
  wholeSetting('stockPolicy', (value) => (value === 'block' ? 'não vende' : 'vende e avisa')),
  wholeSetting('exportReminderDays', String),
  wholeSetting('backupTimes', (times) => times.join(' e ')),
];

export interface SettingsMerge {
  settings: Settings;
  /** O que veio do outro computador. */
  taken: string[];
  /** Mudou nos dois, com valores diferentes: fica o daqui, e a tela avisa. */
  clashes: string[];
}

/** `opened`: como estava ao abrir; `mine`: a tela agora; `current`: o que está gravado. */
export function mergeSettings(opened: Settings, mine: Settings, current: Settings): SettingsMerge {
  const settings = { ...mine };
  const [taken, clashes]: [string[], string[]] = [[], []];
  for (const part of PARTS) {
    const now = part.get(current);
    if (same(now, part.get(opened)) || same(now, part.get(mine))) continue;
    if (same(part.get(mine), part.get(opened))) {
      part.copy(current, settings);
      taken.push(part.describe(current));
    } else {
      clashes.push(part.describe(current));
    }
  }
  return { settings, taken, clashes };
}

/** Horário de fechamento antes da abertura = fecha no dia seguinte. */
export function closesNextDay(opensAt: string, closesAt: string): boolean {
  return closesAt !== '' && closesAt < opensAt;
}
