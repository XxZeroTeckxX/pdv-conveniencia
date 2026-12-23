import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appendHistory,
  currentVersion,
  installationPaths,
  readHistory,
  switchCurrent,
  type UpdateRecord,
} from '../src/deploy/installation.ts';
import { writeChecksums } from '../src/deploy/package-files.ts';
import {
  installFiles,
  revert,
  update,
  type CliResult,
  type DeployLocations,
  type UpdateEnvironment,
} from '../src/deploy/updater.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';

/** Pacote de release de mentira, com SHA256SUMS de verdade. */
function makePackage(version: string, serviceExe = `serviço ${version}`): string {
  const dir = makeTempDir();
  writeFiles(join(dir, 'node'), { 'node.exe': 'node de mentira' });
  writeFiles(join(dir, 'app', 'server'), { 'main.mjs': `// servidor ${version}` });
  writeFiles(join(dir, 'servico'), { 'PDVConveniencia.exe': serviceExe });
  writeFileSync(
    join(dir, 'pacote.json'),
    JSON.stringify({
      produto: 'pdv-conveniencia-servidor',
      versao: version,
      node: '26.13.0',
      geradoEm: '2026-12-18T21:00:00.000Z',
    }),
  );
  writeChecksums(dir);
  return dir;
}

function locations(): DeployLocations {
  return { installRoot: join(makeTempDir(), 'PDV'), dataDir: join(makeTempDir(), 'dados') };
}

interface FakeOptions {
  healthy?: (version: string) => boolean;
  backupFails?: boolean;
  /** Chamado a cada espera pela saúde (ex.: simular a rotação apagando backups). */
  duringHealth?: (version: string) => void;
  /** Iniciar o serviço dá erro enquanto `current` aponta para esta versão. */
  startFailsOn?: string;
  restoreFails?: boolean;
  verifyFails?: boolean;
}

/** Pasta onde a linha de comando de mentira grava os backups pré-atualização. */
function rotationDir(where: DeployLocations): string {
  return join(where.dataDir, 'backups', 'pre-update');
}

/** Serviço e linha de comando de mentira; a saúde depende de para onde `current` aponta. */
function fakeEnvironment(where: DeployLocations, options: FakeOptions = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const restored: string[] = [];
  const paths = installationPaths(where.installRoot);
  let backups = 0;
  const env: UpdateEnvironment = {
    stopService: () => {
      calls.push('parar');
      return Promise.resolve();
    },
    startService: () => {
      calls.push('iniciar');
      if (options.startFailsOn !== undefined && currentVersion(paths) === options.startFailsOn) {
        return Promise.reject(new Error('o serviço não iniciou (simulado)'));
      }
      return Promise.resolve();
    },
    waitForHealth: (version) => {
      calls.push(`saúde ${version}`);
      options.duringHealth?.(version);
      const answering = currentVersion(paths);
      return Promise.resolve(answering === version && (options.healthy?.(version) ?? true));
    },
    runCli: (versionDir, args): Promise<CliResult> => {
      const command = args[2] ?? '';
      calls.push(`cli ${basename(versionDir)} ${command}`);
      if (command === 'backup') {
        if (options.backupFails === true) {
          return Promise.resolve({ code: 1, stdout: '', stderr: 'Erro: disco cheio' });
        }
        backups += 1;
        mkdirSync(rotationDir(where), { recursive: true });
        const file = join(
          rotationDir(where),
          `pdv-backup_${String(backups)}_pre-update_${basename(versionDir)}.zip`,
        );
        writeFileSync(file, `backup feito pela ${basename(versionDir)}`);
        return Promise.resolve({ code: 0, stdout: `Backup criado: ${file}\n`, stderr: '' });
      }
      if (command === 'restore') {
        // Como a linha de comando real: arquivo que não existe não é restaurado.
        const file = args[args.indexOf('--arquivo') + 1] ?? '';
        restored.push(file);
        if (!existsSync(file)) {
          return Promise.resolve({ code: 1, stdout: '', stderr: `Erro: não achei ${file}` });
        }
        if (options.restoreFails === true) {
          return Promise.resolve({ code: 1, stdout: '', stderr: 'Erro: disco cheio (simulado)' });
        }
      }
      if (command === 'verify' && options.verifyFails === true) {
        return Promise.resolve({ code: 1, stdout: '', stderr: 'Erro: backup danificado' });
      }
      return Promise.resolve({ code: 0, stdout: 'Restaurado', stderr: '' });
    },
    log: (message) => logs.push(message),
    now: () => new Date('2026-12-18T21:00:00.000Z'),
  };
  return { env, calls, logs, paths, restored };
}

/** A cópia do backup da atualização fica fora da rotação. */
const KEPT_BACKUP =
  /[\\/]instalacao[\\/]backups-atualizacao[\\/]pdv-backup_\d+_pre-update_v0\.3\.0\.zip$/;

/**
 * Estado de uma atualização 0.3.0 → 0.4.0 interrompida (janela fechada, Ctrl+C) depois da
 * troca: `current` já na 0.4.0, histórico com o registro "em andamento" e o backup guardado.
 */
function interruptedUpdate(where: DeployLocations): string {
  const paths = installationPaths(where.installRoot);
  writeFiles(paths.versionDir('0.4.0'), { 'marca.txt': 'nova' });
  switchCurrent(paths, '0.4.0');
  const dir = join(where.dataDir, 'instalacao', 'backups-atualizacao');
  mkdirSync(dir, { recursive: true });
  const backup = join(dir, 'pdv-backup_1_pre-update_v0.3.0.zip');
  writeFileSync(backup, 'backup feito pela v0.3.0');
  appendHistory(where.dataDir, {
    at: '2026-12-18T20:00:00.000Z',
    action: 'atualizacao',
    from: '0.3.0',
    to: '0.4.0',
    status: 'em-andamento',
    backup,
    message: '',
  } as unknown as UpdateRecord);
  return backup;
}

function installed(version = '0.3.0') {
  const where = locations();
  installFiles(makePackage(version), where);
  return where;
}

describe('instalação dos arquivos', () => {
  it('cria versão, junção, serviço e config de produção; rodar de novo não estraga nada', () => {
    const where = locations();
    const first = installFiles(makePackage('0.3.0'), where);
    const paths = installationPaths(where.installRoot);

    expect(first).toMatchObject({ version: '0.3.0', createdConfig: true, alreadyInstalled: false });
    expect(currentVersion(paths)).toBe('0.3.0');
    expect(readFileSync(paths.serviceExe, 'utf8')).toBe('serviço 0.3.0');
    const config = JSON.parse(readFileSync(first.configFile, 'utf8')) as Record<string, unknown>;
    expect(config).toEqual({
      environment: 'production',
      host: '0.0.0.0',
      port: 8470,
      dataDir: where.dataDir,
      allowSeed: false,
    });

    writeFileSync(first.configFile, '{"meu": "ajuste"}');
    const second = installFiles(makePackage('0.3.0'), where);
    expect(second).toMatchObject({ createdConfig: false, alreadyInstalled: true });
    expect(readFileSync(first.configFile, 'utf8')).toBe('{"meu": "ajuste"}');
  });

  it('não instala por cima de outra versão ativa', () => {
    const where = installed('0.3.0');
    expect(() => installFiles(makePackage('0.4.0'), where)).toThrow(/use atualizar\.ps1/);
  });

  it('recusa pacote com arquivo alterado depois do SHA256SUMS', () => {
    const pkg = makePackage('0.3.0');
    writeFileSync(join(pkg, 'app', 'server', 'main.mjs'), '// adulterado');
    expect(() => installFiles(pkg, locations())).toThrow(/não confere com o SHA-256/);
  });
});

describe('atualização', () => {
  it('fluxo completo: backup pela versão antiga, troca, saúde da nova', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where);
    mkdirSync(paths.versionDir('0.1.0'), { recursive: true });
    mkdirSync(paths.versionDir('0.2.0'), { recursive: true });

    const outcome = await update(makePackage('0.4.0'), where, env);

    expect(outcome).toEqual({
      status: 'updated',
      from: '0.3.0',
      to: '0.4.0',
      backup: expect.stringMatching(KEPT_BACKUP) as unknown,
    });
    expect(existsSync(outcome.status === 'updated' ? outcome.backup : '')).toBe(true);
    expect(calls).toEqual(['parar', 'cli v0.3.0 backup', 'iniciar', 'saúde 0.4.0']);
    expect(currentVersion(paths)).toBe('0.4.0');
    expect(readFileSync(paths.serviceExe, 'utf8')).toBe('serviço 0.4.0');
    expect(readFileSync(`${paths.serviceExe}.anterior`, 'utf8')).toBe('serviço 0.3.0');
    // Fica a ativa e as duas anteriores mais novas.
    expect(existsSync(paths.versionDir('0.3.0'))).toBe(true);
    expect(existsSync(paths.versionDir('0.2.0'))).toBe(true);
    expect(existsSync(paths.versionDir('0.1.0'))).toBe(false);
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({ status: 'ok', to: '0.4.0' });
  });

  it('versão nova não responde: volta para a antiga e restaura o backup', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where, {
      healthy: (version) => version !== '0.4.0',
    });

    await expect(update(makePackage('0.4.0'), where, env)).rejects.toMatchObject({
      code: 'UPDATE_ROLLED_BACK',
      message: expect.stringContaining('voltou para a 0.3.0') as unknown,
    });

    expect(calls).toEqual([
      'parar',
      'cli v0.3.0 backup',
      'iniciar',
      'saúde 0.4.0',
      'parar',
      'cli v0.3.0 restore',
      'iniciar',
      'saúde 0.3.0',
    ]);
    expect(currentVersion(paths)).toBe('0.3.0');
    expect(readFileSync(paths.serviceExe, 'utf8')).toBe('serviço 0.3.0');
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({ status: 'revertida' });
  });

  it('a volta automática acha o backup mesmo que a rotação tenha apagado o original', async () => {
    const where = installed('0.3.0');
    const { env, restored } = fakeEnvironment(where, {
      healthy: (version) => version !== '0.4.0',
      // Enquanto a versão nova falha em ciclo, a rotação apaga os backups pré-atualização.
      duringHealth: (version) => {
        if (version !== '0.4.0') return;
        for (const name of readdirSync(rotationDir(where))) rmSync(join(rotationDir(where), name));
      },
    });

    const error = await update(makePackage('0.4.0'), where, env).catch((e: unknown) => e);

    expect(error).toMatchObject({ code: 'UPDATE_ROLLED_BACK' });
    expect((error as Error).message).not.toMatch(/ATENÇÃO/);
    expect(restored).toEqual([expect.stringMatching(KEPT_BACKUP)]);
  });

  it('guarda só as 2 cópias mais novas do backup de atualização', async () => {
    const where = installed('0.3.0');
    const { env } = fakeEnvironment(where);
    const keptDir = join(where.dataDir, 'instalacao', 'backups-atualizacao');
    mkdirSync(keptDir, { recursive: true });
    for (const name of ['pdv-backup_a.zip', 'pdv-backup_b.zip']) {
      writeFileSync(join(keptDir, name), 'antigo');
      utimesSync(join(keptDir, name), new Date('2026-01-01'), new Date('2026-01-01'));
    }
    writeFileSync(join(keptDir, 'pdv-backup_c.zip'), 'menos antigo');
    utimesSync(join(keptDir, 'pdv-backup_c.zip'), new Date('2026-06-01'), new Date('2026-06-01'));

    await update(makePackage('0.4.0'), where, env);

    const kept = readdirSync(keptDir);
    expect(kept).toHaveLength(2);
    expect(kept).toContain('pdv-backup_c.zip');
  });

  it('backup pré-atualização falhou: nada é trocado e a versão atual volta a rodar', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where, { backupFails: true });
    await expect(update(makePackage('0.4.0'), where, env)).rejects.toMatchObject({
      code: 'UPDATE_BACKUP_FAILED',
    });
    expect(calls).toEqual(['parar', 'cli v0.3.0 backup', 'iniciar']);
    expect(currentVersion(paths)).toBe('0.3.0');
  });

  it('banco vazio: não pede o backup, que criaria uma loja nova no lugar', async () => {
    const where = installed('0.3.0');
    writeFiles(join(where.dataDir, 'db'), { 'pdv.sqlite': '' });
    const { env, calls, paths } = fakeEnvironment(where);
    await expect(update(makePackage('0.4.0'), where, env)).rejects.toMatchObject({
      code: 'DATABASE_EMPTY',
    });
    expect(calls).toEqual(['parar', 'iniciar']);
    expect(currentVersion(paths)).toBe('0.3.0');
  });

  it('pacote corrompido é recusado antes de parar o serviço', async () => {
    const where = installed('0.3.0');
    const { env, calls } = fakeEnvironment(where);
    const pkg = makePackage('0.4.0');
    writeFileSync(join(pkg, 'node', 'node.exe'), 'trocado');
    await expect(update(pkg, where, env)).rejects.toMatchObject({ code: 'PACKAGE_INVALID' });
    expect(calls).toEqual([]);
  });

  it('mesma versão: não para nada, só garante o serviço rodando', async () => {
    const where = installed('0.3.0');
    const { env, calls } = fakeEnvironment(where);
    expect(await update(makePackage('0.3.0'), where, env)).toEqual({
      status: 'already-current',
      version: '0.3.0',
    });
    expect(calls).toEqual(['iniciar']);
  });

  it('pacote mais antigo que o instalado é recusado (para isso existe a reversão)', async () => {
    const where = installed('0.3.0');
    const { env } = fakeEnvironment(where);
    await expect(update(makePackage('0.2.0'), where, env)).rejects.toMatchObject({
      code: 'UPDATE_DOWNGRADE',
    });
  });

  it('erro ao iniciar a versão nova também volta tudo e fica no histórico', async () => {
    const where = installed('0.3.0');
    const { env, paths, restored } = fakeEnvironment(where, { startFailsOn: '0.4.0' });

    await expect(update(makePackage('0.4.0'), where, env)).rejects.toMatchObject({
      code: 'UPDATE_ROLLED_BACK',
      message: expect.stringContaining('o serviço não iniciou (simulado)') as unknown,
    });

    expect(currentVersion(paths)).toBe('0.3.0');
    expect(restored).toEqual([expect.stringMatching(KEPT_BACKUP)]);
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({
      action: 'atualizacao',
      status: 'revertida',
    });
  });

  it('atualização interrompida depois da troca: rodar de novo confere e conclui', async () => {
    const where = installed('0.3.0');
    const backup = interruptedUpdate(where);
    const { env, calls, paths } = fakeEnvironment(where);

    expect(await update(makePackage('0.4.0'), where, env)).toEqual({
      status: 'updated',
      from: '0.3.0',
      to: '0.4.0',
      backup,
    });
    expect(calls).toEqual(['iniciar', 'saúde 0.4.0']);
    expect(currentVersion(paths)).toBe('0.4.0');
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({ status: 'ok', to: '0.4.0' });
  });

  it('sem instalação, manda usar o instalador', async () => {
    const where = locations();
    const { env } = fakeEnvironment(where);
    await expect(update(makePackage('0.4.0'), where, env)).rejects.toMatchObject({
      code: 'NOT_INSTALLED',
    });
  });
});

describe('reversão manual', () => {
  it('exige confirmação; confirmada, volta a versão e restaura o backup pré-atualização', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where);
    await update(makePackage('0.4.0'), where, env);
    calls.length = 0;

    await expect(revert(where, env, false)).rejects.toMatchObject({
      code: 'REVERT_NOT_CONFIRMED',
    });
    expect(calls).toEqual([]);

    expect(await revert(where, env, true)).toEqual({
      from: '0.4.0',
      to: '0.3.0',
      backup: expect.stringMatching(KEPT_BACKUP) as unknown,
    });
    expect(calls).toEqual([
      'cli v0.3.0 verify',
      'parar',
      'cli v0.3.0 restore',
      'iniciar',
      'saúde 0.3.0',
    ]);
    expect(currentVersion(paths)).toBe('0.3.0');
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({ action: 'reversao', status: 'ok' });

    // Não dá para reverter duas vezes a mesma atualização.
    await expect(revert(where, env, true)).rejects.toMatchObject({ code: 'REVERT_UNAVAILABLE' });
  });
});

describe('reversão manual: casos de falha', () => {
  it('backup de antes da atualização sumiu: recusa sem parar nem trocar nada', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where);
    const outcome = await update(makePackage('0.4.0'), where, env);
    rmSync(outcome.status === 'updated' ? outcome.backup : '');
    calls.length = 0;

    await expect(revert(where, env, true)).rejects.toMatchObject({
      code: 'REVERT_UNAVAILABLE',
      message: expect.stringContaining('não existe mais') as unknown,
    });
    expect(calls).toEqual([]);
    expect(currentVersion(paths)).toBe('0.4.0');
  });

  it('backup que não passa na verificação: recusa sem parar o serviço', async () => {
    const where = installed('0.3.0');
    const { env, paths } = fakeEnvironment(where);
    await update(makePackage('0.4.0'), where, env);
    const failing = fakeEnvironment(where, { verifyFails: true });

    await expect(revert(where, failing.env, true)).rejects.toMatchObject({
      code: 'REVERT_UNAVAILABLE',
    });
    expect(failing.calls).toEqual(['cli v0.3.0 verify']);
    expect(currentVersion(paths)).toBe('0.4.0');
  });

  it('restauração falhou: continua na versão nova, rodando, e registra a falha', async () => {
    const where = installed('0.3.0');
    const { env, paths } = fakeEnvironment(where);
    await update(makePackage('0.4.0'), where, env);
    const failing = fakeEnvironment(where, { restoreFails: true });

    await expect(revert(where, failing.env, true)).rejects.toMatchObject({
      code: 'REVERT_FAILED',
      message: expect.stringContaining('continua na versão 0.4.0') as unknown,
    });
    expect(failing.calls).toEqual(['cli v0.3.0 verify', 'parar', 'cli v0.3.0 restore', 'iniciar']);
    expect(currentVersion(paths)).toBe('0.4.0');
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({
      action: 'reversao',
      status: 'falhou',
    });
  });

  it('o serviço não inicia depois de voltar: diz como ficou e registra', async () => {
    const where = installed('0.3.0');
    const { env, paths } = fakeEnvironment(where);
    await update(makePackage('0.4.0'), where, env);
    const failing = fakeEnvironment(where, { startFailsOn: '0.3.0' });

    const expected = {
      message: expect.stringMatching(
        /na versão 0\.3\.0, com os dados de antes .*está parado.*services\.msc/,
      ) as unknown,
    };
    await expect(revert(where, failing.env, true)).rejects.toMatchObject({
      code: 'REVERT_FAILED',
      ...expected,
    });
    expect(currentVersion(paths)).toBe('0.3.0');
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({
      action: 'reversao',
      status: 'falhou',
      ...expected,
    });
  });

  it('não consegue trocar a versão: o serviço volta, e dá para rodar de novo', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where);
    await update(makePackage('0.4.0'), where, env);
    // A pasta da versão antiga some entre a restauração e a troca (antivírus, alguém apagou).
    const real = env.runCli.bind(env);
    env.runCli = async (dir, args) => {
      const result = await real(dir, args);
      if (args.includes('restore')) rmSync(paths.versionDir('0.3.0'), { recursive: true });
      return result;
    };
    calls.length = 0;

    await expect(revert(where, env, true)).rejects.toMatchObject({
      code: 'REVERT_FAILED',
      message: expect.stringContaining('rode a reversão de novo') as unknown,
    });
    expect(calls.at(-1)).toBe('iniciar');
    expect(currentVersion(paths)).toBe('0.4.0');
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({ status: 'falhou' });
  });

  it('erro ao parar o serviço: ele é iniciado de novo, com tudo como estava', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where);
    await update(makePackage('0.4.0'), where, env);
    env.stopService = () => {
      calls.push('parar');
      return Promise.reject(new Error('Stop-Service: tempo esgotado (simulado)'));
    };
    calls.length = 0;
    await expect(revert(where, env, true)).rejects.toMatchObject({
      code: 'REVERT_FAILED',
      message: expect.stringContaining('continua na versão 0.4.0') as unknown,
    });
    expect(calls).toEqual(['cli v0.3.0 verify', 'parar', 'iniciar']);
    expect(currentVersion(paths)).toBe('0.4.0');
  });

  it('atualização interrompida no meio também pode ser revertida', async () => {
    const where = installed('0.3.0');
    interruptedUpdate(where);
    const { env, paths } = fakeEnvironment(where);

    expect(await revert(where, env, true)).toMatchObject({ from: '0.4.0', to: '0.3.0' });
    expect(currentVersion(paths)).toBe('0.3.0');
  });
});

describe('junção current', () => {
  it('trocar a versão ativa nunca apaga o conteúdo da versão anterior', () => {
    const where = installed('0.3.0');
    const paths = installationPaths(where.installRoot);
    writeFiles(paths.versionDir('0.4.0'), { 'marca.txt': 'nova' });
    switchCurrent(paths, '0.4.0');
    switchCurrent(paths, '0.3.0');
    switchCurrent(paths, '0.4.0');
    expect(existsSync(join(paths.versionDir('0.3.0'), 'app', 'server', 'main.mjs'))).toBe(true);
    expect(readFileSync(join(paths.current, 'marca.txt'), 'utf8')).toBe('nova');
  });
});

describe('casos de borda', () => {
  it('a limpeza de versões nunca apaga a versão para onde o reverter voltaria', async () => {
    const where = installed('1.0.0');
    const { env, paths } = fakeEnvironment(where, {
      healthy: (version) => version === '1.0.0' || version === '1.0.3',
    });
    // Duas atualizações que voltaram sozinhas deixam a 1.0.1 e a 1.0.2 na pasta.
    await expect(update(makePackage('1.0.1'), where, env)).rejects.toMatchObject({
      code: 'UPDATE_ROLLED_BACK',
    });
    await expect(update(makePackage('1.0.2'), where, env)).rejects.toMatchObject({
      code: 'UPDATE_ROLLED_BACK',
    });
    await update(makePackage('1.0.3'), where, env);
    expect(currentVersion(paths)).toBe('1.0.3');
    expect(existsSync(paths.versionDir('1.0.0'))).toBe(true);
    await expect(revert(where, env, true)).resolves.toMatchObject({ to: '1.0.0' });
    expect(currentVersion(paths)).toBe('1.0.0');
  });

  it('erro ao parar o serviço: tenta iniciar de novo antes de desistir', async () => {
    const where = installed('0.3.0');
    const { env, calls, paths } = fakeEnvironment(where);
    env.stopService = () => {
      calls.push('parar');
      return Promise.reject(new Error('Stop-Service: tempo esgotado (simulado)'));
    };
    await expect(update(makePackage('0.4.0'), where, env)).rejects.toThrow(/tempo esgotado/);
    expect(calls).toEqual(['parar', 'iniciar']);
    expect(currentVersion(paths)).toBe('0.3.0');
  });

  it('histórico com linha cortada por queda de energia não trava atualizar nem reverter', async () => {
    const where = installed('0.3.0');
    const { env, paths } = fakeEnvironment(where);
    await update(makePackage('0.4.0'), where, env);
    const file = join(where.dataDir, 'instalacao', 'historico-atualizacoes.jsonl');
    writeFileSync(file, `${readFileSync(file, 'utf8')}{"at":"2026-12-18T22:00\u0000\u0000\u0000`);
    expect(readHistory(where.dataDir).at(-1)).toMatchObject({ status: 'ok', to: '0.4.0' });
    await expect(revert(where, env, true)).resolves.toMatchObject({ to: '0.3.0' });
    expect(currentVersion(paths)).toBe('0.3.0');
  });
});
