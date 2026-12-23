import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { inlinePackageRunner, type PackageTaskRunner } from '../src/backups/backup-service.ts';
import { DatabaseHandle } from '../src/db/database-handle.ts';
import { loadMigrations } from '../src/db/migrations.ts';
import { openAppDatabase } from '../src/db/open-app-database.ts';
import { buildApp } from '../src/http/app.ts';
import { setupBackups } from './helpers/backup-setup.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';
import { testConfig } from './helpers/test-config.ts';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function startApp(
  webDir: string | null = null,
  isInMaintenance?: () => boolean,
): Promise<{
  app: FastifyInstance;
  closeDb: () => void;
}> {
  const { db, schemaVersion } = openAppDatabase(testConfig(makeTempDir()), '0.1.0');
  const database = new DatabaseHandle(db);
  const app = await buildApp({
    database,
    ...(isInMaintenance ? { isInMaintenance } : {}),
    environment: 'test',
    appVersion: '0.1.0',
    schemaVersion,
    webDir,
    now: () => new Date('2026-12-18T21:00:00Z'),
  });
  const closeDb = (): void => {
    database.close();
  };
  cleanups.push(async () => {
    await app.close();
    closeDb();
  });
  return { app, closeDb };
}

describe('GET /api/health', () => {
  it('responde versão, ambiente, esquema e hora do servidor', async () => {
    const { app } = await startApp();
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({
      status: 'ok',
      version: '0.1.0',
      environment: 'test',
      schemaVersion: loadMigrations().length,
      serverTime: '2026-12-18T21:00:00.000Z',
    });
  });

  it('responde 503 quando o banco não responde', async () => {
    const { app, closeDb } = await startApp();
    closeDb();
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: { code: 'DB_UNAVAILABLE', message: 'O banco de dados não está respondendo.' },
    });
  });

  it('rota inexistente da API responde 404 em português', async () => {
    const { app } = await startApp();
    const response = await app.inject({ method: 'GET', url: '/api/nao-existe' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' },
    });
  });
});

describe('interface servida pelo servidor', () => {
  function webDir(): string {
    const dir = writeFiles(join(makeTempDir(), 'dist'), {
      'index.html': '<!doctype html><html lang="pt-BR"><title>PDV</title></html>',
    });
    writeFiles(join(dir, 'assets'), { 'app-abc123.js': 'console.log("ok")' });
    return dir;
  }

  it('entrega o index.html na raiz, sem cache', async () => {
    const { app } = await startApp(webDir());
    const response = await app.inject({ method: 'GET', url: '/' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/html/);
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.body).toContain('lang="pt-BR"');
  });

  it('entrega os arquivos da interface', async () => {
    const { app } = await startApp(webDir());
    const response = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe('console.log("ok")');
  });

  it('rotas da interface (ex.: /produtos) recebem o index.html', async () => {
    const { app } = await startApp(webDir());
    const response = await app.inject({ method: 'GET', url: '/produtos' });
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('<title>PDV</title>');
  });

  it('rota inexistente da API continua 404 em JSON, mesmo com interface', async () => {
    const { app } = await startApp(webDir());
    const response = await app.inject({ method: 'GET', url: '/api/nao-existe' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('sem interface compilada, só a API responde', async () => {
    const { app } = await startApp(join(makeTempDir(), 'nao-existe'));
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
  });
});

describe('modo manutenção (restauração em andamento)', () => {
  it('a API responde 503 "em manutenção"; a interface continua abrindo', async () => {
    const web = writeFiles(join(makeTempDir(), 'dist'), { 'index.html': '<html></html>' });
    const { app } = await startApp(web, () => true);
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(503);
    expect(health.headers['retry-after']).toBe('5');
    expect(health.json()).toEqual({
      error: { code: 'MAINTENANCE', message: 'Restaurando backup. Aguarde alguns instantes.' },
    });
    expect((await app.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
    // Endereço codificado acha a mesma rota da API: também fica em manutenção.
    expect((await app.inject({ method: 'GET', url: '/%61pi/health' })).statusCode).toBe(503);
  });

  it('durante uma restauração de verdade responde 503, e depois volta ao normal', async () => {
    let reachedSafetyBackup!: () => void;
    const reached = new Promise<void>((resolve) => {
      reachedSafetyBackup = resolve;
    });
    let releaseSafetyBackup!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseSafetyBackup = resolve;
    });
    const gated: PackageTaskRunner = async (request) => {
      if (request.task === 'build' && request.input.kind === 'safety') {
        reachedSafetyBackup();
        await gate;
      }
      return inlinePackageRunner(request);
    };
    const backups = setupBackups({ rows: 5, runTask: gated });
    const backup = await backups.service.createBackup('manual');
    const app = await buildApp({
      database: backups.handle,
      isInMaintenance: () => backups.service.inMaintenance,
      environment: 'test',
      appVersion: '0.2.0',
      schemaVersion: 1,
      webDir: null,
    });
    cleanups.push(() => app.close());

    const restoring = backups.service.restoreBackup('manual', backup.fileName);
    await reached;
    const during = await app.inject({ method: 'GET', url: '/api/health' });
    expect(during.statusCode).toBe(503);
    expect(during.json()).toMatchObject({ error: { code: 'MAINTENANCE' } });

    releaseSafetyBackup();
    await restoring;
    expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
  });
});
