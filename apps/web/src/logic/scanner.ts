// Leitura do leitor de código de barras, reconhecida pelo ritmo. O leitor é um
// teclado que digita muito depressa e termina com Enter (ou Tab, conforme a configuração dele);
// ninguém bate 8 teclas seguidas com menos de 60 ms entre uma e outra. Sabendo que foi o leitor,
// a tela trata a leitura com o cursor em qualquer lugar, e o campo onde ele estava volta a ser o
// que era.
import { isValidGtin } from '@pdv/domain';

/** O menor código de barras de loja (EAN-8). Menos que isso pode ser uma pessoa. */
export const SCAN_MIN_LENGTH = 8;
/** Maior intervalo entre duas teclas do leitor. */
export const SCAN_MAX_GAP_MS = 60;
/**
 * Leitor sem fio ou computador ocupado: às vezes uma tecla demora um pouco mais. A leitura era
 * cortada ali, e a tela abria "Produto novo" com o fim do código de um produto já cadastrado
 *. Quem digita faz uma pausa dessas em quase todas as teclas; o leitor, em poucas.
 * Cada pausa separa dois trechos.
 */
export const SCAN_MAX_PAUSE_MS = 200;
const KEYS_PER_PAUSE = 4;
/** O que o leitor manda no fim. O Tab levava o cursor embora, e nada entrava. */
const END_KEYS = new Set(['Enter', 'Tab']);

export interface ScanKey {
  key: string;
  /** Quando a tecla foi apertada (`event.timeStamp`), e não quando a tela a tratou. */
  at: number;
  /** Tecla segurada: o teclado repete a cada 30 ms, no ritmo de um leitor. */
  repeat: boolean;
  /** Ctrl, Alt ou a tecla do Windows apertada junto. */
  modified: boolean;
}

/** Uma leitura do leitor. */
export interface Scan {
  code: string;
  /** O que estava no campo com o cursor antes da leitura ("3*", um valor, um nome). */
  before: string;
}

/** Uma leitura, e o trecho em que ela começou (os de antes foram digitados pela pessoa). */
export interface FoundScan {
  code: string;
  run: number;
}

/**
 * O que o leitor mandou: o último trecho, com os de antes dele enquanto as pausas parecerem do
 * leitor. Uma tecla sozinha entre duas pausas é de gente. Sobrando dúvida ("2" digitado logo
 * antes da leitura), vale o código com o dígito verificador certo.
 */
function findScan(runs: readonly string[]): FoundScan | null {
  const options: FoundScan[] = [];
  let code = '';
  for (let run = runs.length - 1; run >= 0; run -= 1) {
    const text = runs[run] ?? '';
    if (code !== '' && text.length === 1 && run > 0) break;
    code = text + code;
    const pauses = runs.length - 1 - run;
    if (code.length < SCAN_MIN_LENGTH || pauses * KEYS_PER_PAUSE > code.length) continue;
    options.push({ code, run });
  }
  return options.findLast((option) => isValidGtin(option.code)) ?? options.at(-1) ?? null;
}

/** Acompanha as teclas e diz quando um trecho começa e quando o que passou era uma leitura. */
export class ScanDetector {
  #runs: string[] = [];
  #lastAt = Number.NEGATIVE_INFINITY;

  /**
   * `start`: a tecla começa uma sequência nova; `pause`: começa outro trecho da mesma
   * sequência; `{ code, run }`: a tecla fecha uma leitura.
   */
  push(key: ScanKey): 'start' | 'pause' | FoundScan | null {
    if (key.key === 'Shift') return null; // parte de uma letra maiúscula
    const gap = key.at - this.#lastAt;
    this.#lastAt = key.at;
    const runs = gap <= SCAN_MAX_PAUSE_MS ? this.#runs : [];
    this.#runs = [];
    if (key.repeat || key.modified) return null;
    if (END_KEYS.has(key.key)) return findScan(runs);
    if (key.key.length !== 1) return null;
    const last = gap <= SCAN_MAX_GAP_MS ? runs.pop() : undefined;
    this.#runs = [...runs, (last ?? '') + key.key];
    if (last !== undefined) return null;
    return runs.length === 0 ? 'start' : 'pause';
  }
}

/** Tira do texto do campo o código que o leitor escreveu nele. */
export function withoutScan(value: string, code: string): string {
  const at = value.lastIndexOf(code);
  return at === -1 ? value : value.slice(0, at) + value.slice(at + code.length);
}
