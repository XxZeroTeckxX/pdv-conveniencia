// Tela de Backups (só o administrador): listar, criar manual, gerar o arquivo
// para salvar no Drive e restaurar (da lista ou de um arquivo enviado).
import { randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  isExportReminderDue,
  MAX_RESTORE_FILE_BYTES,
  RESTORE_HEAD_BYTES,
  restoreFileProblem,
} from '@pdv/domain';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { saleClockProblem } from '../clock-check.ts';
import { recordAudit } from '../audit/audit.ts';
import type { BackupEntry, BackupService } from '../backups/backup-service.ts';
import { removeLeftover } from '../backups/files.ts';
import { BACKUP_KINDS } from '../backups/manifest.ts';
import { recordRestoreInRestoredDatabase } from '../backups/restore-audit.ts';
import { AppError } from '../errors.ts';
import { readSettings } from '../settings/settings.ts';
import { actorOf, clientOf, requireSession, type AccessDeps } from './access.ts';
import { parseInput } from './validation.ts';

export interface BackupRouteDeps extends AccessDeps {
  backups: BackupService;
  /** Último erro do backup automático (até o próximo dar certo). */
  lastAutomaticError: () => string | null;
}

/** Palavra que o administrador digita para confirmar uma restauração. */
export const RESTORE_CONFIRMATION = 'RESTAURAR';

/** Como o Histórico chama o arquivo que veio do computador da pessoa. */
const UPLOADED_FILE = 'arquivo enviado';

export interface ExportReminder {
  due: boolean;
  lastExportAt: string | null;
  days: number;
}

export function exportReminder(deps: BackupRouteDeps): ExportReminder {
  const days = readSettings(deps.database.current).exportReminderDays;
  const last = deps.backups.lastExportAt();
  return {
    due: isExportReminderDue(last, deps.now(), days),
    lastExportAt: last?.toISOString() ?? null,
    days,
  };
}

/** Aviso de relógio fora de hora: backup ou venda com data depois de agora. */
export function clockWarning(deps: BackupRouteDeps): string | null {
  return deps.backups.clockProblem() ?? saleClockProblem(deps.database.current, deps.now());
}

/**
 * O aviso, ou `null` se não deu para montá-lo (o histórico das cópias em uso por outro
 * programa): um aviso que falha não derruba o que a pessoa pediu.
 */
export function orNull<T>(request: FastifyRequest, read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    request.log.error(error);
    return null;
  }
}

function describe(entry: BackupEntry) {
  return {
    kind: entry.kind,
    fileName: entry.fileName,
    sizeBytes: entry.sizeBytes,
    createdAt: entry.manifest?.createdAt ?? null,
    appVersion: entry.manifest?.appVersion ?? null,
    schemaVersion: entry.manifest?.schemaVersion ?? null,
    problem: entry.problem,
  };
}

/** `pdv-backup_2026-12-20_210000_manual_v0.4.0.zip` → `pdv-exportacao_2026-12-20_210000_v0.4.0.zip`. */
export function exportFileName(backupFileName: string): string {
  return backupFileName.replace(/^pdv-backup_/, 'pdv-exportacao_').replace('_manual_', '_');
}

function requireConfirmation(value: string | undefined): void {
  if (value !== RESTORE_CONFIRMATION) {
    throw new AppError(
      'RESTORE_NOT_CONFIRMED',
      `Para restaurar, digite ${RESTORE_CONFIRMATION} na confirmação.`,
    );
  }
}

function requireRestoreFile(sizeBytes: number, head: Uint8Array): void {
  const problem = restoreFileProblem(sizeBytes, head);
  if (problem !== null) throw new AppError('RESTORE_FILE_REFUSED', problem);
}

/**
 * Grava o arquivo que chega, conferindo o começo e o tamanho. Recusado no meio, o pedido
 * continua aberto (quem chama lê o resto e joga fora): cortar a conexão fazia o navegador
 * mandar o arquivo inteiro de novo, sem fim, e a mensagem nunca chegava à tela.
 */
async function saveUpload(upload: Readable, file: string, announced: number): Promise<void> {
  const output = await open(file, 'wx');
  let head = Buffer.alloc(0);
  let total = 0;
  try {
    for await (const chunk of upload.iterator({ destroyOnReturn: false })) {
      const bytes = chunk as Buffer;
      total += bytes.length;
      if (head.length < RESTORE_HEAD_BYTES) {
        head = Buffer.concat([head, bytes]).subarray(0, RESTORE_HEAD_BYTES);
      }
      if (head.length === RESTORE_HEAD_BYTES) requireRestoreFile(Math.max(total, announced), head);
      await output.appendFile(bytes);
    }
    requireRestoreFile(total, head);
  } finally {
    await output.close();
  }
}

const restoreBody = z.object({
  kind: z.enum(BACKUP_KINDS),
  fileName: z.string().min(1).max(200),
  confirmation: z.string().max(20),
});
const restoreFileQuery = z.object({ confirmacao: z.string().max(20).optional() });

export function registerBackupRoutes(app: FastifyInstance, deps: BackupRouteDeps): void {
  const admin = { config: { access: 'admin' as const } };

  app.get('/api/backups', admin, (request) => ({
    backups: deps.backups.listBackups().map(describe),
    status: {
      busy: deps.backups.isBusy,
      lastAutomaticError: deps.lastAutomaticError(),
      exportReminder: orNull(request, () => exportReminder(deps)),
      clockWarning: clockWarning(deps),
    },
  }));

  app.post('/api/backups', admin, async (request) => {
    const session = requireSession(request, deps);
    const entry = await deps.backups.createBackup('manual');
    recordAudit(
      deps.database.current,
      {
        actor: actorOf(session),
        action: 'backup_created',
        entity: 'backup',
        entityId: entry.fileName,
        ip: clientOf(request).ip,
      },
      deps.now(),
    );
    return { backup: describe(entry) };
  });

  // "Gerar arquivo para salvar no Drive": um backup novo, entregue como download. Conta como
  // exportação só quando o download termina inteiro.
  app.get('/api/backups/export', admin, async (request, reply) => {
    const session = requireSession(request, deps);
    const entry = await deps.backups.createBackup('manual');
    const fileName = exportFileName(entry.fileName);
    reply.raw.once('finish', () => {
      // Fora do pedido: um erro solto aqui derrubaria o servidor.
      try {
        deps.backups.recordExport(fileName);
        recordAudit(
          deps.database.current,
          {
            actor: actorOf(session),
            action: 'export_downloaded',
            entity: 'backup',
            entityId: fileName,
            ip: clientOf(request).ip,
          },
          deps.now(),
        );
      } catch (error) {
        request.log.error(error);
      }
    });
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${fileName}"`)
      .header('Content-Length', String(entry.sizeBytes))
      .header('Cache-Control', 'no-store')
      .send(createReadStream(entry.path));
  });

  app.post('/api/backups/restore', admin, async (request) => {
    const session = requireSession(request, deps);
    const body = parseInput(restoreBody, request.body);
    requireConfirmation(body.confirmation);
    const result = await deps.backups.restoreBackup(body.kind, body.fileName, {
      afterRestore: recordRestoreInRestoredDatabase(
        actorOf(session),
        body.fileName,
        clientOf(request).ip,
        deps.now,
      ),
    });
    return {
      restoredCreatedAt: result.restored.createdAt,
      safetyBackup: result.safetyBackup?.fileName ?? null,
    };
  });

  // Restaurar a partir de um arquivo (ex.: o que foi salvo no Drive). O corpo é o .zip.
  void app.register((scope, _options, done) => {
    scope.addContentTypeParser(
      ['application/zip', 'application/octet-stream'],
      (_request, payload, parsed) => {
        parsed(null, payload);
      },
    );
    scope.post('/api/backups/restore-file', admin, async (request) => {
      const session = requireSession(request, deps);
      const { confirmacao } = parseInput(restoreFileQuery, request.query);
      requireConfirmation(confirmacao);
      const upload = request.body;
      if (!(upload instanceof Readable)) {
        throw new AppError('VALIDATION', 'Envie o arquivo de backup (.zip).', { status: 415 });
      }
      const dir = join(deps.backups.paths.backupsDir, 'recebidos');
      const file = join(dir, `${randomUUID()}.zip`);
      try {
        mkdirSync(dir, { recursive: true });
        // Espaço para receber o arquivo; o tamanho vem no cabeçalho, quando vem. O que
        // passa do limite é recusado em saveUpload, no primeiro pedaço.
        const length = Number(request.headers['content-length'] ?? 0) || 0;
        const expected = Math.min(length, MAX_RESTORE_FILE_BYTES);
        deps.backups.requireFreeSpace(dir, expected, 'receber o arquivo');
        await saveUpload(upload, file, length);
        const result = await deps.backups.restoreFromFile(file, {
          packageName: UPLOADED_FILE,
          afterRestore: recordRestoreInRestoredDatabase(
            actorOf(session),
            UPLOADED_FILE,
            clientOf(request).ip,
            deps.now,
          ),
        });
        return {
          restoredCreatedAt: result.restored.createdAt,
          safetyBackup: result.safetyBackup?.fileName ?? null,
        };
      } finally {
        // O que ainda vier de um envio recusado é lido e jogado fora (ver saveUpload).
        upload.resume();
        removeLeftover(file, (message) => {
          request.log.warn(message);
        });
      }
    });
    done();
  });
}
