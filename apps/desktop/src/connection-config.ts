// Endereço do servidor que o app do caixa procura: primeiro pelo IP reservado,
// depois pelo nome do PC servidor. Ele vem dentro do app, posto pela release.
// Um servidor.json na pasta de dados do app no Windows (%APPDATA%\PDV Conveniência) vale mais:
// quem o cria é o administrador, à mão ou pelo preparar-caixa.ps1, nunca o app.
import { existsSync, readFileSync } from 'node:fs';

export interface ConnectionConfig {
  /** Nome do PC servidor na rede (ou um IP). */
  servidor: string;
  /** IP reservado no roteador, tentado primeiro; o nome só se ele não responder. */
  ipReserva: string | null;
  porta: number;
}

const DEFAULT_PORT = 8470;

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** Confere o conteúdo do servidor.json; devolve a configuração ou o motivo do problema. */
export function parseConnectionConfig(raw: unknown): ConnectionConfig | string {
  if (typeof raw !== 'object' || raw === null) return 'o arquivo não é um objeto JSON';
  const value = raw as Record<string, unknown>;
  if (typeof value.servidor !== 'string' || !HOST.test(value.servidor)) {
    return '"servidor" precisa ser o nome do PC servidor (ex.: SERVIDOR-LOJA) ou um IP';
  }
  const ipReserva = value.ipReserva ?? null;
  if (ipReserva !== null && (typeof ipReserva !== 'string' || !IPV4.test(ipReserva))) {
    return '"ipReserva" precisa ser um IP (ex.: 192.168.0.50) ou null';
  }
  const porta = value.porta ?? DEFAULT_PORT;
  if (typeof porta !== 'number' || !Number.isInteger(porta) || porta < 1 || porta > 65_535) {
    return '"porta" precisa ser um número entre 1 e 65535';
  }
  return { servidor: value.servidor, ipReserva, porta };
}

/** Endereço da loja (config/caixa.json), posto dentro do app pelo build.ts. */
declare const __PDV_CAIXA_SERVIDOR__: unknown;

const embedded: ConnectionConfig | string | null =
  typeof __PDV_CAIXA_SERVIDOR__ === 'undefined'
    ? null
    : parseConnectionConfig(__PDV_CAIXA_SERVIDOR__);

/**
 * O endereço usado quando não há servidor.json: o da loja, que veio no instalador. Assim quem
 * instala pelo link não digita nada. Sem ele (testes), um exemplo.
 */
export const DEFAULT_CONNECTION: ConnectionConfig =
  embedded !== null && typeof embedded !== 'string'
    ? embedded
    : { servidor: 'SERVIDOR-LOJA', ipReserva: null, porta: DEFAULT_PORT };

export interface LoadedConnectionConfig {
  config: ConnectionConfig;
  /** Problema no arquivo (mostrado na tela de sem conexão); `null` se estiver tudo certo. */
  problem: string | null;
}

function readReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'EISDIR') return 'é uma pasta, não um arquivo';
  if (code === 'EACCES' || code === 'EPERM') return 'sem permissão';
  if (code === 'EBUSY') return 'em uso por outro programa';
  return typeof code === 'string' ? code : 'erro desconhecido';
}

/**
 * Lê o servidor.json; se não existir, vale o endereço que veio no app. Ele não é gravado: o
 * arquivo venceria o endereço novo do próximo instalador.
 */
export function loadConnectionConfig(file: string): LoadedConnectionConfig {
  if (!existsSync(file)) return { config: DEFAULT_CONNECTION, problem: null };
  // Ler e entender são erros diferentes: pasta com o nome do arquivo, sem permissão ou
  // travado não é "JSON inválido".
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return {
      config: DEFAULT_CONNECTION,
      problem: `Não deu para ler ${file} (${readReason(error)})`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { config: DEFAULT_CONNECTION, problem: `${file} não é um JSON válido` };
  }
  const parsed = parseConnectionConfig(raw);
  return typeof parsed === 'string'
    ? { config: DEFAULT_CONNECTION, problem: `${file}: ${parsed}` }
    : { config: parsed, problem: null };
}
