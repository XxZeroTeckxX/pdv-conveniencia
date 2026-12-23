// Atualização do app do caixa: o servidor da loja oferece o instalador que veio na
// release dele; o app baixa em segundo plano, confere e instala na próxima abertura.
//
// O servidor é achado por HTTP na rede local, sem prova de quem ele é. Por isso o que decide
// não é a origem, é a assinatura: só instala o que foi assinado com a nossa chave, e só versão
// mais nova que a instalada. A conferência acontece antes de baixar e de novo antes de
// instalar. Sem Electron aqui, para dar para testar.
import { createHash, createPublicKey, verify } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
  writeSync,
  closeSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  cashierAppSignedText,
  compareVersions,
  parseCashierAppManifest,
  type CashierAppManifest,
} from '@pdv/domain';

export const MANIFEST_PATH = '/api/cashier-app';
export const INSTALLER_PATH = '/instalar/app-do-caixa.exe';
export const INSTALL_PAGE_PATH = '/instalar';

/** Vezes que o app baixa e tenta instalar a mesma versão antes de desistir dela. */
export const MAX_INSTALL_ATTEMPTS = 3;

/** Aviso com que o app é reaberto depois do instalador: essa abertura não instala. */
export const REOPENED_FLAG = '--depois-de-atualizar';

const MANIFEST_TIMEOUT_MS = 5000;
/** Download parado por este tempo: desiste e tenta de novo na próxima verificação. */
const STALLED_MS = 30_000;

/**
 * Espaço livre para começar a instalar. O instalador abre o app (~360 MB) numa pasta temporária
 * e depois o copia para o lugar, já sem a versão antiga: tem de sobrar com folga.
 */
const MIN_FREE_BYTES = 1.5 * 1024 ** 3;

const READY_FILE = 'pronta.json';
const INSTALLER_FILE = 'instalador.exe';
const PARTIAL_FILE = 'instalador.exe.baixando';

/** O que fazer, ao abrir o app, com a atualização que está baixada. */
export type PendingUpdate =
  | { status: 'none' }
  /** Instalar agora, antes da tela de vendas. */
  | { status: 'ready'; versao: string; installer: string }
  /** Não instala nesta abertura; o motivo vai para o registro do app. */
  | { status: 'skipped'; reason: string };

interface ReadyRecord {
  manifest: CashierAppManifest;
  /** Vezes que este instalador já foi baixado inteiro. */
  downloads: number;
  /** Vezes que o app já tentou instalá-lo. */
  attempts: number;
}

/** A ficha foi assinada com a nossa chave? `publicKey` em base64 (DER, SPKI). */
export function isSignedByUs(manifest: CashierAppManifest, publicKey: string): boolean {
  try {
    return verify(
      null,
      Buffer.from(cashierAppSignedText(manifest), 'utf8'),
      createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
      Buffer.from(manifest.assinatura, 'base64'),
    );
  } catch {
    return false;
  }
}

/** É o mesmo instalador? */
function isSame(a: CashierAppManifest, b: CashierAppManifest): boolean {
  return a.versao === b.versao && a.sha256 === b.sha256;
}

export interface UpdaterOptions {
  /** Pasta só da atualização, dentro dos dados do app. */
  dir: string;
  currentVersion: string;
  publicKey: string;
  /** Onde o instalador grava (a pasta temporária e a do programa), para conferir o espaço. */
  installDirs: string[];
  stalledMs?: number;
  minFreeBytes?: number;
}

/** A resposta do servidor da loja a "que app do caixa você tem?". */
type Offer =
  | { status: 'offered'; manifest: CashierAppManifest }
  /** Nenhum: o sistema de lá é anterior à 1.2.0 ou está sem o instalador. */
  | { status: 'absent' }
  /** Não deu para saber agora (em manutenção, com erro). */
  | { status: 'unknown' }
  | { status: 'refused'; reason: string };

/** O que a verificação fez, para o registro do app. */
export type CheckResult =
  { status: 'none' } | { status: 'refused'; reason: string } | { status: 'ready'; versao: string };

/** Espaço livre no disco da pasta. Sem como saber, não é isso que vai impedir de atualizar. */
function freeBytes(dir: string): number {
  try {
    const { bavail, bsize } = statfsSync(dir);
    return bavail * bsize;
  } catch {
    return Infinity;
  }
}

async function sha256Of(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export class AppUpdater {
  private readonly options: UpdaterOptions;

  constructor(options: UpdaterOptions) {
    this.options = options;
  }

  private path(name: string): string {
    return join(this.options.dir, name);
  }

  private isAcceptable(manifest: CashierAppManifest): boolean {
    return (
      isSignedByUs(manifest, this.options.publicKey) &&
      compareVersions(manifest.versao, this.options.currentVersion) > 0
    );
  }

  private readRecord(): ReadyRecord | null {
    try {
      const raw = JSON.parse(readFileSync(this.path(READY_FILE), 'utf8')) as {
        manifest?: unknown;
        downloads?: unknown;
        attempts?: unknown;
      };
      const manifest = parseCashierAppManifest(raw.manifest);
      const { downloads, attempts } = raw;
      if (manifest === null) return null;
      if (!Number.isSafeInteger(downloads) || !Number.isSafeInteger(attempts)) return null;
      return { manifest, downloads: downloads as number, attempts: attempts as number };
    } catch {
      return null;
    }
  }

  private writeRecord(record: ReadyRecord): void {
    writeFileSync(this.path(READY_FILE), `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  }

  /** Apaga o que sobrou de uma atualização (depois de instalada, ou sem serventia). */
  private discard(): void {
    rmSync(this.options.dir, { recursive: true, force: true, maxRetries: 3 });
  }

  /** O que o servidor oferece agora, já com a assinatura conferida. */
  private async askServer(origin: string): Promise<Offer> {
    const response = await fetch(`${origin}${MANIFEST_PATH}`, {
      signal: AbortSignal.timeout(MANIFEST_TIMEOUT_MS),
      cache: 'no-store',
      redirect: 'error',
    });
    if (response.status === 404) return { status: 'absent' };
    if (!response.ok) return { status: 'unknown' };
    const manifest = parseCashierAppManifest(await response.json());
    if (manifest === null) return { status: 'refused', reason: 'ficha fora do formato' };
    if (!isSignedByUs(manifest, this.options.publicKey)) {
      return { status: 'refused', reason: 'assinatura não confere' };
    }
    return { status: 'offered', manifest };
  }

  /**
   * Pergunta ao servidor e, se houver versão mais nova assinada por nós, baixa e deixa pronta.
   * Nada aqui atrapalha a venda: qualquer erro (sem rede, servidor antigo, download cortado)
   * só adia para a próxima verificação.
   *
   * O que está pronto acompanha o servidor: se ele voltou atrás (a loja reverteu a versão), a
   * atualização já baixada foi retirada e é descartada.
   */
  async check(origin: string): Promise<CheckResult> {
    const offer = await this.askServer(origin);
    if (offer.status === 'refused') return offer;
    if (offer.status === 'unknown') return { status: 'none' };
    if (
      offer.status === 'absent' ||
      compareVersions(offer.manifest.versao, this.options.currentVersion) <= 0
    ) {
      this.discard();
      return { status: 'none' };
    }

    const { manifest } = offer;
    const { versao } = manifest;
    const record = this.readRecord();
    const same = record !== null && isSame(record.manifest, manifest) ? record : null;
    if (same !== null) {
      // A mesma de antes: já tentada demais (não insiste para sempre), ou já baixada.
      if (same.attempts >= MAX_INSTALL_ATTEMPTS) return { status: 'none' };
      if (existsSync(this.path(INSTALLER_FILE))) return { status: 'ready', versao };
      // Baixada e apagada por alguém (o antivírus): a conta continua de onde estava.
      if (same.downloads >= MAX_INSTALL_ATTEMPTS) {
        this.writeRecord({ ...same, attempts: MAX_INSTALL_ATTEMPTS });
        return { status: 'refused', reason: `o instalador da ${versao} some depois de baixado` };
      }
    }

    await this.download(origin, manifest);
    this.writeRecord({
      manifest,
      downloads: (same?.downloads ?? 0) + 1,
      attempts: same?.attempts ?? 0,
    });
    return { status: 'ready', versao };
  }

  /**
   * Baixa para um arquivo à parte; só ganha o nome final, no lugar do anterior, se o tamanho e o
   * hash baterem.
   */
  private async download(origin: string, manifest: CashierAppManifest): Promise<void> {
    mkdirSync(this.options.dir, { recursive: true });
    const partial = this.path(PARTIAL_FILE);

    const abort = new AbortController();
    const stalled = setTimeout(() => {
      abort.abort(new Error('download parado'));
    }, this.options.stalledMs ?? STALLED_MS);
    const hash = createHash('sha256');
    let received = 0;
    const file = openSync(partial, 'w');
    let closed = false;
    try {
      const response = await fetch(`${origin}${INSTALLER_PATH}`, {
        signal: abort.signal,
        cache: 'no-store',
        redirect: 'error',
      });
      if (!response.ok || response.body === null) {
        throw new Error(`o servidor respondeu ${String(response.status)} ao download`);
      }
      for await (const chunk of response.body) {
        stalled.refresh();
        received += chunk.byteLength;
        // Mais do que o combinado: para já, sem encher o disco do caixa.
        if (received > manifest.tamanho) throw new Error('o arquivo é maior que o esperado');
        hash.update(chunk);
        writeSync(file, chunk);
      }
      if (received !== manifest.tamanho) throw new Error('o download veio incompleto');
      if (hash.digest('hex') !== manifest.sha256) throw new Error('o SHA-256 não confere');
      closeSync(file);
      closed = true;
      renameSync(partial, this.path(INSTALLER_FILE));
    } catch (error) {
      if (!closed) closeSync(file);
      rmSync(partial, { force: true });
      throw error;
    } finally {
      clearTimeout(stalled);
      abort.abort();
    }
  }

  /**
   * Ao abrir: há uma atualização baixada para instalar agora? Confere de novo a assinatura, a
   * versão e o arquivo inteiro, e conta a tentativa antes de devolver: se a instalação falhar,
   * o app volta a abrir na versão de hoje e, depois de algumas vezes, desiste daquela versão.
   *
   * O servidor tem de confirmar que ainda oferece essa mesma: ele pode ter sido revertido com o
   * caixa desligado.
   *
   * `justTried`: o app foi reaberto logo depois do instalador (`REOPENED_FLAG`). Se continua na
   * versão antiga, a instalação falhou; insistir na hora só repetiria o fecha e abre diante do
   * caixa e gastaria as tentativas de uma vez. A próxima fica para a abertura seguinte.
   */
  async takeReady(origin: string, justTried = false): Promise<PendingUpdate> {
    if (!existsSync(this.options.dir)) return { status: 'none' };
    const record = this.readRecord();
    if (record === null || !this.isAcceptable(record.manifest)) {
      this.discard();
      return { status: 'none' };
    }
    const { versao } = record.manifest;
    const attempts = `${String(record.attempts)} de ${String(MAX_INSTALL_ATTEMPTS)}`;
    const installer = this.path(INSTALLER_FILE);
    if (record.attempts >= MAX_INSTALL_ATTEMPTS) {
      // Desistiu dela: fica só a ficha, para não baixar a mesma de novo. Avisa uma vez só.
      const isNews = justTried || existsSync(installer);
      rmSync(installer, { force: true });
      if (!isNews) return { status: 'none' };
      return { status: 'skipped', reason: `desistiu da ${versao}: não instalou (${attempts})` };
    }
    if (justTried) {
      return { status: 'skipped', reason: `a ${versao} não instalou (tentativa ${attempts})` };
    }
    const offer = await this.askServer(origin);
    if (offer.status !== 'offered' || !isSame(offer.manifest, record.manifest)) {
      // Trocar ou descartar é com a verificação, logo que a loja abrir.
      return { status: 'skipped', reason: `o servidor não confirmou a ${versao}` };
    }
    const minFree = this.options.minFreeBytes ?? MIN_FREE_BYTES;
    if (this.options.installDirs.some((dir) => freeBytes(dir) < minFree)) {
      return { status: 'skipped', reason: `falta espaço no disco para instalar a ${versao}` };
    }
    if (
      !existsSync(installer) ||
      statSync(installer).size !== record.manifest.tamanho ||
      (await sha256Of(installer)) !== record.manifest.sha256
    ) {
      // O arquivo não serve, mas a ficha fica, para não zerar a conta.
      rmSync(installer, { force: true });
      return { status: 'skipped', reason: `o instalador da ${versao} sumiu ou mudou no disco` };
    }
    this.writeRecord({ ...record, attempts: record.attempts + 1 });
    return { status: 'ready', versao, installer };
  }
}

/**
 * Linha do cmd.exe que instala e reabre o app. O instalador só troca os arquivos com o app
 * fechado, então quem espera por ele tem de ser outro programa. O cmd chama o instalador (que
 * mostra a própria barra de progresso), espera ele terminar e depois abre o app: na versão nova
 * ou, se a instalação falhou antes de mexer no programa, na que já estava lá. Se o instalador
 * já o abriu, a segunda abertura só traz a janela para a frente.
 *
 * O instalador tira a versão antiga **antes** de copiar a nova. Se falhar entre as duas coisas,
 * não sobra programa: aí ele roda de novo e, se nem assim, abre no navegador a página de
 * instalar, de onde também dá para vender. Contra a queda de luz nesse meio-tempo não
 * há o que fazer daqui: o caminho está em docs/OPERACAO.md.
 *
 * O instalador é chamado direto, sem `start /wait`: se o arquivo sumiu ou foi barrado, o
 * `start` mostra o erro numa janela, que aqui fica escondida, e espera para sempre pelo OK.
 * Chamado direto, dá erro e a linha segue. O app reabre com `REOPENED_FLAG`, para não
 * tentar instalar de novo na mesma hora.
 *
 * `null` se um caminho tiver caractere que o cmd interpretaria: aí não atualiza sozinho.
 */
export function installCommand(installer: string, app: string, installPage: string): string | null {
  if (/["%!^]/.test(installer + app + installPage)) return null;
  const install = `"${installer}" --updated`;
  return (
    `/d /s /c "${install} & (if not exist "${app}" ${install}) & ` +
    `if exist "${app}" (start "" "${app}" ${REOPENED_FLAG}) else start "" "${installPage}""`
  );
}
