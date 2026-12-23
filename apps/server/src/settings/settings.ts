// Configurações: padrões do domínio + o que foi mudado, uma linha por chave.
// Os donos mudam as de negócio; as técnicas, só o administrador. Toda mudança vai para a
// auditoria com o valor antigo e o novo.
import {
  canEditSetting,
  DEFAULT_SETTINGS,
  parseSettingValue,
  SETTING_KEYS,
  type SettingKey,
  type Settings,
  type UserRole,
} from '@pdv/domain';
import { recordAudit, type Actor } from '../audit/audit.ts';
import { inTransaction, type Database } from '../db/connection.ts';
import { AppError } from '../errors.ts';

/** Lê as configurações. Valor gravado que não passa mais no esquema cai no padrão. */
export function readSettings(db: Database): Settings {
  const settings: Settings = structuredClone(DEFAULT_SETTINGS);
  const rows = db.prepare('SELECT key, value FROM settings').all() as {
    key: string;
    value: string;
  }[];
  for (const row of rows) {
    if (!(SETTING_KEYS as readonly string[]).includes(row.key)) continue;
    const key = row.key as SettingKey;
    const parsed = parseSettingValue(key, JSON.parse(row.value));
    if (parsed.ok) (settings as Record<SettingKey, unknown>)[key] = parsed.value;
  }
  return settings;
}

export function editableSettings(role: UserRole): SettingKey[] {
  return SETTING_KEYS.filter((key) => canEditSetting(role, key));
}

export interface UpdateSettingsOptions {
  ip?: string | null;
  /** O valor que a tela mostrava, de cada chave que ela muda. */
  from?: Record<string, unknown> | undefined;
}

function sameValue(key: SettingKey, a: unknown, b: unknown): boolean {
  const [first, second] = [parseSettingValue(key, a), parseSettingValue(key, b)];
  return first.ok && second.ok && JSON.stringify(first.value) === JSON.stringify(second.value);
}

export function updateSettings(
  db: Database,
  changes: Record<string, unknown>,
  actor: Actor & { role: UserRole },
  now: Date,
  { ip = null, from }: UpdateSettingsOptions = {},
): Settings {
  const keys = Object.keys(changes);
  if (keys.length === 0) throw new AppError('VALIDATION', 'Nenhum ajuste enviado.');
  const parsed: Partial<Record<SettingKey, unknown>> = {};
  for (const name of keys) {
    if (!(SETTING_KEYS as readonly string[]).includes(name)) {
      throw new AppError('SETTING_UNKNOWN', `Ajuste desconhecido: ${name}.`);
    }
    const key = name as SettingKey;
    if (!canEditSetting(actor.role, key)) {
      throw new AppError('FORBIDDEN', 'Só o administrador muda esse ajuste.', {
        status: 403,
      });
    }
    const result = parseSettingValue(key, changes[key]);
    if (!result.ok) throw new AppError('VALIDATION', result.message);
    parsed[key] = result.value;
  }
  return inTransaction(db, () => {
    const before = readSettings(db);
    // Cada chave é gravada inteira (as quatro taxas, os sete dias). Se ela mudou em outro
    // computador com a tela aberta, gravar desfaria a outra mudança, calado: a tela
    // junta as duas e salva de novo.
    const changed = (Object.keys(parsed) as SettingKey[]).some(
      (key) => from?.[key] !== undefined && !sameValue(key, from[key], before[key]),
    );
    if (changed) {
      throw new AppError(
        'SETTINGS_CHANGED',
        'Os ajustes mudaram em outro computador com esta tela aberta. Abra de novo e confira.',
        { status: 409, details: { settings: before } },
      );
    }
    const upsert = db.prepare(
      'INSERT INTO settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT (key) DO UPDATE SET value = excluded.value, ' +
        'updated_at = excluded.updated_at, updated_by = excluded.updated_by',
    );
    for (const [key, value] of Object.entries(parsed) as [SettingKey, unknown][]) {
      const old = before[key];
      if (JSON.stringify(old) === JSON.stringify(value)) continue;
      upsert.run(key, JSON.stringify(value), now.toISOString(), actor.userId);
      recordAudit(
        db,
        {
          actor,
          action: 'settings_changed',
          entity: 'setting',
          entityId: key,
          details: { key, from: old, to: value },
          ip,
        },
        now,
      );
    }
    return readSettings(db);
  });
}
