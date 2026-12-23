// Serviço de backup: cria, lista, gira, exporta e restaura.
// Uma operação por vez (fila), para um backup nunca cruzar com uma restauração.
import { randomUUID } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { isInTheFuture, localParts } from '@pdv/domain';
import { clockProblemText } from '../clock-check.ts';
import type { Environment } from '../config.ts';
import { dataPaths, type DataPaths } from '../data-paths.ts';
import type { Database } from '../db/connection.ts';
import type { DatabaseHandle } from '../db/database-handle.ts';
import type { Migration } from '../db/migrations.ts';
import { SYSTEM_ACTOR } from '../audit/audit.ts';
import { AppError } from '../errors.ts';
import { hasContent, removeLeftover, removeWithRetry, renameWithRetry } from './files.ts';
import { appendJournal, readJournal, type JournalEntry, type StartedRestore } from './journal.ts';
import { BACKUP_KINDS, RETENTION, type BackupKind, type BackupManifest } from './manifest.ts';
import {
  buildBackupPackage,
  inspectBackupPackage,
  readManifest,
  readPackage,
  type BuildPackageInput,
} from './package.ts';
import { recordRestoreInRestoredDatabase } from './restore-audit.ts';
import { runPackageTask, type WorkerRequest } from './worker-protocol.ts';

export type PackageTaskRunner = (request: WorkerRequest) => Promise<BackupManifest>;

/** Roda as tarefas de pacote na própria thread (linha de comando e testes). */
export const inlinePackageRunner: PackageTaskRunner = (request) =>
  new Promise((resolve) => {
    resolve(
      request.task === 'build'
        ? buildBackupPackage(request.input)
        : inspectBackupPackage(request.input),
    );
  });

export interface BackupEntry {
  kind: BackupKind;
  fileName: string;
  path: string;
  sizeBytes: number;
  manifest: BackupManifest | null;
  /** Por que o arquivo não pode ser usado (ex.: manifesto ilegível). */
  problem: string | null;
}

export interface BackupServiceOptions {
  dataDir: string;
  environment: Environment;
  appVersion: string;
  migrations: readonly Migration[];
  database: DatabaseHandle;
  /** Abre o banco do arquivo atual, com migrações e guarda de ambiente. */
  openDatabase: () => Database;
  now?: () => Date;
  runTask?: PackageTaskRunner;
  onMaintenanceChange?: (active: boolean) => void;
  /** Algo que não impediu a operação, mas precisa ir para o log. */
  onProblem?: (message: string) => void;
  /** Espaço livre no disco da pasta, em bytes (padrão: statfs). Os testes trocam. */
  freeBytes?: (dir: string) => number;
}

export interface RestoreOptions {
  /**
   * O banco atual está danificado e nem abre: em vez do backup de segurança, os arquivos
   * atuais são guardados como estão numa pasta `db/danificado-...`.
   */
  currentDatabaseDamaged?: boolean;
  /**
   * Roda no banco restaurado, logo depois de abrir e antes de confirmar a troca (ex.: registrar
   * a restauração na auditoria dele e encerrar as sessões). Se falhar, a restauração volta.
   */
  afterRestore?: (db: Database, result: RestoredDetails) => void;
  /** Como o Histórico chama a cópia (padrão: o nome do arquivo). */
  packageName?: string;
}

export interface RestoreResult {
  restored: BackupManifest;
  safetyBackup: BackupEntry | null;
  damagedFilesDir: string | null;
}

/** O que o Histórico conta de uma restauração. */
export interface RestoredDetails {
  restored: Pick<BackupManifest, 'createdAt' | 'appVersion'>;
  safetyBackup: Pick<BackupEntry, 'fileName'> | null;
  damagedFilesDir: string | null;
}

const DB_FILE_SUFFIXES = ['', '-wal', '-shm'] as const;

/** Folga de espaço livre além do necessário (logs, o WAL das vendas crescendo). */
const FREE_SPACE_MARGIN_BYTES = 64 * 1024 ** 2;

function diskFreeBytes(dir: string): number {
  const stats = statfsSync(dir);
  return stats.bavail * stats.bsize;
}

function megabytes(bytes: number): string {
  return `${Math.ceil(bytes / 1024 ** 2).toLocaleString('pt-BR')} MB`;
}

interface PreparedBackup {
  kind: BackupKind;
  fileName: string;
  finalPath: string;
  temporaryPath: string;
  input: BuildPackageInput;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function two(value: number): string {
  return String(value).padStart(2, '0');
}

/** Motivo legível de uma falha ao gravar a cópia exportada. */
function writeFailureReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return 'sem permissão ou pendrive protegido contra gravação';
  }
  if (code === 'ENOSPC') return 'sem espaço no destino';
  if (code === 'EINVAL' || code === 'ENOENT') return 'nome de arquivo que o Windows não aceita';
  return typeof code === 'string' ? code : 'erro desconhecido';
}

export class BackupService {
  readonly paths: DataPaths;
  readonly #options: BackupServiceOptions;
  readonly #now: () => Date;
  readonly #runTask: PackageTaskRunner;
  #queue: Promise<unknown> = Promise.resolve();
  #maintenance = false;
  #pending = 0;
  /** Quantas restaurações terminaram desde a partida. */
  #restores = 0;

  constructor(options: BackupServiceOptions) {
    this.#options = options;
    this.paths = dataPaths(options.dataDir);
    this.#now = options.now ?? (() => new Date());
    this.#runTask = options.runTask ?? runPackageTask;
  }

  /** Restauração em andamento: a API responde "em manutenção". */
  get inMaintenance(): boolean {
    return this.#maintenance;
  }

  /** Há operação de backup na fila ou em andamento. */
  get isBusy(): boolean {
    return this.#pending > 0;
  }

  /** Espera a fila esvaziar ou o tempo acabar (ao encerrar o servidor). `true` = esvaziou. */
  async whenIdle(timeoutMs: number): Promise<boolean> {
    if (this.#pending === 0) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, timeoutMs);
    });
    const idle = this.#queue.then(() => this.#pending === 0);
    try {
      return await Promise.race([idle, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  #enqueue<T>(work: () => Promise<T>): Promise<T> {
    // Conta já no pedido, não só quando começa: quem pergunta logo depois vê "ocupado".
    this.#pending += 1;
    const run = this.#queue.then(work).finally(() => {
      this.#pending -= 1;
    });
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Confere o espaço livre antes de gravar. Sem isso, com o disco quase cheio, o
   * backup enchia o disco a cada tentativa, e uma venda gravada nesse momento falhava.
   */
  requireFreeSpace(dir: string, neededBytes: number, what: string): void {
    const free = (this.#options.freeBytes ?? diskFreeBytes)(dir);
    const required = neededBytes + FREE_SPACE_MARGIN_BYTES;
    if (free < required) {
      throw new AppError(
        'BACKUP_NO_SPACE',
        `Pouco espaço livre no disco para ${what}: há ${megabytes(free)} livres e são ` +
          `precisos ${megabytes(required)}. Libere espaço (apague arquivos que não usa e ` +
          `esvazie a Lixeira) e tente de novo.`,
        { status: 507 },
      );
    }
  }

  /**
   * O histórico é um registro à parte. Se não der para gravar nele (arquivo em uso por outro
   * programa, disco cheio), a cópia ou a restauração feita continua valendo.
   */
  #journal(entry: Omit<JournalEntry, 'at'>): void {
    try {
      appendJournal(this.paths.journalFile, { at: this.#now().toISOString(), ...entry });
    } catch (error) {
      this.#options.onProblem?.(
        `Não consegui gravar no histórico das cópias (${entry.event}): ${errorMessage(error)}`,
      );
    }
  }

  #setMaintenance(active: boolean): void {
    this.#maintenance = active;
    this.#options.onMaintenanceChange?.(active);
  }

  /** `pdv-backup_2026-12-18_030000_auto_v0.2.0.zip` (hora da loja), sem repetir nome. */
  #uniqueFileName(dir: string, createdAt: Date, kind: BackupKind): string {
    const p = localParts(createdAt);
    const stamp = `${String(p.year)}-${two(p.month)}-${two(p.day)}_${two(p.hour)}${two(p.minute)}${two(p.second)}`;
    const base = `pdv-backup_${stamp}_${kind}_v${this.#options.appVersion}`;
    for (let n = 1; ; n += 1) {
      const name = n === 1 ? `${base}.zip` : `${base}_${String(n)}.zip`;
      if (!existsSync(join(dir, name)) && !existsSync(join(dir, `${name}.tmp`))) return name;
    }
  }

  createBackup(kind: BackupKind): Promise<BackupEntry> {
    return this.#enqueue(() => this.#createBackup(kind));
  }

  /**
   * Backup síncrono, na própria thread, sem passar pela fila. Só para quando nada mais está
   * rodando: o backup pré-atualização antes das migrações, ao abrir o banco.
   * Passa pela mesma verificação de integridade do backup normal.
   */
  createBackupNow(kind: BackupKind): BackupEntry {
    const prepared = this.#prepareBackup(kind);
    try {
      return this.#finishBackup(prepared, buildBackupPackage(prepared.input));
    } catch (error) {
      this.#failBackup(prepared, error);
      throw error;
    }
  }

  async #createBackup(kind: BackupKind): Promise<BackupEntry> {
    const prepared = this.#prepareBackup(kind);
    try {
      const manifest = await this.#runTask({ task: 'build', input: prepared.input });
      return this.#finishBackup(prepared, manifest);
    } catch (error) {
      this.#failBackup(prepared, error);
      throw error;
    }
  }

  #prepareBackup(kind: BackupKind): PreparedBackup {
    const dir = this.paths.backupDir(kind);
    mkdirSync(dir, { recursive: true });
    if (!existsSync(this.paths.dbFile)) {
      throw new AppError('BACKUP_NO_DATABASE', 'Não há banco de dados para copiar.');
    }
    // A cópia do banco (VACUUM INTO) e o zip dela ficam no disco ao mesmo tempo.
    const databaseBytes = DB_FILE_SUFFIXES.map((suffix) => `${this.paths.dbFile}${suffix}`)
      .filter((file) => existsSync(file))
      .reduce((sum, file) => sum + statSync(file).size, 0);
    this.requireFreeSpace(dir, 2 * databaseBytes, 'o backup');
    const createdAt = this.#now();
    const fileName = this.#uniqueFileName(dir, createdAt, kind);
    const finalPath = join(dir, fileName);
    const temporaryPath = `${finalPath}.tmp`;
    return {
      kind,
      fileName,
      finalPath,
      temporaryPath,
      input: {
        sourceDbFile: this.paths.dbFile,
        workDir: dir,
        outputFile: temporaryPath,
        kind,
        appVersion: this.#options.appVersion,
        createdAt: createdAt.toISOString(),
      },
    };
  }

  #finishBackup(prepared: PreparedBackup, manifest: BackupManifest): BackupEntry {
    renameWithRetry(prepared.temporaryPath, prepared.finalPath);
    this.#journal({ event: 'backup_created', kind: prepared.kind, file: prepared.fileName });
    const sizeBytes = statSync(prepared.finalPath).size;
    this.#prune(prepared.kind, prepared.fileName);
    return {
      kind: prepared.kind,
      fileName: prepared.fileName,
      path: prepared.finalPath,
      sizeBytes,
      manifest,
      problem: null,
    };
  }

  /** Apaga uma sobra; o que não der para apagar vira aviso no log. */
  #removeLeftover(path: string): boolean {
    return removeLeftover(path, (message) => this.#options.onProblem?.(message));
  }

  #failBackup(prepared: PreparedBackup, error: unknown): void {
    this.#removeLeftover(prepared.temporaryPath);
    this.#journal({ event: 'backup_failed', kind: prepared.kind, message: errorMessage(error) });
  }

  /** Backups válidos do mais novo para o mais antigo (pela data do manifesto); inválidos no fim. */
  listBackups(kind?: BackupKind): BackupEntry[] {
    const kinds = kind === undefined ? BACKUP_KINDS : [kind];
    const entries: BackupEntry[] = [];
    for (const current of kinds) {
      const dir = this.paths.backupDir(current);
      if (!existsSync(dir)) continue;
      for (const fileName of readdirSync(dir).filter((name) => name.endsWith('.zip'))) {
        const path = join(dir, fileName);
        let manifest: BackupManifest | null = null;
        let problem: string | null = null;
        try {
          manifest = readManifest(path);
        } catch (error) {
          problem = errorMessage(error);
        }
        entries.push({
          kind: current,
          fileName,
          path,
          sizeBytes: statSync(path).size,
          manifest,
          problem,
        });
      }
    }
    const time = (entry: BackupEntry): number =>
      entry.manifest === null ? -Infinity : Date.parse(entry.manifest.createdAt);
    return entries.sort((a, b) => time(b) - time(a) || a.fileName.localeCompare(b.fileName));
  }

  /**
   * Data do último backup do tipo. Os datados "no futuro" ficam de fora: com eles, o
   * automático não rodaria até o relógio chegar lá.
   */
  lastBackupAt(kind: BackupKind): Date | null {
    const now = this.#now();
    const newest = this.listBackups(kind).find(
      (entry) => entry.manifest !== null && !isInTheFuture(new Date(entry.manifest.createdAt), now),
    );
    return newest?.manifest ? new Date(newest.manifest.createdAt) : null;
  }

  /**
   * Aviso de relógio fora de hora: há backup datado depois de agora. Ou o relógio
   * estava adiantado quando ele foi feito, ou está atrasado agora.
   */
  clockProblem(): string | null {
    const now = this.#now();
    const future = this.listBackups()
      .map((entry) => (entry.manifest === null ? null : new Date(entry.manifest.createdAt)))
      .filter((date): date is Date => date !== null && isInTheFuture(date, now))
      .sort((a, b) => b.getTime() - a.getTime())[0];
    return future === undefined ? null : clockProblemText('um backup', future);
  }

  /**
   * Mantém só os mais novos de cada tipo; arquivos inválidos não são apagados sozinhos.
   * Os datados "no futuro" contam como os mais antigos (foram feitos antes, de verdade, com o
   * relógio em outra hora), e o recém-criado nunca sai.
   */
  #prune(kind: BackupKind, keep: string): void {
    const now = this.#now();
    const future = (entry: BackupEntry): boolean =>
      entry.manifest !== null && isInTheFuture(new Date(entry.manifest.createdAt), now);
    const valid = this.listBackups(kind).filter((entry) => entry.manifest !== null);
    const ordered = [
      ...valid.filter((entry) => !future(entry)),
      ...valid.filter((entry) => future(entry)),
    ];
    for (const entry of ordered.slice(RETENTION[kind])) {
      if (entry.fileName === keep) continue;
      if (!this.#removeLeftover(entry.path)) continue;
      this.#journal({ event: 'backup_removed', kind, file: entry.fileName });
    }
  }

  /** Apaga sobras de operações interrompidas (queda de energia no meio de um backup). */
  cleanupTemporaryFiles(): number {
    let removed = 0;
    const remove = (dir: string, match: (name: string) => boolean): void => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        // Só arquivos: uma pasta esquecida ali impedia o servidor de partir.
        if (!entry.isFile() || !match(entry.name)) continue;
        if (this.#removeLeftover(join(dir, entry.name))) removed += 1;
      }
    };
    // O SQLite deixa arquivos ao lado da cópia que fazia ("….tmp-journal").
    const temporary = /\.tmp(-journal|-wal|-shm)?$/;
    for (const kind of BACKUP_KINDS) {
      remove(this.paths.backupDir(kind), (name) => temporary.test(name));
    }
    remove(this.paths.dbDir, (name) => name.startsWith('restaurando-') && temporary.test(name));
    // Envio de arquivo para restaurar interrompido (queda de energia): até 2 GB cada.
    remove(join(this.paths.backupsDir, 'recebidos'), () => true);
    return removed;
  }

  /**
   * Antes de abrir o banco na partida do servidor. Sem esta conferência, um
   * pdv.sqlite sumido virava um banco novo e vazio, sem aviso, e em 3 dias os backups
   * automáticos do vazio substituíam os verdadeiros. Um pdv.sqlite de 0 byte é o mesmo que
   * nenhum: para o SQLite, é um banco novo.
   *
   * - pdv.sqlite sumiu e o de antes de uma restauração interrompida está ao lado: volta.
   * - pdv.sqlite sumiu numa instalação que já tinha dados (backups, histórico, banco
   *   danificado guardado): recusa partir (DATABASE_MISSING), para não começar vazio.
   *
   * Devolve uma mensagem para o log quando arrumou algo.
   */
  checkDatabaseBeforeStart(): string | null {
    const { dbFile, dbDir, journalFile } = this.paths;
    const asideOf = (suffix: string): string => this.#asideOf(suffix);
    if (hasContent(dbFile)) return null;
    if (existsSync(asideOf(''))) {
      for (const suffix of DB_FILE_SUFFIXES) {
        if (existsSync(asideOf(suffix))) renameWithRetry(asideOf(suffix), `${dbFile}${suffix}`);
      }
      const message =
        'Uma restauração foi interrompida antes da troca; o banco de antes dela voltou ao lugar.';
      this.#journal({ event: 'database_recovered', message });
      return message;
    }
    const signs: string[] = [];
    if (this.listBackups().some((entry) => entry.manifest !== null)) signs.push('backups');
    if (hasContent(journalFile)) signs.push('histórico de backups');
    if (existsSync(dbDir) && readdirSync(dbDir).some((name) => name.startsWith('danificado-'))) {
      signs.push('banco danificado guardado');
    }
    if (signs.length > 0) {
      throw new AppError(
        'DATABASE_MISSING',
        `O banco de dados (${dbFile}) ${existsSync(dbFile) ? 'está vazio' : 'sumiu'}, mas ` +
          `esta instalação já tinha dados ` +
          `(${signs.join(', ')}). Para não começar um banco vazio no lugar, o servidor não ` +
          `vai iniciar. Restaure o último backup pela linha de comando (restore), como em ` +
          `docs/OPERACAO.md.`,
      );
    }
    return null;
  }

  /** Gera um backup manual e copia para `destinationFile` (ex.: pasta do Drive). */
  exportTo(destinationFile: string): Promise<BackupEntry> {
    return this.#enqueue(async () => {
      // O destino é conferido antes de criar o backup: letra do pendrive errada ou só a pasta
      // davam um erro do sistema em inglês depois de um backup a mais.
      if (existsSync(destinationFile) && statSync(destinationFile).isDirectory()) {
        throw new AppError(
          'EXPORT_IS_FOLDER',
          `${destinationFile} é uma pasta: informe também o nome do arquivo, por exemplo ` +
            `${join(destinationFile, 'pdv-backup.zip')}.`,
        );
      }
      // Sem .zip, costuma ser uma pasta digitada com a barra no fim ("E:\novapasta\"), que
      // viraria um arquivo sem extensão no pendrive.
      if (extname(destinationFile).toLowerCase() !== '.zip') {
        throw new AppError(
          'EXPORT_NOT_ZIP',
          `O arquivo de destino precisa terminar em .zip, por exemplo ${destinationFile}.zip.`,
        );
      }
      const folder = dirname(destinationFile);
      if (!existsSync(folder) || !statSync(folder).isDirectory()) {
        throw new AppError(
          'EXPORT_FOLDER_MISSING',
          `A pasta ${folder} não existe (o pendrive está no PC?). Confira o caminho.`,
        );
      }
      if (existsSync(destinationFile)) {
        throw new AppError(
          'EXPORT_EXISTS',
          `Já existe um arquivo em ${destinationFile}. Escolha outro nome.`,
        );
      }
      const entry = await this.#createBackup('manual');
      try {
        copyFileSync(entry.path, destinationFile, constants.COPYFILE_EXCL);
      } catch (error) {
        // Pendrive protegido contra gravação, cheio, nome que o Windows não aceita: em
        // português, e dizendo que o backup em si ficou no servidor.
        throw new AppError(
          'EXPORT_COPY_FAILED',
          `Não deu para gravar em ${destinationFile} (${writeFailureReason(error)}). ` +
            `O backup ficou no servidor: ${entry.fileName}.`,
          { cause: error },
        );
      }
      // A cópia ruim (pendrive com defeito, pasta que corta o arquivo) não fica no destino com
      // o nome escolhido. O COPYFILE_EXCL garante que o arquivo é este, recém-criado.
      try {
        const copy = readPackage(destinationFile);
        if (copy.manifest.database.sha256 !== entry.manifest?.database.sha256) {
          throw new Error('o banco da cópia é outro');
        }
      } catch (error) {
        this.#removeLeftover(destinationFile);
        throw new AppError(
          'EXPORT_FAILED',
          `A cópia exportada não conferiu com o backup (${errorMessage(error)}), e foi apagada ` +
            `do destino. Tente de novo ou use outro destino.`,
          { cause: error },
        );
      }
      this.#journal({ event: 'export_created', kind: 'manual', file: destinationFile });
      return { ...entry, path: destinationFile, fileName: basename(destinationFile) };
    });
  }

  /**
   * Um arquivo de backup saiu do servidor (download inteiro pela tela). Fica no
   * histórico fora do banco: restaurar um backup antigo não faz a data voltar no tempo.
   */
  recordExport(file: string): void {
    this.#journal({ event: 'export_created', kind: 'manual', file, message: 'download' });
  }

  /** Data da última exportação (pela tela ou pela linha de comando), ou `null`. */
  lastExportAt(): Date | null {
    const last = readJournal(this.paths.journalFile)
      .filter((entry) => entry.event === 'export_created')
      .at(-1);
    return last === undefined ? null : new Date(last.at);
  }

  /**
   * Depois de abrir o banco na partida: termina a restauração que uma queda de energia
   * interrompeu logo depois da troca. As sessões do tempo da cópia caem, e o Histórico conta o
   * que houve. O banco de antes, posto de lado na troca, só sai agora: com o novo sem
   * abrir, é ele que vale.
   */
  finishInterruptedRestore(db: Database): string | null {
    const interrupted = this.#interruptedRestore();
    if (interrupted !== null) {
      const recorded = db
        .prepare(`SELECT 1 FROM audit_log WHERE action = 'restore_completed' AND at >= ? LIMIT 1`)
        .get(interrupted.at);
      if (recorded === undefined) {
        const { createdAt, appVersion, safetyBackup } = interrupted.restore;
        recordRestoreInRestoredDatabase(
          SYSTEM_ACTOR,
          interrupted.file,
          null,
          this.#now,
        )(db, {
          restored: { createdAt, appVersion },
          safetyBackup: safetyBackup === null ? null : { fileName: safetyBackup },
          damagedFilesDir: null,
        });
      }
      this.#journal({
        event: 'restore_completed',
        file: interrupted.file,
        message: 'Interrompida depois da troca do banco e terminada na partida.',
      });
    }
    const leftovers = DB_FILE_SUFFIXES.map((suffix) => this.#asideOf(suffix)).filter((file) =>
      existsSync(file),
    );
    for (const file of leftovers) this.#removeLeftover(file);
    if (interrupted !== null) {
      return 'Uma restauração foi interrompida depois da troca do banco: valem os dados da cópia.';
    }
    if (leftovers.length === 0) return null;
    this.#journal({ event: 'restore_leftover_removed', file: basename(this.#asideOf('')) });
    return 'Apaguei a cópia do banco que sobrou de uma restauração.';
  }

  /** A restauração que trocou o banco e não chegou ao fim, ou `null`. */
  #interruptedRestore(): { at: string; file: string; restore: StartedRestore } | null {
    try {
      const last = readJournal(this.paths.journalFile)
        .filter(({ event }) =>
          /^(restore_(started|completed|failed)|database_recovered)$/.test(event),
        )
        .at(-1);
      if (last?.event !== 'restore_started' || last.restore === undefined) return null;
      return { at: last.at, file: last.file ?? '', restore: last.restore };
    } catch (error) {
      this.#options.onProblem?.(`Não consegui ler o histórico das cópias: ${errorMessage(error)}`);
      return null;
    }
  }

  /** Onde fica cada arquivo do banco atual enquanto uma restauração troca o banco. */
  #asideOf(suffix: string): string {
    return `${this.paths.dbFile}${suffix}.antes-da-restauracao`;
  }

  /** Restaura um backup da lista (pelo tipo e nome do arquivo). */
  restoreBackup(kind: BackupKind, fileName: string, options: RestoreOptions = {}) {
    const path = join(this.paths.backupDir(kind), basename(fileName));
    if (!existsSync(path)) {
      return Promise.reject(
        new AppError('BACKUP_NOT_FOUND', `Backup não encontrado: ${basename(fileName)}`),
      );
    }
    return this.restoreFromFile(path, options);
  }

  /** Restaura a partir de um arquivo de backup (da lista ou exportado). */
  restoreFromFile(packageFile: string, options: RestoreOptions = {}): Promise<RestoreResult> {
    const before = this.#restores;
    return this.#enqueue(() => {
      // Pedida em outro computador enquanto esta esperava: a que chegou depois passava por cima,
      // e o primeiro continuava lendo que valia a cópia dele.
      if (this.#restores !== before) {
        throw new AppError(
          'RESTORED_MEANWHILE',
          'O sistema acabou de ser restaurado em outro computador. Entre de novo e confira antes ' +
            'de restaurar outra vez.',
          { status: 409 },
        );
      }
      return this.#restore(packageFile, options);
    });
  }

  #moveDamagedFiles(): string {
    const p = localParts(this.#now());
    const dir = join(
      this.paths.dbDir,
      `danificado-${String(p.year)}${two(p.month)}${two(p.day)}-${two(p.hour)}${two(p.minute)}${two(p.second)}`,
    );
    mkdirSync(dir, { recursive: true });
    for (const suffix of DB_FILE_SUFFIXES) {
      const file = `${this.paths.dbFile}${suffix}`;
      if (existsSync(file)) renameWithRetry(file, join(dir, basename(file)));
    }
    this.#journal({ event: 'damaged_database_moved', file: dir });
    return dir;
  }

  async #restore(packageFile: string, options: RestoreOptions): Promise<RestoreResult> {
    const { dbFile, dbDir } = this.paths;
    const database = this.#options.database;
    mkdirSync(dbDir, { recursive: true });
    const extractTo = join(dbDir, `restaurando-${randomUUID()}.sqlite.tmp`);

    let restored: BackupManifest;
    try {
      // 0. Espaço para descompactar o banco do pacote. Pacote ilegível: a conferência
      // logo abaixo explica melhor.
      let packageDatabaseBytes: number | null = null;
      try {
        packageDatabaseBytes = readManifest(packageFile).database.sizeBytes;
      } catch {
        packageDatabaseBytes = null;
      }
      if (packageDatabaseBytes !== null) {
        this.requireFreeSpace(dbDir, packageDatabaseBytes, 'restaurar o backup');
      }
      // 1. Confere o pacote inteiro antes de mexer em qualquer coisa.
      restored = await this.#runTask({
        task: 'inspect',
        input: {
          packageFile,
          extractTo,
          expectedEnvironment: this.#options.environment,
          migrations: this.#options.migrations,
        },
      });
    } catch (error) {
      this.#journal({
        event: 'restore_failed',
        file: packageFile,
        message: `Backup recusado: ${errorMessage(error)}`,
      });
      throw error;
    }

    // 2. Modo manutenção: a API responde "restaurando backup".
    this.#setMaintenance(true);
    const stash: { file: string; aside: string }[] = [];
    let closedCurrent = false;
    let swapped = false;
    let safetyBackup: BackupEntry | null = null;
    let damagedFilesDir: string | null = null;
    // Depois de aberto o banco restaurado e rodado o afterRestore, a restauração está feita:
    // um erro daí em diante (limpeza, histórico) nunca desfaz a troca.
    let committed = false;
    try {
      // 3. Guarda o estado atual: backup de segurança ou, se danificado, os arquivos como estão.
      if (existsSync(dbFile)) {
        if (options.currentDatabaseDamaged === true || !hasContent(dbFile)) {
          database.close();
          closedCurrent = true;
          damagedFilesDir = this.#moveDamagedFiles();
        } else {
          try {
            safetyBackup = await this.#createBackup('safety');
          } catch (error) {
            throw new AppError(
              'SAFETY_BACKUP_FAILED',
              `Não foi possível fazer o backup de segurança do banco atual, então nada foi ` +
                `alterado (${errorMessage(error)}). Se o banco atual estiver danificado, ` +
                `restaure com a opção de banco danificado: os arquivos atuais serão guardados ` +
                `como estão.`,
              { cause: error },
            );
          }
        }
      }
      // 4. Fecha o banco e põe os arquivos atuais de lado (voltam se algo falhar).
      database.close();
      closedCurrent = true;
      for (const suffix of DB_FILE_SUFFIXES) {
        const file = `${dbFile}${suffix}`;
        if (!existsSync(file)) continue;
        const aside = this.#asideOf(suffix);
        removeWithRetry(aside);
        renameWithRetry(file, aside);
        stash.push({ file, aside });
      }
      // 5. Troca o arquivo e abre (aplicando migrações se o backup for de versão anterior).
      this.#journal({
        event: 'restore_started',
        file: options.packageName ?? basename(packageFile),
        restore: {
          createdAt: restored.createdAt,
          appVersion: restored.appVersion,
          safetyBackup: safetyBackup?.fileName ?? null,
        },
      });
      renameWithRetry(extractTo, dbFile);
      swapped = true;
      database.replace(this.#options.openDatabase());
      options.afterRestore?.(database.current, { restored, safetyBackup, damagedFilesDir });
      committed = true;
      this.#restores += 1;
      // Só limpeza e registro: o que falhar aqui fica para a limpeza da próxima partida.
      for (const { aside } of stash) this.#removeLeftover(aside);
      this.#journal({
        event: 'restore_completed',
        file: packageFile,
        message:
          `Backup de ${restored.createdAt} restaurado. ` +
          (safetyBackup
            ? `Backup de segurança: ${safetyBackup.fileName}.`
            : damagedFilesDir
              ? `Arquivos danificados guardados em ${damagedFilesDir}.`
              : 'Não havia banco anterior.'),
      });
      return { restored, safetyBackup, damagedFilesDir };
    } catch (error) {
      if (committed) throw error;
      if (!closedCurrent) {
        // Nada foi tocado (ex.: o backup de segurança falhou): o erro original já explica.
        this.#journal({ event: 'restore_failed', file: packageFile, message: errorMessage(error) });
        throw error;
      }
      let message: string;
      try {
        this.#rollback(swapped, stash, damagedFilesDir);
        message = `A restauração falhou e o sistema voltou ao estado anterior: ${errorMessage(error)}`;
      } catch (rollbackError) {
        message =
          damagedFilesDir !== null && existsSync(dbFile)
            ? `A restauração falhou. Os arquivos do banco danificado voltaram ao lugar, como ` +
              `estavam, mas ele não abre (${errorMessage(rollbackError)}). ` +
              `Erro original: ${errorMessage(error)}`
            : `A restauração falhou e NÃO foi possível voltar sozinho (${errorMessage(rollbackError)}). ` +
              (safetyBackup
                ? `Use o backup de segurança ${safetyBackup.fileName}. `
                : damagedFilesDir
                  ? `Os arquivos do banco danificado estão em ${damagedFilesDir}. `
                  : 'Use o backup de segurança. ') +
              `Erro original: ${errorMessage(error)}`;
      }
      this.#journal({ event: 'restore_failed', file: packageFile, message });
      throw new AppError('RESTORE_FAILED', message, { cause: error });
    } finally {
      // Primeiro a loja volta a funcionar: com o arquivo temporário preso, apagar lançava antes
      // desta linha, e o sistema ficava "restaurando" até reiniciar o serviço.
      this.#setMaintenance(false);
      this.#removeLeftover(extractTo);
    }
  }

  #rollback(
    swapped: boolean,
    stash: readonly { file: string; aside: string }[],
    damagedFilesDir: string | null,
  ): void {
    const database = this.#options.database;
    const { dbFile } = this.paths;
    database.close();
    if (swapped) {
      for (const suffix of DB_FILE_SUFFIXES) removeWithRetry(`${dbFile}${suffix}`);
    }
    for (const { file, aside } of [...stash].reverse()) renameWithRetry(aside, file);
    // Com --banco-danificado, os arquivos foram para outra pasta: voltam também.
    if (damagedFilesDir !== null) {
      for (const suffix of DB_FILE_SUFFIXES) {
        const moved = join(damagedFilesDir, basename(`${dbFile}${suffix}`));
        if (existsSync(moved)) renameWithRetry(moved, `${dbFile}${suffix}`);
      }
      if (readdirSync(damagedFilesDir).length === 0) rmdirSync(damagedFilesDir);
    }
    if (existsSync(dbFile)) database.replace(this.#options.openDatabase());
  }
}
