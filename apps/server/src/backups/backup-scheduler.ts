// Backup automático às 03:00 e 15:00. Confere a cada minuto se há um horário
// programado sem backup: isso cobre o servidor desligado no horário (roda ao iniciar),
// mudança de relógio e o PC que dormiu. Falhou? Tenta de novo depois de 10 minutos.
import { isScheduledRunDue, parseWallTime, type WallTime } from '@pdv/domain';
import type { BackupService } from './backup-service.ts';

export const BACKUP_TIMES: readonly WallTime[] = ['03:00', '15:00'].map(parseWallTime);

export type TickResult = 'created' | 'not-due' | 'busy' | 'waiting-retry' | 'failed';

export interface SchedulerLog {
  info(message: string): void;
  error(message: string): void;
}

export interface BackupSchedulerOptions {
  service: BackupService;
  log: SchedulerLog;
  /** Horários do dia; uma função é lida a cada minuto (vem das configurações). */
  slots?: readonly WallTime[] | (() => readonly WallTime[]);
  now?: () => Date;
  tickMs?: number;
  retryAfterFailureMs?: number;
}

export class BackupScheduler {
  readonly #options: BackupSchedulerOptions;
  readonly #now: () => Date;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #lastFailureAt: Date | null = null;
  #lastError: string | null = null;

  constructor(options: BackupSchedulerOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => new Date());
  }

  /** Última falha do backup automático, até o próximo dar certo (para avisar na tela). */
  get lastError(): string | null {
    return this.#lastError;
  }

  /**
   * Uma rodada. Nunca rejeita: um erro inesperado (ex.: a pasta de backups ilegível)
   * vira falha registrada, com nova tentativa depois, em vez de derrubar o servidor.
   */
  async tick(): Promise<TickResult> {
    try {
      return await this.#tick();
    } catch (error) {
      this.#lastFailureAt = this.#now();
      this.#lastError = error instanceof Error ? error.message : String(error);
      this.#options.log.error(
        `Backup automático falhou (nova tentativa em 10 minutos): ${this.#lastError}`,
      );
      return 'failed';
    }
  }

  async #tick(): Promise<TickResult> {
    const { service, log } = this.#options;
    if (this.#running || service.isBusy || service.inMaintenance) return 'busy';
    const now = this.#now();
    const retryAfter = this.#options.retryAfterFailureMs ?? 10 * 60_000;
    if (this.#lastFailureAt !== null) {
      // Falha "no futuro": o relógio foi acertado para trás. Esperar até ele chegar lá deixava
      // a loja dias ou meses sem cópia automática.
      const sinceFailure = now.getTime() - this.#lastFailureAt.getTime();
      if (sinceFailure >= 0 && sinceFailure < retryAfter) return 'waiting-retry';
    }
    let slots: readonly WallTime[];
    try {
      const configured = this.#options.slots ?? BACKUP_TIMES;
      slots = typeof configured === 'function' ? configured() : configured;
    } catch (error) {
      // Sem como ler os horários agora (ex.: banco sendo trocado): tenta no próximo minuto.
      log.error(`Não consegui ler os horários de backup: ${String(error)}`);
      return 'busy';
    }
    if (!isScheduledRunDue(now, service.lastBackupAt('auto'), slots)) return 'not-due';

    this.#running = true;
    try {
      const entry = await service.createBackup('auto');
      log.info(`Backup automático criado: ${entry.fileName}`);
      this.#lastFailureAt = null;
      this.#lastError = null;
      return 'created';
    } catch (error) {
      this.#lastFailureAt = now;
      this.#lastError = error instanceof Error ? error.message : String(error);
      log.error(`Backup automático falhou (nova tentativa em 10 minutos): ${this.#lastError}`);
      return 'failed';
    } finally {
      this.#running = false;
    }
  }

  start(): void {
    void this.tick();
    this.#timer = setInterval(() => void this.tick(), this.#options.tickMs ?? 60_000);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }
}
