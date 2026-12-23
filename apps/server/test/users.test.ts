import { describe, expect, it } from 'vitest';
import { SYSTEM_ACTOR } from '../src/audit/audit.ts';
import { LoginGuard } from '../src/auth/login-guard.ts';
import { verifyPin } from '../src/auth/pin.ts';
import { createSession, findSession } from '../src/auth/sessions.ts';
import {
  changeOwnPin,
  countUsers,
  createUser,
  getUser,
  listLoginUsers,
  listUsers,
  resetPin,
  updateUser,
} from '../src/users/users.ts';
import { auditActions, freshAppDatabase } from './helpers/app-db.ts';

const T0 = new Date('2026-12-20T21:00:00.000Z');
const client = { ip: null, userAgent: null };

async function withAdmin() {
  const { db } = freshAppDatabase();
  const admin = await createUser(
    db,
    { name: 'Caio', role: 'admin', pin: '1111' },
    SYSTEM_ACTOR,
    T0,
  );
  const asAdmin = { userId: admin.id, name: admin.name };
  return { db, admin, asAdmin };
}

describe('usuários', () => {
  it('cria com nome limpo, valida PIN, papel e nome repetido (sem diferenciar maiúsculas)', async () => {
    const { db, asAdmin } = await withAdmin();
    const ana = await createUser(
      db,
      { name: '  Ana  Maria ', role: 'owner', pin: '1234' },
      asAdmin,
      T0,
    );
    expect(ana).toMatchObject({ name: 'Ana Maria', role: 'owner', active: true });
    expect(getUser(db, ana.id)?.pinHash).toMatch(/^scrypt\$/);

    await expect(
      createUser(db, { name: 'ana maria', role: 'owner', pin: '1234' }, asAdmin, T0),
    ).rejects.toMatchObject({ code: 'USER_NAME_TAKEN', status: 409 });
    await expect(
      createUser(db, { name: 'Bia', role: 'owner', pin: '12345' }, asAdmin, T0),
    ).rejects.toMatchObject({ code: 'PIN_INVALID' });
    await expect(
      createUser(db, { name: 'Bia', role: 'gerente', pin: '1234' }, asAdmin, T0),
    ).rejects.toMatchObject({ code: 'ROLE_INVALID' });
    await expect(
      createUser(db, { name: '   ', role: 'owner', pin: '1234' }, asAdmin, T0),
    ).rejects.toMatchObject({ code: 'USER_NAME_INVALID' });
    expect(countUsers(db)).toBe(2);
    const created = db
      .prepare('SELECT actor, details FROM audit_log WHERE entity_id = ?')
      .get(String(ana.id));
    expect(created).toEqual({ actor: 'Caio', details: '{"name":"Ana Maria","role":"owner"}' });
  });

  it('sempre sobra um administrador ativo, e ninguém desativa a si mesmo', async () => {
    const { db, admin, asAdmin } = await withAdmin();
    expect(() => updateUser(db, admin.id, { active: false }, asAdmin, T0)).toThrow(
      expect.objectContaining({ code: 'CANNOT_DEACTIVATE_SELF' }),
    );
    expect(() => updateUser(db, admin.id, { role: 'owner' }, asAdmin, T0)).toThrow(
      expect.objectContaining({ code: 'LAST_ADMIN', status: 409 }),
    );
    const second = await createUser(db, { name: 'Bia', role: 'admin', pin: '2222' }, asAdmin, T0);
    expect(updateUser(db, admin.id, { role: 'owner' }, asAdmin, T0).role).toBe('owner');
    // Agora a Bia é a única administradora: o Caio (dono) não pode desativá-la.
    expect(() =>
      updateUser(db, second.id, { active: false }, { userId: admin.id, name: 'Caio' }, T0),
    ).toThrow(expect.objectContaining({ code: 'LAST_ADMIN' }));
  });

  it('desativar some da tela de login e derruba as sessões; a auditoria guarda o que mudou', async () => {
    const { db, asAdmin } = await withAdmin();
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, asAdmin, T0);
    const { token } = createSession(db, ana.id, client, T0);
    updateUser(db, ana.id, { active: false, name: 'Ana Paula' }, asAdmin, T0);

    expect(listLoginUsers(db)).toEqual([{ id: 1, name: 'Caio' }]);
    expect(listUsers(db).map((u) => [u.name, u.active])).toEqual([
      ['Ana Paula', false],
      ['Caio', true],
    ]);
    expect(findSession(db, token, T0)).toBeNull();
    const updated = db
      .prepare("SELECT details FROM audit_log WHERE action = 'user_updated'")
      .get() as { details: string };
    expect(JSON.parse(updated.details)).toEqual({
      name: { from: 'Ana', to: 'Ana Paula' },
      active: { from: true, to: false },
    });
    // Sem mudança de verdade, nada é gravado.
    updateUser(db, ana.id, { name: 'Ana Paula' }, asAdmin, T0);
    expect(auditActions(db).filter((a) => a === 'user_updated')).toHaveLength(1);
  });

  it('redefinir PIN (administrador) e trocar o próprio PIN derrubam as outras sessões', async () => {
    const { db, asAdmin } = await withAdmin();
    const ana = await createUser(db, { name: 'Ana', role: 'owner', pin: '1234' }, asAdmin, T0);
    const caixa = createSession(db, ana.id, client, T0);
    await resetPin(db, ana.id, '5678', asAdmin, T0);
    expect(await verifyPin('5678', getUser(db, ana.id)?.pinHash ?? '')).toBe(true);
    expect(findSession(db, caixa.token, T0)).toBeNull();

    const here = createSession(db, ana.id, client, T0);
    const there = createSession(db, ana.id, client, T0);
    const asAna = { userId: ana.id, name: 'Ana' };
    const guard = new LoginGuard();
    await expect(changeOwnPin(db, guard, asAna, '0000', '4321', T0)).rejects.toMatchObject({
      code: 'PIN_WRONG',
    });
    await changeOwnPin(db, guard, asAna, '5678', '4321', T0, { keepTokenHash: here.tokenHash });
    expect(findSession(db, here.token, T0)).not.toBeNull();
    expect(findSession(db, there.token, T0)).toBeNull();
    expect(auditActions(db)).toEqual([
      'user_created',
      'user_created',
      'pin_reset',
      'pin_change_failed',
      'pin_changed',
    ]);
  });

  it('primeiro acesso só cria o administrador se ainda não houver ninguém', async () => {
    const { db } = freshAppDatabase();
    const first = await createUser(
      db,
      { name: 'Caio', role: 'admin', pin: '1111' },
      SYSTEM_ACTOR,
      T0,
      {
        onlyIfNoUsers: true,
        action: 'setup_admin_created',
      },
    );
    expect(db.prepare('SELECT user_id, actor, action FROM audit_log').get()).toEqual({
      user_id: first.id,
      actor: 'Caio',
      action: 'setup_admin_created',
    });
    await expect(
      createUser(db, { name: 'Outro', role: 'admin', pin: '2222' }, SYSTEM_ACTOR, T0, {
        onlyIfNoUsers: true,
      }),
    ).rejects.toMatchObject({ code: 'SETUP_DONE', status: 409 });
  });
});
