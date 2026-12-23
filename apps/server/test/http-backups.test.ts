import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { readPackage } from '../src/backups/package.ts';
import { loadMigrations } from '../src/db/migrations.ts';
import { listAudit } from '../src/audit/audit.ts';
import { SESSION_COOKIE } from '../src/auth/sessions.ts';
import { makeTempDir } from './helpers/temp-dir.ts';
import { addUser, loginAs, startAuthApp, withSession, type AuthApp } from './helpers/auth-app.ts';

const DAY = 24 * 60 * 60 * 1000;

async function setup() {
  const ctx = await startAuthApp({ withBackups: true });
  await addUser(ctx, 'Caio', 'admin', '1111');
  const ana = await addUser(ctx, 'Ana', 'owner', '1234');
  const admin = await loginAs(ctx, 1, '1111');
  const owner = await loginAs(ctx, ana, '1234');
  return { ctx, admin, owner };
}

function advance(ctx: AuthApp, ms: number): void {
  ctx.clock.time = new Date(ctx.clock.time.getTime() + ms);
}

async function exportNow(ctx: AuthApp, token: string) {
  return ctx.app.inject({ method: 'GET', url: '/api/backups/export', ...withSession(token) });
}

async function reminderFor(ctx: AuthApp, token: string) {
  const response = await ctx.app.inject({
    method: 'GET',
    url: '/api/session',
    ...withSession(token),
  });
  return response.json<{
    admin?: { exportReminder: { due: boolean; lastExportAt: string | null } };
  }>().admin?.exportReminder;
}

describe('tela de Backups: permissão por papel', () => {
  it('o dono não lista, não exporta e não restaura (403)', async () => {
    const { ctx, owner } = await setup();
    const requests = [
      { method: 'GET' as const, url: '/api/backups' },
      { method: 'POST' as const, url: '/api/backups' },
      { method: 'GET' as const, url: '/api/backups/export' },
      {
        method: 'POST' as const,
        url: '/api/backups/restore',
        payload: { kind: 'manual', fileName: 'x.zip', confirmation: 'RESTAURAR' },
      },
      {
        method: 'POST' as const,
        url: '/api/backups/restore-file?confirmacao=RESTAURAR',
        headers: { 'content-type': 'application/zip' },
        payload: Buffer.from('zip'),
      },
    ];
    for (const request of requests) {
      const response = await ctx.app.inject({ ...request, ...withSession(owner) });
      expect(response.statusCode, `${request.method} ${request.url}`).toBe(403);
    }
    expect(ctx.backups?.listBackups()).toEqual([]);
  });
});

describe('tela de Backups: administrador', () => {
  it('cria backup manual, lista e mostra o último erro do automático', async () => {
    const { ctx, admin } = await setup();
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/backups',
      ...withSession(admin),
    });
    expect(created.json()).toMatchObject({ backup: { kind: 'manual', appVersion: '0.4.0' } });
    ctx.automaticError.message = 'disco cheio';
    const list = await ctx.app.inject({
      method: 'GET',
      url: '/api/backups',
      ...withSession(admin),
    });
    expect(list.json()).toMatchObject({
      backups: [{ kind: 'manual', schemaVersion: loadMigrations().length, problem: null }],
      status: { busy: false, lastAutomaticError: 'disco cheio' },
    });
    expect(listAudit(ctx.database.current, { limit: 1 })[0]).toMatchObject({
      actor: 'Caio',
      action: 'backup_created',
    });
  });

  it('gera o arquivo para o Drive como download de um pacote íntegro e registra a exportação', async () => {
    const { ctx, admin } = await setup();
    const response = await exportNow(ctx, admin);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/zip');
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="pdv-exportacao_\d{4}-\d{2}-\d{2}_\d{6}_v0\.4\.0\.zip"$/,
    );
    const file = join(makeTempDir(), 'baixado.zip');
    writeFileSync(file, response.rawPayload);
    expect(readPackage(file).manifest).toMatchObject({ kind: 'manual', environment: 'test' });
    expect(ctx.backups?.lastExportAt()).toEqual(ctx.clock.time);
    expect(listAudit(ctx.database.current, { limit: 1 })[0]).toMatchObject({
      action: 'export_downloaded',
    });
  });
});

describe('lembrete de exportação', () => {
  it('aparece sem exportação, some depois de exportar, volta com 8 dias e some de novo', async () => {
    const { ctx, admin } = await setup();
    expect(await reminderFor(ctx, admin)).toMatchObject({ due: true, lastExportAt: null });
    await exportNow(ctx, admin);
    expect(await reminderFor(ctx, admin)).toMatchObject({ due: false });
    // Dias depois, a sessão já expirou (12 h sem uso): o administrador entra de novo.
    advance(ctx, 7 * DAY);
    const day7 = await loginAs(ctx, 1, '1111');
    expect((await reminderFor(ctx, day7))?.due).toBe(false);
    advance(ctx, DAY);
    const day8 = await loginAs(ctx, 1, '1111');
    expect((await reminderFor(ctx, day8))?.due).toBe(true);
    await exportNow(ctx, day8);
    expect((await reminderFor(ctx, day8))?.due).toBe(false);
  });

  it('só o administrador vê o lembrete', async () => {
    const { ctx, owner } = await setup();
    const session = await ctx.app.inject({
      method: 'GET',
      url: '/api/session',
      ...withSession(owner),
    });
    expect(session.json()).not.toHaveProperty('admin');
  });
});

describe('restauração pela tela', () => {
  it('exige a confirmação digitada', async () => {
    const { ctx, admin } = await setup();
    const backup = await ctx.backups?.createBackup('manual');
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/backups/restore',
      payload: { kind: 'manual', fileName: backup?.fileName, confirmation: 'sim' },
      ...withSession(admin),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'RESTORE_NOT_CONFIRMED' } });
  });

  it('volta os dados, registra na auditoria do banco restaurado e todos entram de novo', async () => {
    const { ctx, admin } = await setup();
    const backup = await ctx.backups?.createBackup('manual');
    advance(ctx, 60_000);
    await addUser(ctx, 'Bia', 'owner', '5678'); // criada depois do backup

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/backups/restore',
      payload: { kind: 'manual', fileName: backup?.fileName, confirmation: 'RESTAURAR' },
      ...withSession(admin),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      safetyBackup: expect.stringMatching(/_safety_/) as unknown,
    });

    const db = ctx.database.current;
    expect(
      (db.prepare('SELECT name FROM users ORDER BY name').all() as { name: string }[]).map(
        (u) => u.name,
      ),
    ).toEqual(['Ana', 'Caio']);
    const entry = listAudit(db, { limit: 1 })[0];
    expect(entry).toMatchObject({
      userId: 1,
      actor: 'Caio',
      action: 'restore_completed',
      details: { package: backup?.fileName },
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()).toEqual({ n: 0 });
    const after = await ctx.app.inject({
      method: 'GET',
      url: '/api/session',
      ...withSession(admin),
    });
    expect(after.json()).toMatchObject({ user: null });
  });

  it('restaurar um backup antigo não apaga a data da última exportação', async () => {
    const { ctx } = await setup();
    const old = await ctx.backups?.createBackup('manual');
    advance(ctx, 2 * DAY);
    const admin = await loginAs(ctx, 1, '1111');
    expect((await exportNow(ctx, admin)).statusCode).toBe(200);
    const exportedAt = ctx.backups?.lastExportAt();
    expect(exportedAt).toEqual(ctx.clock.time);
    // Dentro dos 30 min sem uso da sessão do administrador.
    advance(ctx, 20 * 60 * 1000);
    const restored = await ctx.app.inject({
      method: 'POST',
      url: '/api/backups/restore',
      payload: { kind: 'manual', fileName: old?.fileName, confirmation: 'RESTAURAR' },
      ...withSession(admin),
    });
    expect(restored.statusCode).toBe(200);
    expect(ctx.backups?.lastExportAt()).toEqual(exportedAt);
    const fresh = await loginAs(ctx, 1, '1111');
    expect(await reminderFor(ctx, fresh)).toMatchObject({
      due: false,
      lastExportAt: exportedAt?.toISOString(),
    });
  });

  it('restaura a partir de um arquivo enviado (o do Drive) e apaga o arquivo recebido', async () => {
    const { ctx, admin } = await setup();
    const exported = await exportNow(ctx, admin);
    advance(ctx, 60_000);
    await addUser(ctx, 'Bia', 'owner', '5678');

    const noConfirmation = await ctx.app.inject({
      method: 'POST',
      url: '/api/backups/restore-file',
      headers: { 'content-type': 'application/zip' },
      payload: exported.rawPayload,
      ...withSession(admin),
    });
    expect(noConfirmation.statusCode).toBe(400);

    const notZip = await ctx.app.inject({
      method: 'POST',
      url: '/api/backups/restore-file?confirmacao=RESTAURAR',
      headers: { 'content-type': 'application/zip' },
      payload: Buffer.from('isto não é um backup'),
      ...withSession(admin),
    });
    expect(notZip.statusCode).toBe(400);
    expect(notZip.json()).toMatchObject({ error: { code: 'RESTORE_FILE_REFUSED' } });

    const restored = await ctx.app.inject({
      method: 'POST',
      url: '/api/backups/restore-file?confirmacao=RESTAURAR',
      headers: { 'content-type': 'application/zip' },
      payload: exported.rawPayload,
      ...withSession(admin),
    });
    expect(restored.statusCode).toBe(200);
    const names = ctx.database.current.prepare('SELECT name FROM users').all() as {
      name: string;
    }[];
    expect(names.map((u) => u.name).sort()).toEqual(['Ana', 'Caio']);
    expect(listAudit(ctx.database.current, { limit: 1 })[0]).toMatchObject({
      action: 'restore_completed',
      details: { package: 'arquivo enviado' },
    });
    const received = join(ctx.dataDir, 'backups', 'recebidos');
    expect(existsSync(received) ? readdirSync(received) : []).toEqual([]);
  });
});

describe('arquivo errado em "Restaurar de um arquivo"', () => {
  /** Abre o envio por HTTP de verdade, para mandar só um pedaço. */
  async function startUpload(ctx: AuthApp, admin: string, bytes: number) {
    const address = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    let upload!: ClientRequest;
    const answer = new Promise<{ status: number | undefined; message: string }>(
      (resolve, reject) => {
        upload = httpRequest(
          `${address}/api/backups/restore-file?confirmacao=RESTAURAR`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/zip',
              'Content-Length': String(bytes),
              Cookie: `${SESSION_COOKIE}=${admin}`,
            },
          },
          (response) => {
            let text = '';
            response.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
            response.on('end', () => {
              const body = JSON.parse(text) as { error?: { message: string } };
              resolve({ status: response.statusCode, message: body.error?.message ?? '' });
            });
          },
        );
        upload.on('error', reject);
      },
    );
    return { upload, answer };
  }

  it('maior que 2 GB: responde no primeiro pedaço, sem esperar o resto', async () => {
    const { ctx, admin } = await setup();
    const start = (await exportNow(ctx, admin)).rawPayload.subarray(0, 4096);
    const { upload, answer } = await startUpload(ctx, admin, 2 * 1024 ** 3 + 1);
    upload.write(start);
    expect(await answer).toEqual({
      status: 400,
      message: 'O arquivo é grande demais (máximo 2 GB).',
    });
    upload.destroy();
  });

  it('zip de fotos: recusa no primeiro pedaço e deixa o navegador terminar de enviar', async () => {
    const { ctx, admin } = await setup();
    const photos = zipSync({ 'IMG_1.jpg': new Uint8Array(64) });
    const rest = Buffer.alloc(8 * 1024 ** 2);
    const { upload, answer } = await startUpload(ctx, admin, photos.length + rest.length);
    upload.write(photos);
    expect(await answer).toMatchObject({
      status: 400,
      message: expect.stringContaining('não é uma cópia do PDV') as unknown,
    });
    // Se a conexão fosse cortada, isto daria erro, e o navegador mandaria tudo de novo.
    await new Promise<void>((resolve, reject) => {
      upload.once('error', reject);
      upload.end(rest, resolve);
    });
    const received = join(ctx.dataDir, 'backups', 'recebidos');
    expect(readdirSync(received)).toEqual([]);
  });
});

describe('histórico das cópias em uso por outro programa', () => {
  /** Uma pasta no lugar do arquivo: ler e gravar nele dão erro, como com o arquivo travado. */
  async function withBrokenJournal() {
    const { ctx, admin } = await setup();
    const file = ctx.backups?.paths.journalFile ?? '';
    rmSync(file, { force: true });
    mkdirSync(file, { recursive: true });
    return { ctx, admin };
  }

  it('entrar e ver as cópias continua funcionando; só o lembrete some', async () => {
    const { ctx, admin } = await withBrokenJournal();
    const read = (url: string) => ctx.app.inject({ method: 'GET', url, ...withSession(admin) });
    const session = await read('/api/session');
    expect(session.statusCode).toBe(200);
    expect(session.json()).toMatchObject({
      user: { name: 'Caio' },
      admin: { exportReminder: null, clockWarning: null },
    });
    const list = await read('/api/backups');
    expect(list.statusCode).toBe(200);
    expect(list.json()).toMatchObject({ backups: [], status: { exportReminder: null } });
  });

  it('copiar, baixar e restaurar funcionam sem ele', async () => {
    const { ctx, admin } = await withBrokenJournal();
    const send = (url: string, payload?: Record<string, string>) =>
      ctx.app.inject({
        method: 'POST',
        url,
        ...withSession(admin),
        ...(payload === undefined ? {} : { payload }),
      });
    const created = await send('/api/backups');
    expect(created.statusCode).toBe(200);
    // No fim do download, o registro que falha não pode virar erro solto: derrubaria o servidor.
    expect((await exportNow(ctx, admin)).statusCode).toBe(200);
    const restored = await send('/api/backups/restore', {
      kind: 'manual',
      fileName: created.json<{ backup: { fileName: string } }>().backup.fileName,
      confirmation: 'RESTAURAR',
    });
    expect(restored.statusCode).toBe(200);
  });
});

describe('relógio fora de hora', () => {
  it('backup "no futuro": o administrador vê o aviso na tela de Backups e no login', async () => {
    const { ctx, admin } = await setup();
    const status = async () =>
      (await ctx.app.inject({ method: 'GET', url: '/api/backups', ...withSession(admin) })).json<{
        status: { clockWarning: string | null };
      }>().status.clockWarning;
    expect(await status()).toBeNull();
    await ctx.app.inject({ method: 'POST', url: '/api/backups', ...withSession(admin) });
    advance(ctx, -DAY); // a bateria da BIOS esgotou: o relógio voltou um dia
    expect(await status()).toMatch(/fora de hora/);
    const session = await ctx.app.inject({
      method: 'GET',
      url: '/api/session',
      ...withSession(admin),
    });
    expect(
      session.json<{ admin?: { clockWarning?: string | null } }>().admin?.clockWarning,
    ).toMatch(/fora de hora/);
  });
});
