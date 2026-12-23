// Sobe o servidor de verdade, como processo, para conferir a ligação de tudo: leitura do
// --config, trava da pasta, banco, migrações, backup automático ao iniciar e porta.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SERVER_MAIN,
  startServerProcess,
  waitFor,
  writeTestConfig,
} from './helpers/server-process.ts';
import { makeTempDir, writeFiles } from './helpers/temp-dir.ts';

describe('processo do servidor', () => {
  it('sobe, responde /api/health, faz o backup automático pendente e encerra limpo', async () => {
    const dir = makeTempDir();
    const autoDir = join(dir, 'dados', 'backups', 'auto');
    const server = await startServerProcess(writeTestConfig(dir));
    try {
      const response = await fetch(`${server.url}/api/health`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: 'ok', environment: 'test' });

      // Instalação nova, sem nenhum backup: o agendador faz um logo ao iniciar.
      await waitFor(
        () => existsSync(autoDir) && readdirSync(autoDir).some((f) => f.endsWith('.zip')),
      );
      expect(existsSync(join(dir, 'dados', 'pdv.lock'))).toBe(true);
    } finally {
      await server.stop();
    }
  });

  it('não sobe um segundo servidor na mesma pasta de dados', async () => {
    const dir = makeTempDir();
    const configFile = writeTestConfig(dir);
    const server = await startServerProcess(configFile);
    try {
      const second = spawnSync(process.execPath, [SERVER_MAIN, '--config', configFile], {
        encoding: 'utf8',
        windowsHide: true,
      });
      expect(second.status).toBe(1);
      expect(second.stderr).toContain('já está em uso pelo servidor');
    } finally {
      await server.stop();
    }
  });

  it('apaga sobras de backup interrompido ao iniciar', async () => {
    const dir = makeTempDir();
    const leftover = join(dir, 'dados', 'backups', 'manual');
    writeFiles(leftover, { 'meio-caminho.zip.tmp': 'x' });
    const server = await startServerProcess(writeTestConfig(dir));
    try {
      expect(existsSync(join(leftover, 'meio-caminho.zip.tmp'))).toBe(false);
      // A linha de resumo é escrita logo depois de "Server listening".
      await waitFor(() => server.output().includes('1 arquivo(s) temporário(s) removido(s)'));
    } finally {
      await server.stop();
    }
  });

  it('não sobe sem --config e explica o motivo', () => {
    const result = spawnSync(process.execPath, [SERVER_MAIN], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Informe o arquivo de configuração: --config');
  });

  it('não sobe com DEV escutando na rede', () => {
    const configFile = writeTestConfig(makeTempDir(), {
      environment: 'development',
      host: '0.0.0.0',
      allowSeed: true,
    });
    const result = spawnSync(process.execPath, [SERVER_MAIN, '--config', configFile], {
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('só escuta neste PC');
  });
});

describe('encerramento pedido pelo serviço do Windows (--controle-stdin)', () => {
  it('"stop" na entrada encerra limpo: código 0 e trava solta', async () => {
    const dir = makeTempDir();
    const server = await startServerProcess(writeTestConfig(dir), ['--controle-stdin']);
    const exited = new Promise<number | null>((resolve) => server.child.once('exit', resolve));
    server.child.stdin.write('stop\n');
    expect(await exited).toBe(0);
    expect(existsSync(join(dir, 'dados', 'pdv.lock'))).toBe(false);
    expect(server.output()).toContain('Encerrando (pedido do serviço do Windows)');
  });

  it('um pedido pela metade não segura o encerramento', async () => {
    const dir = makeTempDir();
    const server = await startServerProcess(writeTestConfig(dir), ['--controle-stdin']);
    // O PC do caixa dormiu no meio de um envio: a conexão fica aberta, e o resto nunca vem.
    const { hostname, port } = new URL(server.url);
    const half = connect(Number(port), hostname);
    half.on('error', () => undefined);
    await new Promise<void>((resolve) => {
      half.write(
        'POST /api/session/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n' +
          'Content-Length: 500\r\n\r\n{"userId":',
        () => {
          resolve();
        },
      );
    });
    await waitFor(() => server.output().includes('incoming request'));
    const exited = new Promise<number | null>((resolve) => server.child.once('exit', resolve));
    const start = Date.now();
    server.child.stdin.write('stop\n');
    expect(await exited).toBe(0);
    // O serviço do Windows espera 15 s e mata o processo, com o banco aberto.
    expect(Date.now() - start).toBeLessThan(12_000);
    expect(readdirSync(join(dir, 'dados', 'db'))).toEqual(['pdv.sqlite']);
    half.destroy();
  });

  it('entrada fechada (serviço sumiu) também encerra limpo', async () => {
    const dir = makeTempDir();
    const server = await startServerProcess(writeTestConfig(dir), ['--controle-stdin']);
    const exited = new Promise<number | null>((resolve) => server.child.once('exit', resolve));
    server.child.stdin.end();
    expect(await exited).toBe(0);
    expect(existsSync(join(dir, 'dados', 'pdv.lock'))).toBe(false);
  });
});
