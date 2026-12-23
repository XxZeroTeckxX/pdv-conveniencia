import { describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from '../src/auth/sessions.ts';
import { auditActions } from './helpers/app-db.ts';
import { addUser, loginAs, startAuthApp, withSession } from './helpers/auth-app.ts';

const LAN = '192.168.10.20';

describe('primeiro acesso', () => {
  it('sem usuários, só o próprio PC servidor cria o administrador; depois, não cria mais', async () => {
    const ctx = await startAuthApp();
    const fromServer = await ctx.app.inject({ method: 'GET', url: '/api/session' });
    expect(fromServer.json()).toEqual({
      user: null,
      setup: { needed: true, allowedHere: true },
      singleUser: false,
    });
    const fromCaixa = await ctx.app.inject({
      method: 'GET',
      url: '/api/session',
      remoteAddress: LAN,
    });
    expect(fromCaixa.json()).toMatchObject({ setup: { needed: true, allowedHere: false } });

    const denied = await ctx.app.inject({
      method: 'POST',
      url: '/api/setup',
      remoteAddress: LAN,
      payload: { name: 'Intruso', pin: '0000' },
    });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: { code: 'SETUP_ONLY_ON_SERVER' } });

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/setup',
      payload: { name: 'Caio', pin: '1111' },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toEqual({ user: { id: 1, name: 'Caio', role: 'admin' } });
    const cookie = created.cookies.find((c) => c.name === SESSION_COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict', path: '/' });

    const again = await ctx.app.inject({
      method: 'POST',
      url: '/api/setup',
      payload: { name: 'Outro', pin: '2222' },
    });
    expect(again.statusCode).toBe(409);
    const session = await ctx.app.inject({
      method: 'GET',
      url: '/api/session',
      ...withSession(cookie?.value ?? ''),
    });
    expect(session.json()).toEqual({
      user: { id: 1, name: 'Caio', role: 'admin' },
      setup: { needed: false, allowedHere: false },
      // Só o administrador do primeiro acesso: usuário único.
      singleUser: true,
    });
  });
});

describe('login, saída e troca rápida', () => {
  it('lista os ativos para a tela de login; PIN certo entra, sair encerra a sessão', async () => {
    const ctx = await startAuthApp();
    const admin = await addUser(ctx, 'Caio', 'admin', '1111');
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const list = await ctx.app.inject({ method: 'GET', url: '/api/session/users' });
    expect(list.json()).toEqual({
      users: [
        { id: ana, name: 'Ana' },
        { id: admin, name: 'Caio' },
      ],
    });

    const wrong = await ctx.app.inject({
      method: 'POST',
      url: '/api/session/login',
      payload: { userId: ana, pin: '9999' },
    });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({
      error: { code: 'PIN_WRONG', message: 'PIN errado. Restam 4 tentativas.' },
    });

    const token = await loginAs(ctx, ana, '1234');
    const me = await ctx.app.inject({ method: 'GET', url: '/api/session', ...withSession(token) });
    expect(me.json()).toMatchObject({ user: { id: ana, name: 'Ana', role: 'owner' } });

    const logout = await ctx.app.inject({
      method: 'POST',
      url: '/api/session/logout',
      ...withSession(token),
    });
    expect(logout.statusCode).toBe(200);
    expect(logout.cookies.find((c) => c.name === SESSION_COOKIE)?.value).toBe('');
    const after = await ctx.app.inject({
      method: 'GET',
      url: '/api/session',
      ...withSession(token),
    });
    expect(after.json()).toMatchObject({ user: null });
    expect(auditActions(ctx.database.current)).toEqual([
      'user_created',
      'user_created',
      'login_failed',
      'login',
      'logout',
    ]);
  });

  it('troca rápida: entrar com outro usuário encerra a sessão anterior deste PC', async () => {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const bia = await addUser(ctx, 'Bia', 'owner', '5678');
    const first = await loginAs(ctx, ana, '1234');
    const switched = await ctx.app.inject({
      method: 'POST',
      url: '/api/session/login',
      payload: { userId: bia, pin: '5678' },
      ...withSession(first),
    });
    expect(switched.json()).toEqual({ user: { id: bia, name: 'Bia', role: 'owner' } });
    const old = await ctx.app.inject({ method: 'GET', url: '/api/session', ...withSession(first) });
    expect(old.json()).toMatchObject({ user: null });
  });

  it('5 PINs errados bloqueiam por 30 s (429)', async () => {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const attempt = (pin: string) =>
      ctx.app.inject({ method: 'POST', url: '/api/session/login', payload: { userId: ana, pin } });
    for (let i = 0; i < 4; i += 1) expect((await attempt('0000')).statusCode).toBe(401);
    expect((await attempt('0000')).statusCode).toBe(429);
    expect((await attempt('1234')).statusCode).toBe(429);
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 30_000);
    expect((await attempt('1234')).statusCode).toBe(200);
  });

  it('PINs em paralelo não passam do bloqueio: o certo no meio não entra', async () => {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const attempt = (pin: string) =>
      ctx.app.inject({ method: 'POST', url: '/api/session/login', payload: { userId: ana, pin } });
    // 19 PINs errados e o certo no fim, todos ao mesmo tempo.
    const pins = [...Array.from({ length: 19 }, (_, i) => String(i).padStart(4, '0')), '1234'];
    const responses = await Promise.all(pins.map(attempt));
    expect(responses.at(-1)?.statusCode).not.toBe(200);
    expect(responses.filter((response) => response.statusCode === 200)).toHaveLength(0);
    // No máximo 5 PINs conferidos de verdade: os outros são recusados antes.
    expect(
      auditActions(ctx.database.current).filter((a) => a === 'login_failed').length,
    ).toBeLessThanOrEqual(5);
  });

  it('cada novo bloqueio dura o dobro: 30 s, depois 1 min', async () => {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const attempt = (pin: string) =>
      ctx.app.inject({ method: 'POST', url: '/api/session/login', payload: { userId: ana, pin } });
    for (let i = 0; i < 5; i += 1) await attempt('0000');
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 30_000);
    for (let i = 0; i < 5; i += 1) await attempt('0000');
    // O segundo bloqueio dura 1 min: com 30 s, ainda não entra.
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 30_000);
    expect((await attempt('1234')).statusCode).toBe(429);
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 30_000);
    expect((await attempt('1234')).statusCode).toBe(200);
  });

  it('erros vindos de outro aparelho não trancam o caixa', async () => {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const attempt = (pin: string, remoteAddress: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/session/login',
        remoteAddress,
        payload: { userId: ana, pin },
      });
    for (let i = 0; i < 5; i += 1) await attempt('0000', '192.168.10.77');
    expect((await attempt('1234', '192.168.10.77')).statusCode).toBe(429);
    expect((await attempt('1234', '192.168.10.20')).statusCode).toBe(200);
  });

  it('a sessão sobrevive a um reinício do servidor (fica no banco)', async () => {
    const first = await startAuthApp();
    const ana = await addUser(first, 'Ana', 'owner', '1234');
    const token = await loginAs(first, ana, '1234');
    await first.app.close();
    first.database.close();

    const second = await startAuthApp({ dataDir: first.dataDir });
    const me = await second.app.inject({
      method: 'GET',
      url: '/api/session',
      ...withSession(token),
    });
    expect(me.json()).toMatchObject({ user: { name: 'Ana' } });
  });

  it('o uso renova o cookie (mais 12 horas)', async () => {
    const ctx = await startAuthApp();
    await addUser(ctx, 'Caio', 'admin', '1111');
    const token = await loginAs(ctx, 1, '1111');
    ctx.clock.time = new Date(ctx.clock.time.getTime() + 5 * 60_000);
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/users',
      ...withSession(token),
    });
    expect(response.cookies.find((c) => c.name === SESSION_COOKIE)).toMatchObject({
      value: token,
      maxAge: 12 * 60 * 60,
    });
  });
});

describe('permissão por papel', () => {
  it('sem login: 401; dono na área do administrador: 403; administrador: 200', async () => {
    const ctx = await startAuthApp();
    await addUser(ctx, 'Caio', 'admin', '1111');
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const admin = await loginAs(ctx, 1, '1111');
    const owner = await loginAs(ctx, ana, '1234');

    const anonymous = await ctx.app.inject({ method: 'GET', url: '/api/users' });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json()).toEqual({
      error: { code: 'NOT_LOGGED_IN', message: 'Entre com seu usuário e PIN.' },
    });
    const forbidden = await ctx.app.inject({
      method: 'GET',
      url: '/api/users',
      ...withSession(owner),
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toEqual({
      error: { code: 'FORBIDDEN', message: 'Só o administrador pode fazer isso.' },
    });
    const allowed = await ctx.app.inject({
      method: 'GET',
      url: '/api/users',
      ...withSession(admin),
    });
    expect(allowed.statusCode).toBe(200);
  });

  it('rota da API sem marca de acesso é só do administrador', async () => {
    const ctx = await startAuthApp();
    ctx.app.get('/api/teste-sem-marca', () => ({ ok: true }));
    await addUser(ctx, 'Caio', 'admin', '1111');
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const owner = await loginAs(ctx, ana, '1234');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/teste-sem-marca',
      ...withSession(owner),
    });
    expect(response.statusCode).toBe(403);
  });

  it('JSON malformado e campo errado respondem 400 em português', async () => {
    const ctx = await startAuthApp();
    const broken = await ctx.app.inject({
      method: 'POST',
      url: '/api/session/login',
      headers: { 'content-type': 'application/json' },
      payload: '{quebrado',
    });
    expect(broken.statusCode).toBe(400);
    expect(broken.json()).toEqual({
      error: { code: 'BAD_REQUEST', message: 'Requisição inválida.' },
    });
    const invalid = await ctx.app.inject({
      method: 'POST',
      url: '/api/session/login',
      payload: { userId: 'Ana', pin: '1234' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ error: { code: 'VALIDATION' } });
  });
});

describe('tela Usuários e troca do próprio PIN', () => {
  it('o administrador cria, altera, redefine PIN e desativa; o dono troca o próprio PIN', async () => {
    const ctx = await startAuthApp();
    await addUser(ctx, 'Caio', 'admin', '1111');
    const admin = await loginAs(ctx, 1, '1111');
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/users',
      payload: { name: 'Ana', role: 'owner', pin: '1234' },
      ...withSession(admin),
    });
    expect(created.json()).toMatchObject({ user: { name: 'Ana', role: 'owner', active: true } });
    // O hash do PIN nunca sai na resposta.
    expect(created.json<{ user: object }>().user).not.toHaveProperty('pinHash');
    const ana = created.json<{ user: { id: number } }>().user.id;

    const renamed = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/users/${String(ana)}`,
      payload: { name: 'Ana Maria' },
      ...withSession(admin),
    });
    expect(renamed.json()).toMatchObject({ user: { name: 'Ana Maria' } });
    expect(renamed.json<{ user: object }>().user).not.toHaveProperty('pinHash');

    const reset = await ctx.app.inject({
      method: 'POST',
      url: `/api/users/${String(ana)}/pin`,
      payload: { pin: '4321' },
      ...withSession(admin),
    });
    expect(reset.statusCode).toBe(200);

    const owner = await loginAs(ctx, ana, '4321');
    const changed = await ctx.app.inject({
      method: 'POST',
      url: '/api/me/pin',
      payload: { currentPin: '4321', newPin: '2468' },
      ...withSession(owner),
    });
    expect(changed.statusCode).toBe(200);
    await loginAs(ctx, ana, '2468');

    const selfOff = await ctx.app.inject({
      method: 'PATCH',
      url: '/api/users/1',
      payload: { active: false },
      ...withSession(admin),
    });
    expect(selfOff.statusCode).toBe(400);
    expect(selfOff.json()).toMatchObject({ error: { code: 'CANNOT_DEACTIVATE_SELF' } });

    const unknownField = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/users/${String(ana)}`,
      payload: { pinHash: 'x' },
      ...withSession(admin),
    });
    expect(unknownField.statusCode).toBe(400);
  });
});

describe('troca do próprio PIN com o bloqueio do login', () => {
  it('PIN atual errado conta no bloqueio e fica no registro', async () => {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const owner = withSession(await loginAs(ctx, ana, '1234'));
    const change = (currentPin: string) =>
      ctx.app.inject({
        method: 'POST',
        url: '/api/me/pin',
        payload: { currentPin, newPin: '2468' },
        ...owner,
      });
    for (let i = 0; i < 5; i += 1) expect((await change('0000')).statusCode).not.toBe(200);
    // Bloqueado: nem o PIN certo serve agora.
    expect((await change('1234')).statusCode).toBe(429);
    expect(
      auditActions(ctx.database.current).filter((a) => a === 'pin_change_failed'),
    ).toHaveLength(5);
  });
});

describe('troca do próprio PIN: o que não é erro de quem adivinha', () => {
  async function pinChange() {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const owner = withSession(await loginAs(ctx, ana, '1234'));
    const change = async (currentPin: string, newPin: string) => {
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/me/pin',
        payload: { currentPin, newPin },
        ...owner,
      });
      return response.json<{ error?: { code: string; message: string } }>().error;
    };
    return { ctx, change };
  }

  it('PIN atual por preencher e PIN novo igual ao atual: recusados sem contar para o bloqueio', async () => {
    const { ctx, change } = await pinChange();
    for (let i = 0; i < 6; i += 1) {
      expect(await change('', '2468')).toEqual({
        code: 'PIN_INVALID',
        message: 'Digite o PIN atual, com 4 números.',
      });
    }
    expect(await change('1234', '1234')).toEqual({
      code: 'PIN_UNCHANGED',
      message: 'O PIN novo está igual ao atual. Escolha outro.',
    });
    expect(auditActions(ctx.database.current)).not.toContain('pin_change_failed');
    expect(await change('1234', '2468')).toBeUndefined();
  });

  it('o erro que bloqueia diz quanto esperar', async () => {
    const { change } = await pinChange();
    for (let i = 0; i < 4; i += 1) await change('0000', '2468');
    expect((await change('0000', '2468'))?.message).toBe(
      'O PIN atual está errado. Foram muitos erros: tente de novo em 30 s.',
    );
  });
});

describe('sessão sem uso', () => {
  const minutes = (ctx: { clock: { time: Date } }, n: number): void => {
    ctx.clock.time = new Date(ctx.clock.time.getTime() + n * 60_000);
  };

  it('com outro usuário ativo, o administrador sai depois de 30 min sem uso', async () => {
    const ctx = await startAuthApp();
    await addUser(ctx, 'Caio', 'admin', '1111');
    // Com um usuário só, valem 12 horas: os 30 min protegem de quem vem depois.
    await addUser(ctx, 'Ana', 'owner', '1234');
    const admin = withSession(await loginAs(ctx, 1, '1111'));
    minutes(ctx, 29);
    const used = await ctx.app.inject({ method: 'GET', url: '/api/session', ...admin });
    expect(used.json()).toMatchObject({ user: { name: 'Caio' } });
    minutes(ctx, 31);
    const idle = await ctx.app.inject({ method: 'GET', url: '/api/session', ...admin });
    expect(idle.json()).toMatchObject({ user: null });
  });

  it('usuário único: o administrador fica as mesmas 12 h dos donos', async () => {
    const ctx = await startAuthApp();
    const caio = await addUser(ctx, 'Caio', 'admin', '1111');
    const admin = withSession(await loginAs(ctx, caio, '1111'));
    minutes(ctx, 11 * 60 + 59);
    const used = await ctx.app.inject({ method: 'GET', url: '/api/session', ...admin });
    expect(used.json()).toMatchObject({ user: { name: 'Caio' }, singleUser: true });
    minutes(ctx, 12 * 60 + 1);
    const idle = await ctx.app.inject({ method: 'GET', url: '/api/session', ...admin });
    expect(idle.json()).toMatchObject({ user: null });
  });

  it('usuário único é exatamente um usuário ativo', async () => {
    const ctx = await startAuthApp();
    const singleUser = async (session: object = {}): Promise<unknown> =>
      (await ctx.app.inject({ method: 'GET', url: '/api/session', ...session })).json<{
        singleUser: boolean;
      }>().singleUser;
    // Sem ninguém cadastrado ainda (primeiro acesso), não é usuário único.
    expect(await singleUser()).toBe(false);
    const caio = await addUser(ctx, 'Caio', 'admin', '1111');
    const admin = withSession(await loginAs(ctx, caio, '1111'));
    expect(await singleUser(admin)).toBe(true);
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    expect(await singleUser(admin)).toBe(false);
    // Desativada, a Ana não conta: volta o usuário único, e a sessão dele, as 12 horas.
    const off = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/users/${String(ana)}`,
      payload: { active: false },
      ...admin,
    });
    expect(off.statusCode).toBe(200);
    expect(await singleUser(admin)).toBe(true);
    minutes(ctx, 31);
    expect(await singleUser(admin)).toBe(true);
    const still = await ctx.app.inject({ method: 'GET', url: '/api/session', ...admin });
    expect(still.json()).toMatchObject({ user: { name: 'Caio' } });
  });

  it('consulta automática da tela não conta como uso', async () => {
    const ctx = await startAuthApp();
    const ana = await addUser(ctx, 'Ana', 'owner', '1234');
    const owner = withSession(await loginAs(ctx, ana, '1234'));
    minutes(ctx, 11 * 60 + 59);
    const poll = await ctx.app.inject({
      method: 'GET',
      url: '/api/cash/status',
      headers: { 'x-pdv-background': '1' },
      ...owner,
    });
    expect(poll.statusCode).toBe(200);
    minutes(ctx, 2);
    const later = await ctx.app.inject({ method: 'GET', url: '/api/session', ...owner });
    expect(later.json()).toMatchObject({ user: null });
  });
});
