import type { FastifyInstance } from 'fastify';
import { afterEach } from 'vitest';
import { SYSTEM_ACTOR } from '../../src/audit/audit.ts';
import { SESSION_COOKIE } from '../../src/auth/sessions.ts';
import { BackupService, inlinePackageRunner } from '../../src/backups/backup-service.ts';
import { DatabaseHandle } from '../../src/db/database-handle.ts';
import { loadMigrations } from '../../src/db/migrations.ts';
import { openAppDatabase } from '../../src/db/open-app-database.ts';
import { buildApp, type AppOptions } from '../../src/http/app.ts';
import { createUser } from '../../src/users/users.ts';
import { makeTempDir } from './temp-dir.ts';
import { testConfig } from './test-config.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

export interface AuthApp {
  app: FastifyInstance;
  database: DatabaseHandle;
  dataDir: string;
  clock: { time: Date };
  /** Só com `withBackups`. */
  backups: BackupService | null;
  automaticError: { message: string | null };
}

/** App de verdade num banco temporário, com relógio controlado pelo teste. */
export async function startAuthApp(
  options: { dataDir?: string; extra?: Partial<AppOptions>; withBackups?: boolean } = {},
): Promise<AuthApp> {
  const dataDir = options.dataDir ?? makeTempDir();
  const config = testConfig(dataDir);
  const { db, schemaVersion } = openAppDatabase(config, '0.4.0');
  const database = new DatabaseHandle(db);
  const clock = { time: new Date('2026-12-20T21:00:00.000Z') };
  const now = (): Date => new Date(clock.time);
  const automaticError = { message: null as string | null };
  const backups =
    options.withBackups === true
      ? new BackupService({
          dataDir,
          environment: 'test',
          appVersion: '0.4.0',
          migrations: loadMigrations(),
          database,
          openDatabase: () => openAppDatabase(config, '0.4.0').db,
          now,
          runTask: inlinePackageRunner,
        })
      : null;
  const app = await buildApp({
    database,
    environment: 'test',
    appVersion: '0.4.0',
    schemaVersion,
    webDir: null,
    now,
    ...(backups === null
      ? {}
      : {
          backups,
          isInMaintenance: () => backups.inMaintenance,
          lastAutomaticError: () => automaticError.message,
        }),
    ...options.extra,
  });
  cleanups.push(async () => {
    await app.close();
    database.close();
  });
  return { app, database, dataDir, clock, backups, automaticError };
}

export async function addUser(
  ctx: AuthApp,
  name: string,
  role: 'admin' | 'owner',
  pin: string,
): Promise<number> {
  const user = await createUser(
    ctx.database.current,
    { name, role, pin },
    SYSTEM_ACTOR,
    ctx.clock.time,
  );
  return user.id;
}

/** Faz login pela API e devolve o cookie da sessão. */
export async function loginAs(ctx: AuthApp, userId: number, pin: string): Promise<string> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/api/session/login',
    payload: { userId, pin },
  });
  const cookie = response.cookies.find((c) => c.name === SESSION_COOKIE);
  if (response.statusCode !== 200 || cookie === undefined) {
    throw new Error(`login falhou: ${String(response.statusCode)} ${response.body}`);
  }
  return cookie.value;
}

export const withSession = (token: string): { cookies: Record<string, string> } => ({
  cookies: { [SESSION_COOKIE]: token },
});
