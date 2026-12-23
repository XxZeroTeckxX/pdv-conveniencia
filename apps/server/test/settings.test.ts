import { DEFAULT_SETTINGS } from '@pdv/domain';
import { describe, expect, it } from 'vitest';
import { BackupScheduler } from '../src/backups/backup-scheduler.ts';
import { readSettings, updateSettings } from '../src/settings/settings.ts';
import { auditActions, freshAppDatabase } from './helpers/app-db.ts';
import { addUser, loginAs, startAuthApp, withSession } from './helpers/auth-app.ts';
import { setupBackups } from './helpers/backup-setup.ts';

const T0 = new Date('2026-12-20T21:00:00.000Z');
const admin = { userId: null, name: 'Caio', role: 'admin' as const };
const owner = { userId: null, name: 'Ana', role: 'owner' as const };

describe('configurações', () => {
  it('banco novo: valem os padrões das decisões', () => {
    const { db } = freshAppDatabase();
    expect(readSettings(db)).toEqual(DEFAULT_SETTINGS);
  });

  it('grava só o que mudou, com valor antigo e novo na auditoria', () => {
    const { db } = freshAppDatabase();
    const fees = { cash: 0, pix: 0, debit: 199, credit: 349 };
    const after = updateSettings(
      db,
      { paymentFeesBps: fees, stockPolicy: 'allow-with-warning' },
      owner,
      T0,
    );
    expect(after.paymentFeesBps).toEqual(fees);
    expect(readSettings(db).paymentFeesBps).toEqual(fees);
    // stockPolicy veio igual ao padrão: nada gravado nem auditado.
    expect(db.prepare('SELECT key FROM settings').all()).toEqual([{ key: 'paymentFeesBps' }]);
    const audit = db
      .prepare("SELECT actor, details FROM audit_log WHERE action = 'settings_changed'")
      .all() as {
      actor: string;
      details: string;
    }[];
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor).toBe('Ana');
    expect(JSON.parse(audit[0]?.details ?? '')).toEqual({
      key: 'paymentFeesBps',
      from: DEFAULT_SETTINGS.paymentFeesBps,
      to: fees,
    });
  });

  it('dono não muda as técnicas; valor inválido e chave desconhecida são recusados sem gravar nada', () => {
    const { db } = freshAppDatabase();
    expect(() => updateSettings(db, { backupTimes: ['04:00'] }, owner, T0)).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN', status: 403 }),
    );
    // Uma chave proibida no meio de outras: nada é gravado.
    expect(() =>
      updateSettings(db, { expiryAlertDays: 10, exportReminderDays: 3 }, owner, T0),
    ).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(() => updateSettings(db, { backupTimes: ['4h'] }, admin, T0)).toThrow(
      expect.objectContaining({
        code: 'VALIDATION',
        message: 'Cópias automáticas: preencha o horário (ex.: 18:00).',
      }),
    );
    expect(() => updateSettings(db, { corDoTema: 'azul' }, admin, T0)).toThrow(
      expect.objectContaining({ code: 'SETTING_UNKNOWN' }),
    );
    expect(readSettings(db)).toEqual(DEFAULT_SETTINGS);
    expect(auditActions(db)).toEqual([]);
  });

  it('mudou em outro computador com a tela aberta: não desfaz, devolve o que vale agora', () => {
    const { db } = freshAppDatabase();
    const opened = DEFAULT_SETTINGS.paymentFeesBps;
    const from = { paymentFeesBps: opened };
    updateSettings(db, { paymentFeesBps: { ...opened, credit: 499 } }, owner, T0, { from });
    // O outro computador ainda mostra o crédito de antes. Antes, salvar o débito voltava os dois.
    const debit = { paymentFeesBps: { ...opened, debit: 250 } };
    expect(() => updateSettings(db, debit, owner, T0, { from })).toThrow(
      expect.objectContaining({
        code: 'SETTINGS_CHANGED',
        status: 409,
        details: { settings: { ...DEFAULT_SETTINGS, paymentFeesBps: { ...opened, credit: 499 } } },
      }),
    );
    expect(readSettings(db).paymentFeesBps).toEqual({ ...opened, credit: 499 });
    // Outra chave não tem nada com isso.
    updateSettings(db, { expiryAlertDays: 10 }, owner, T0, { from: { expiryAlertDays: 7 } });
    // Junto, partindo do que vale agora: os dois ficam.
    const both = { ...opened, credit: 499, debit: 250 };
    updateSettings(db, { paymentFeesBps: both }, owner, T0, {
      from: { paymentFeesBps: { ...opened, credit: 499 } },
    });
    expect(readSettings(db)).toMatchObject({ paymentFeesBps: both, expiryAlertDays: 10 });
  });

  it('valor gravado que não passa mais no esquema cai no padrão', () => {
    const { db } = freshAppDatabase();
    db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
      'expiryAlertDays',
      '"sete"',
      T0.toISOString(),
    );
    expect(readSettings(db).expiryAlertDays).toBe(DEFAULT_SETTINGS.expiryAlertDays);
  });
});

describe('configurações pela API', () => {
  it('todos veem; cada papel recebe a lista do que pode mudar', async () => {
    const ctx = await startAuthApp();
    await addUser(ctx, 'Caio', 'admin', '1111');
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const ownerToken = await loginAs(ctx, ana, '1234');
    const adminToken = await loginAs(ctx, 1, '1111');

    const asOwner = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
      ...withSession(ownerToken),
    });
    expect(asOwner.json()).toMatchObject({ settings: DEFAULT_SETTINGS });
    expect(asOwner.json<{ editable: string[] }>().editable).not.toContain('backupTimes');
    const asAdmin = await ctx.app.inject({
      method: 'GET',
      url: '/api/settings',
      ...withSession(adminToken),
    });
    expect(asAdmin.json<{ editable: string[] }>().editable).toContain('backupTimes');

    const forbidden = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { changes: { backupTimes: ['04:00'] } },
      ...withSession(ownerToken),
    });
    expect(forbidden.statusCode).toBe(403);
    const changed = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: { changes: { stockPolicy: 'block' } },
      ...withSession(ownerToken),
    });
    expect(changed.json()).toMatchObject({ settings: { stockPolicy: 'block' } });
    const late = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/settings',
      payload: {
        changes: { stockPolicy: 'allow-with-warning' },
        from: { stockPolicy: 'allow-with-warning' },
      },
      ...withSession(adminToken),
    });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({
      error: { code: 'SETTINGS_CHANGED', details: { settings: { stockPolicy: 'block' } } },
    });
    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/settings' });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('registro de ações pela API', () => {
  it('só o administrador lê; do mais novo para o mais antigo, com páginas e filtro por usuário', async () => {
    const ctx = await startAuthApp();
    await addUser(ctx, 'Caio', 'admin', '1111');
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const ownerToken = await loginAs(ctx, ana, '1234');
    const adminToken = await loginAs(ctx, 1, '1111');

    const denied = await ctx.app.inject({
      method: 'GET',
      url: '/api/audit',
      ...withSession(ownerToken),
    });
    expect(denied.statusCode).toBe(403);

    const page = await ctx.app.inject({
      method: 'GET',
      url: '/api/audit?limit=2',
      ...withSession(adminToken),
    });
    const first = page.json<{
      entries: { id: number; action: string }[];
      nextBeforeId: number | null;
    }>();
    expect(first.entries.map((e) => e.action)).toEqual(['login', 'login']);
    expect(first.nextBeforeId).toBe(first.entries[1]?.id);
    const next = await ctx.app.inject({
      method: 'GET',
      url: `/api/audit?limit=2&beforeId=${String(first.nextBeforeId)}`,
      ...withSession(adminToken),
    });
    expect(next.json<{ entries: { action: string }[] }>().entries.map((e) => e.action)).toEqual([
      'user_created',
      'user_created',
    ]);

    const onlyAna = await ctx.app.inject({
      method: 'GET',
      url: `/api/audit?userId=${String(ana)}`,
      ...withSession(adminToken),
    });
    expect(onlyAna.json<{ entries: { actor: string }[] }>().entries.map((e) => e.actor)).toEqual([
      'Ana',
    ]);
    const bad = await ctx.app.inject({
      method: 'GET',
      url: '/api/audit?from=ontem',
      ...withSession(adminToken),
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe('backup automático nos horários das configurações', () => {
  it('lê os horários a cada vez; se não conseguir ler, espera o próximo minuto', async () => {
    const backups = setupBackups({ rows: 1 });
    let slots = [{ hour: 3, minute: 0 }];
    let broken = false;
    const errors: string[] = [];
    const scheduler = new BackupScheduler({
      service: backups.service,
      now: () => new Date(backups.clock.time),
      slots: () => {
        if (broken) throw new Error('banco fechado');
        return slots;
      },
      log: { info: () => undefined, error: (message) => errors.push(message) },
    });
    backups.clock.time = new Date('2026-12-18T07:00:00Z'); // 04:00 na loja: o das 03:00 é devido
    expect(await scheduler.tick()).toBe('created');
    backups.clock.time = new Date('2026-12-18T08:30:00Z'); // 05:30
    expect(await scheduler.tick()).toBe('not-due');
    slots = [
      { hour: 3, minute: 0 },
      { hour: 5, minute: 0 },
    ]; // mudou nas configurações
    expect(await scheduler.tick()).toBe('created');
    broken = true;
    expect(await scheduler.tick()).toBe('busy');
    expect(errors[0]).toMatch(/Não consegui ler os horários de backup/);
  });
});
