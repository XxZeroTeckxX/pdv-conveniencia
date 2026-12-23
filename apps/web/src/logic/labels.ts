// Textos da interface para códigos que vêm do servidor.
import { formatLocalDate, formatQuantity } from '@pdv/domain';
import type { BackupKind, ExportReminder, RestoreResponse } from '../api/types.ts';
import { dayAndTime } from './text.ts';

export const BACKUP_KIND_LABELS: Readonly<Record<BackupKind, string>> = {
  auto: 'Automática',
  manual: 'Feita na hora',
  safety: 'Antes de restaurar',
  'pre-update': 'Antes de atualizar',
};

/** 1536 → "1,5 KB"; 3_500_000 → "3,3 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  const units = ['KB', 'MB', 'GB'] as const;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ${units[unit] ?? 'GB'}`;
}

/** Texto do lembrete de exportação atrasada (só o administrador vê). */
export function exportReminderText(reminder: ExportReminder): string {
  return reminder.lastExportAt === null
    ? 'Falta salvar uma cópia do sistema no Google Drive.'
    : `A última cópia no Google Drive é de ${formatLocalDate(reminder.lastExportAt)}.`;
}

/**
 * O recado na tela de entrada depois de restaurar: todos entram de novo, e a tela do PIN
 * aparecia sem dizer se tinha dado certo, nem onde ficou o que havia antes.
 */
export function restoredText({ restoredCreatedAt, safetyBackup }: RestoreResponse): string {
  return (
    `Pronto: o sistema voltou para a cópia de ${dayAndTime(restoredCreatedAt)}. ` +
    'Entre com o PIN que valia naquele dia.' +
    (safetyBackup === null
      ? ''
      : ` O que havia antes está guardado em Ajustes › Backup: "${BACKUP_KIND_LABELS.safety}".`)
  );
}

/** Quantidade de estoque com sinal: 12000 → "+12"; −3000 → "−3". */
export function formatSignedQty(qtyMilli: number): string {
  const text = formatQuantity(Math.abs(qtyMilli));
  if (qtyMilli > 0) return `+${text}`;
  if (qtyMilli < 0) return `−${text}`;
  return '0';
}

/** Saldo de estoque em unidades: −3000 → "−3". */
export function formatStock(qtyMilli: number): string {
  return qtyMilli < 0 ? `−${formatQuantity(-qtyMilli)}` : formatQuantity(qtyMilli);
}
