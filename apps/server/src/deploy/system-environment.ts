// Implementação real das operações do atualizador no Windows: serviço pelo PowerShell
// (Stop-Service/Start-Service), saúde por HTTP local e a linha de comando de cada versão.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../errors.ts';
import type { CliResult, UpdateEnvironment } from './updater.ts';

export const SERVICE_NAME = 'PDVConveniencia';

function run(command: string, args: string[]): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.once('error', reject);
    // 'close', não 'exit': só depois de lidas todas as saídas. Com 'exit', a linha
    // "Backup criado:" ou "Stopped" podia chegar depois, e o passo parecia ter falhado.
    child.once('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

async function powershell(script: string): Promise<CliResult> {
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
}

function portFromConfig(dataDir: string): number {
  const raw = JSON.parse(
    readFileSync(join(dataDir, 'config.json'), 'utf8').replace(/^\uFEFF/, ''),
  ) as { port?: unknown };
  if (typeof raw.port !== 'number') throw new AppError('CONFIG_INVALID', 'config.json sem porta.');
  return raw.port;
}

export function systemEnvironment(dataDir: string): UpdateEnvironment {
  return {
    async stopService() {
      // Stop-Service espera o serviço parar; o próprio serviço dá até 15 s ao Node.
      const result = await powershell(
        `Stop-Service -Name ${SERVICE_NAME} -ErrorAction Stop; ` +
          `(Get-Service -Name ${SERVICE_NAME}).Status`,
      );
      if (result.code !== 0 || !result.stdout.includes('Stopped')) {
        throw new AppError('SERVICE_STOP_FAILED', `Não consegui parar o serviço: ${result.stderr}`);
      }
    },
    async startService() {
      const result = await powershell(`Start-Service -Name ${SERVICE_NAME} -ErrorAction Stop`);
      if (result.code !== 0) {
        throw new AppError(
          'SERVICE_START_FAILED',
          `Não consegui iniciar o serviço: ${result.stderr}`,
        );
      }
    },
    async waitForHealth(version, timeoutMs) {
      const url = `http://127.0.0.1:${String(portFromConfig(dataDir))}/api/health`;
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
          if (response.ok) {
            const body = (await response.json()) as { version?: unknown };
            if (body.version === version) return true;
          }
        } catch {
          // Ainda subindo.
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      return false;
    },
    runCli(versionDir, args) {
      return run(join(versionDir, 'node', 'node.exe'), [
        join(versionDir, 'app', 'server', 'cli.mjs'),
        ...args,
      ]);
    },
    log(message) {
      console.log(`${new Date().toLocaleTimeString('pt-BR')}  ${message}`);
    },
  };
}
