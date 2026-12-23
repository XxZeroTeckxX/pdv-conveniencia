// Configurações do sistema. O mesmo esquema valida a tela e o servidor, e dele
// saem as mensagens: todas em português e dizendo qual ajuste, dia ou taxa está errado.
// Cada chave é gravada à parte no banco; chave ausente = valor padrão.
import { z } from 'zod';
import { MAX_FEE_BPS, PAYMENT_METHOD_LABELS, type PaymentMethod } from './payments.ts';
import type { UserRole } from './users.ts';

const WALL_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const wallTime = z.string().regex(WALL_TIME, 'preencha o horário (ex.: 18:00)');

/** Inteiro de `min` a `max`; qualquer outra coisa dá a mesma mensagem. */
function whole(min: number, max: number, message: string) {
  return z.number(message).int(message).min(min, message).max(max, message);
}

function wholeUpTo(max: number, min = 0) {
  return whole(min, max, `escreva um número de ${String(min)} a ${String(max)}`);
}

const feeBps = whole(0, MAX_FEE_BPS, 'escreva a taxa em %, de 0 a 100 (ex.: 1,5)');

/** 0 = domingo … 6 = sábado (como `Date.getDay`). */
export const WEEKDAY_LABELS = [
  'Domingo',
  'Segunda',
  'Terça',
  'Quarta',
  'Quinta',
  'Sexta',
  'Sábado',
] as const;

/** Fechamento antes da abertura = fecha depois da meia-noite (ex.: 18:00 às 02:00). */
const storeDaySchema = z
  .object({ open: z.boolean(), opensAt: wallTime, closesAt: wallTime })
  .refine((day) => day.opensAt !== day.closesAt, {
    error: 'abre e fecha no mesmo horário',
  });

const MAX_BACKUP_TIMES = 6;

export const settingsSchema = z.object({
  /** Horário da loja por dia da semana. */
  storeHours: z.array(storeDaySchema).length(7),
  /** Aviso de caixa aberto: minutos depois do fechamento previsto. */
  openCashWarningMinutes: wholeUpTo(24 * 60),
  /** Venda sem estoque: permitir com aviso ou bloquear. */
  stockPolicy: z.enum(['allow-with-warning', 'block'], 'escolha o que fazer'),
  /** Taxa por forma de pagamento, em pontos-base. */
  paymentFeesBps: z.object({ cash: feeBps, pix: feeBps, debit: feeBps, credit: feeBps }),
  /** Dias de antecedência do alerta de validade. */
  expiryAlertDays: wholeUpTo(365),
  /** Lembrete de exportação para o Drive depois de quantos dias. */
  exportReminderDays: wholeUpTo(365, 1),
  /** Horários dos backups automáticos. */
  backupTimes: z
    .array(wallTime)
    .min(1, 'escolha pelo menos um horário')
    .max(MAX_BACKUP_TIMES, `no máximo ${String(MAX_BACKUP_TIMES)} horários por dia`)
    .refine((times) => new Set(times).size === times.length, {
      error: 'há horários repetidos',
    }),
});

export type Settings = z.infer<typeof settingsSchema>;
export type SettingKey = keyof Settings;
export type StoreDay = Settings['storeHours'][number];
export type StockPolicy = Settings['stockPolicy'];

export const SETTING_KEYS = Object.keys(settingsSchema.shape) as SettingKey[];

/** Como as mensagens chamam cada ajuste: com as palavras da tela. */
export const SETTING_LABELS: Readonly<Record<SettingKey, string>> = {
  storeHours: 'Horário da loja',
  openCashWarningMinutes: 'Lembrar de fechar o caixa',
  stockPolicy: 'Produto sem estoque no sistema',
  paymentFeesBps: 'Taxas do cartão',
  expiryAlertDays: 'Avisar antes de um produto vencer',
  exportReminderDays: 'Lembrar do Google Drive',
  backupTimes: 'Cópias automáticas',
};

const openEvening = (closesAt: string): StoreDay => ({ open: true, opensAt: '18:00', closesAt });

export const DEFAULT_SETTINGS: Settings = {
  // Domingo a quinta, 18:00 às 00:00; sexta e sábado, 18:00 às 02:00.
  storeHours: [
    openEvening('00:00'),
    openEvening('00:00'),
    openEvening('00:00'),
    openEvening('00:00'),
    openEvening('00:00'),
    openEvening('02:00'),
    openEvening('02:00'),
  ],
  openCashWarningMinutes: 60,
  stockPolicy: 'allow-with-warning',
  paymentFeesBps: { cash: 0, pix: 0, debit: 0, credit: 0 },
  expiryAlertDays: 7,
  exportReminderDays: 7,
  backupTimes: ['03:00', '15:00'],
};

/**
 * Configurações técnicas: só o administrador muda. As de negócio (horários, taxas,
 * política de estoque, alertas) os donos também mudam.
 */
export const ADMIN_ONLY_SETTINGS: ReadonlySet<SettingKey> = new Set<SettingKey>([
  'exportReminderDays',
  'backupTimes',
]);

export function canEditSetting(role: UserRole, key: SettingKey): boolean {
  return role === 'admin' || !ADMIN_ONLY_SETTINGS.has(key);
}

/** Onde está o problema: o dia da semana, a forma de pagamento ou o próprio ajuste. */
function problemPlace(key: SettingKey, part: PropertyKey | undefined): string {
  if (key === 'storeHours' && typeof part === 'number') {
    return WEEKDAY_LABELS[part] ?? SETTING_LABELS[key];
  }
  if (key === 'paymentFeesBps' && part !== undefined && part in PAYMENT_METHOD_LABELS) {
    return PAYMENT_METHOD_LABELS[part as PaymentMethod];
  }
  return SETTING_LABELS[key];
}

/**
 * Valida o valor de uma chave; devolve o valor ou a mensagem do primeiro problema:
 * "Segunda: abre e fecha no mesmo horário.".
 */
export function parseSettingValue<K extends SettingKey>(
  key: K,
  value: unknown,
): { ok: true; value: Settings[K] } | { ok: false; message: string } {
  const result = settingsSchema.shape[key].safeParse(value);
  if (result.success) return { ok: true, value: result.data as Settings[K] };
  const issue = result.error.issues[0];
  const place = problemPlace(key, issue?.path[0]);
  return { ok: false, message: `${place}: ${issue?.message ?? 'valor que não dá para usar'}.` };
}
