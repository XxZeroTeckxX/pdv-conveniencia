// Manifesto do pacote de backup.
import { BACKUP_DATABASE_NAME, BACKUP_MANIFEST_NAME } from '@pdv/domain';
import { z } from 'zod';
import { ENVIRONMENTS } from '../config.ts';

export const BACKUP_KINDS = ['auto', 'manual', 'safety', 'pre-update'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

/** Quantos guardar de cada tipo. Cada tipo tem a própria pasta e limite. */
export const RETENTION: Record<BackupKind, number> = {
  auto: 6,
  manual: 10,
  safety: 10,
  'pre-update': 5,
};

export const KIND_LABELS: Record<BackupKind, string> = {
  auto: 'automático',
  manual: 'manual',
  safety: 'segurança',
  'pre-update': 'pré-atualização',
};

export const PACKAGE_FORMAT_VERSION = 1;
export const MANIFEST_ENTRY = BACKUP_MANIFEST_NAME;
export const DATABASE_ENTRY = BACKUP_DATABASE_NAME;

export const manifestSchema = z.strictObject({
  formatVersion: z.literal(PACKAGE_FORMAT_VERSION),
  app: z.literal('pdv-conveniencia'),
  appVersion: z.string().min(1),
  schemaVersion: z.number().int().min(0),
  environment: z.enum(ENVIRONMENTS),
  installationId: z.string().min(1),
  kind: z.enum(BACKUP_KINDS),
  createdAt: z.iso.datetime(),
  database: z.strictObject({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    sizeBytes: z.number().int().positive(),
  }),
  tableCounts: z.record(z.string(), z.number().int().min(0)),
});

export type BackupManifest = z.infer<typeof manifestSchema>;
