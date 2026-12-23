// Digitação do PIN no teclado numérico da tela ou no teclado do PC, e o PIN novo digitado
// duas vezes.
import { isValidPin, PIN_LENGTH } from '@pdv/domain';
import { SCAN_MAX_GAP_MS, SCAN_MAX_PAUSE_MS } from './scanner.ts';

/** Próximo PIN depois de uma tecla: dígito acrescenta, Backspace apaga, Escape limpa. */
export function pressPinKey(pin: string, key: string): string {
  if (/^\d$/.test(key)) return pin.length < PIN_LENGTH ? pin + key : pin;
  if (key === 'Backspace') return pin.slice(0, -1);
  if (key === 'Escape') return '';
  return pin;
}

export function isPinComplete(pin: string): boolean {
  return pin.length === PIN_LENGTH;
}

/** Até quanto depois da última tecla um número ainda é da mesma digitação. */
const SAME_TYPING_MS = 700;

/**
 * Quais teclas contam para o PIN, pelo ritmo delas.
 *
 * - O leitor também é um teclado: um produto passado na tela do PIN virava três tentativas
 *   erradas, e duas leituras travavam a entrada. Por isso o 4º número espera um
 *   instante (`waitMs`): se vier outro logo atrás, era o leitor, e nada daquilo conta. No ritmo
 *   do leitor, a espera cobre também uma pausa dele.
 * - O que vem logo atrás do PIN já entregue é sobra da mesma digitação. Um número que saía duas
 *   vezes ficava na tela, e cada PIN certo seguinte ia errado, até travar.
 */
export class PinTyping {
  #lastAt = Number.NEGATIVE_INFINITY;
  #scanGap = SCAN_MAX_GAP_MS;
  #over = false;

  /** `waiting`: o 4º número já foi digitado e está esperando. */
  push(at: number, waiting: boolean): 'use' | 'ignore' | 'scan' {
    const gap = at - this.#lastAt;
    this.#lastAt = at;
    if (waiting) {
      if (gap > this.#scanGap) return 'ignore';
      this.#over = true;
      return 'scan';
    }
    this.#scanGap = gap <= SCAN_MAX_GAP_MS ? SCAN_MAX_PAUSE_MS : SCAN_MAX_GAP_MS;
    if (gap > SAME_TYPING_MS) this.#over = false;
    return this.#over ? 'ignore' : 'use';
  }

  /** Quanto o 4º número espera antes de o PIN ir. */
  get waitMs(): number {
    return this.#scanGap + 20;
  }

  /** O PIN foi entregue: o resto desta digitação não é outro PIN. */
  finish(): void {
    this.#over = true;
  }

  /** A pessoa limpou o que digitou: o próximo número já vale. */
  restart(): void {
    this.#over = false;
  }
}

/** O que há de errado com um PIN novo; `null` quando está certo. */
export function newPinProblem(pin: string, repeat: string): string | null {
  if (!isValidPin(pin)) return 'O PIN precisa ter 4 números.';
  return pin === repeat ? null : 'Os dois PINs estão diferentes.';
}
