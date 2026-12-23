import { describe, expect, it } from 'vitest';
import { inlinePackageRunner, type PackageTaskRunner } from '../src/backups/backup-service.ts';
import { BackupScheduler } from '../src/backups/backup-scheduler.ts';
import { setupBackups } from './helpers/backup-setup.ts';

function setup(runTask?: PackageTaskRunner) {
  const backups = setupBackups(runTask ? { runTask } : {});
  const messages: string[] = [];
  const scheduler = new BackupScheduler({
    service: backups.service,
    now: () => new Date(backups.clock.time),
    log: {
      info: (message) => messages.push(`info: ${message}`),
      error: (message) => messages.push(`erro: ${message}`),
    },
  });
  const setTime = (iso: string): void => {
    backups.clock.time = new Date(iso);
  };
  return { ...backups, scheduler, messages, setTime };
}

describe('backup automático às 03:00 e 15:00', () => {
  it('instalação sem nenhum backup: faz um logo ao iniciar', async () => {
    const { scheduler, service, setTime } = setup();
    setTime('2026-12-18T13:00:00Z'); // 10:00 na loja
    expect(await scheduler.tick()).toBe('created');
    expect(await scheduler.tick()).toBe('not-due');
    expect(service.listBackups('auto')).toHaveLength(1);
  });

  it('faz um backup em cada horário, e só um', async () => {
    const { scheduler, service, setTime } = setup();
    setTime('2026-12-18T10:00:00Z'); // 07:00
    await scheduler.tick();
    setTime('2026-12-18T17:59:00Z'); // 14:59
    expect(await scheduler.tick()).toBe('not-due');
    setTime('2026-12-18T18:00:00Z'); // 15:00
    expect(await scheduler.tick()).toBe('created');
    setTime('2026-12-18T18:01:00Z');
    expect(await scheduler.tick()).toBe('not-due');
    setTime('2026-12-19T06:00:30Z'); // 03:00 do dia seguinte
    expect(await scheduler.tick()).toBe('created');
    expect(service.listBackups('auto')).toHaveLength(3);
  });

  it('servidor desligado no horário: faz o backup ao ligar, uma vez só', async () => {
    const { scheduler, service, setTime } = setup();
    setTime('2026-12-17T18:00:00Z'); // 15:00 de ontem
    await scheduler.tick();
    // O PC ficou desligado de 23:00 até 09:00: perdeu o das 03:00.
    setTime('2026-12-18T12:00:00Z');
    expect(await scheduler.tick()).toBe('created');
    expect(await scheduler.tick()).toBe('not-due');
    expect(service.listBackups('auto')).toHaveLength(2);
  });

  it('falhou: registra o erro e tenta de novo depois de 10 minutos', async () => {
    let failures = 1;
    const flaky: PackageTaskRunner = (request) => {
      if (failures > 0) {
        failures -= 1;
        return Promise.reject(new Error('disco cheio (simulado)'));
      }
      return inlinePackageRunner(request);
    };
    const { scheduler, messages, setTime, service } = setup(flaky);
    setTime('2026-12-18T10:00:00Z');
    expect(await scheduler.tick()).toBe('failed');
    expect(scheduler.lastError).toMatch(/disco cheio/);
    expect(messages.at(-1)).toMatch(/^erro: Backup automático falhou/);
    setTime('2026-12-18T10:05:00Z');
    expect(await scheduler.tick()).toBe('waiting-retry');
    setTime('2026-12-18T10:10:00Z');
    expect(await scheduler.tick()).toBe('created');
    expect(scheduler.lastError).toBeNull();
    expect(service.listBackups('auto')).toHaveLength(1);
  });

  it('não começa enquanto outra operação de backup está em andamento', async () => {
    const { scheduler, service, setTime } = setup();
    setTime('2026-12-18T10:00:00Z');
    const manual = service.createBackup('manual');
    expect(await scheduler.tick()).toBe('busy');
    await manual;
    expect(await scheduler.tick()).toBe('created');
  });
});

describe('relógio do PC fora de hora', () => {
  it('backup com data no futuro (relógio adiantado e corrigido) não para o automático', async () => {
    const { scheduler, service, setTime, messages } = setup();
    setTime('2027-06-01T13:00:00Z'); // alguém adiantou o relógio para 2027
    expect(await scheduler.tick()).toBe('created');
    setTime('2026-12-18T13:00:00Z'); // relógio corrigido
    expect(service.clockProblem()).toMatch(/fora de hora/);
    expect(await scheduler.tick()).toBe('created');
    expect(await scheduler.tick()).toBe('not-due');
    expect(messages.filter((m) => m.startsWith('erro'))).toEqual([]);
  });

  it('relógio atrasado com a pasta cheia: o backup novo não é apagado pela rotação', async () => {
    const { service, setTime } = setup();
    for (let i = 0; i < 10; i += 1) {
      setTime(`2026-12-${String(10 + i)}T13:00:00Z`);
      await service.createBackup('manual');
    }
    setTime('2009-01-01T13:00:00Z'); // bateria da BIOS esgotada
    const entry = await service.createBackup('manual');
    const kept = service.listBackups('manual').map((item) => item.fileName);
    expect(kept).toHaveLength(10);
    expect(kept).toContain(entry.fileName);
    // Sai o mais antigo dos "do futuro" (criado antes, de verdade), não o recém-criado.
    expect(kept.some((name) => name.includes('2026-12-10'))).toBe(false);
  });
});

describe('relógio acertado depois de uma falha', () => {
  it('falhou com o relógio adiantado: tenta de novo assim que ele é acertado', async () => {
    let failures = 1;
    const { scheduler, service, setTime } = setup((request) => {
      failures -= 1;
      return failures >= 0
        ? Promise.reject(new Error('pasta indisponível (simulado)'))
        : inlinePackageRunner(request);
    });
    setTime('2027-12-18T18:00:00Z'); // um ano adiantado
    expect(await scheduler.tick()).toBe('failed');
    setTime('2026-12-18T18:00:00Z');
    // Antes, "esperando 10 minutos" contados do ano que vem.
    expect(await scheduler.tick()).toBe('created');
    expect(service.listBackups('auto')).toHaveLength(1);
  });
});

describe('erro inesperado no agendador', () => {
  it('erro ao listar os backups vira falha registrada, não derruba o servidor', async () => {
    const { scheduler, service, messages } = setup();
    service.lastBackupAt = () => {
      throw new Error('EPERM: operation not permitted, scandir');
    };
    expect(await scheduler.tick()).toBe('failed');
    expect(scheduler.lastError).toMatch(/EPERM/);
    expect(messages.at(-1)).toMatch(/^erro: .*EPERM/);
  });
});
