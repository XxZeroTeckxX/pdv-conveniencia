import { describe, expect, it } from 'vitest';
import { ScanDetector, withoutScan, type ScanKey } from './scanner.ts';

const EAN = '7891000100103';
/** As teclas de um código, com o Enter que o leitor manda no fim. */
const scan = (code: string): string[] => [...Array.from(code), 'Enter'];

/** Bate as teclas com o intervalo dado e devolve o que o detector disse de cada uma. */
function type(
  detector: ScanDetector,
  keys: readonly string[],
  gap: number,
  start = 1000,
  extra: Partial<ScanKey> = {},
): ReturnType<ScanDetector['push']>[] {
  return keys.map((key, index) =>
    detector.push({ key, at: start + index * gap, repeat: false, modified: false, ...extra }),
  );
}

describe('leitura reconhecida pelo ritmo das teclas', () => {
  it.each([1, 10, 40])('leitor com %i ms entre as teclas', (gap) => {
    const results = type(new ScanDetector(), scan(EAN), gap);
    expect(results[0]).toBe('start');
    expect(results.at(-1)).toEqual({ code: EAN, run: 0 });
    expect(results.slice(1, -1).every((result) => result === null)).toBe(true);
  });

  it('pessoa digitando o mesmo código, até bem depressa, não é leitura', () => {
    for (const gap of [70, 120, 300]) {
      expect(type(new ScanDetector(), scan(EAN), gap).at(-1)).toBeNull();
    }
  });

  it('código curto digitado e tecla segurada não são leitura', () => {
    expect(type(new ScanDetector(), scan('1234567'), 5).at(-1)).toBeNull();
    const held = type(new ScanDetector(), Array<string>(20).fill('0'), 30, 0, { repeat: true });
    expect(held.every((result) => result === null)).toBe(true);
  });

  it('"3*" digitado antes não entra na leitura', () => {
    const detector = new ScanDetector();
    type(detector, ['3', '*'], 200, 0);
    const results = type(detector, scan(EAN), 5, 2000);
    expect(results[0]).toBe('start');
    expect(results.at(-1)).toEqual({ code: EAN, run: 0 });
  });

  it('duas leituras coladas são duas; a segunda não herda a primeira', () => {
    const detector = new ScanDetector();
    const results = type(detector, [...scan(EAN), ...scan('78933331')], 5);
    expect(results.filter((result) => result !== null && result !== 'start')).toEqual([
      { code: EAN, run: 0 },
      { code: '78933331', run: 0 },
    ]);
  });

  it('letras maiúsculas (Shift) e hífen de um QR Code continuam a mesma leitura', () => {
    const keys = ['Shift', 'A', 'B', '-', '1', '2', '3', '4', '5', '6', 'Enter'];
    expect(type(new ScanDetector(), keys, 5).at(-1)).toEqual({ code: 'AB-123456', run: 0 });
  });

  /** As teclas do código a 5 ms uma da outra, com `pause` ms antes de cada posição dada. */
  const withPauses = (code: string, positions: readonly number[], pause: number): unknown => {
    const detector = new ScanDetector();
    let at = 1000;
    return scan(code)
      .map((key, index) => {
        at += positions.includes(index) ? pause : 5;
        return detector.push({ key, at, repeat: false, modified: false });
      })
      .at(-1);
  };

  it('pausas no meio não cortam o código', () => {
    for (const position of [1, 4, 5, 9, 13]) {
      expect(withPauses(EAN, [position], 80)).toEqual({ code: EAN, run: 0 });
    }
    expect(withPauses(EAN, [1, 4, 8], 150)).toEqual({ code: EAN, run: 0 });
    expect(withPauses('CERVEJA-LATA', [7], 150)).toEqual({ code: 'CERVEJA-LATA', run: 0 });
    // Pausas demais: é gente digitando.
    expect(withPauses(EAN, [1, 3, 5, 7, 9, 11], 150)).toBeNull();
    // Pausa comprida: o que veio antes era outra coisa.
    expect(withPauses(EAN, [4], 400)).toEqual({ code: EAN.slice(4), run: 0 });
  });

  it('o que foi digitado logo antes não entra no código', () => {
    // `run` diz em que trecho a leitura começou: o campo volta ao que era ali.
    for (const [typed, run] of [
      ['2', 1],
      ['3*', 2],
      ['78902', 5],
      ['Bala', 4],
    ] as const) {
      const detector = new ScanDetector();
      type(detector, Array.from(typed), 90, 0);
      const results = type(detector, scan(EAN), 5, typed.length * 90);
      expect(results[0]).toBe('pause');
      expect(results.at(-1)).toEqual({ code: EAN, run });
    }
    // Também com uma pausa do leitor no meio.
    expect(withPauses(`2${EAN}`, [1, 6], 100)).toEqual({ code: EAN, run: 1 });
  });

  it('leitor configurado para terminar com Tab', () => {
    const keys = [...Array.from(EAN), 'Tab'];
    expect(type(new ScanDetector(), keys, 5).at(-1)).toEqual({ code: EAN, run: 0 });
    expect(type(new ScanDetector(), keys, 120).at(-1)).toBeNull();
  });

  it('Esc, Backspace ou Ctrl no meio desfazem a sequência', () => {
    for (const key of ['Escape', 'Backspace']) {
      const keys = [...Array.from('78910001'), key, ...scan('00103')];
      expect(type(new ScanDetector(), keys, 5).at(-1)).toBeNull();
    }
    expect(type(new ScanDetector(), scan(EAN), 5, 0, { modified: true }).at(-1)).toBeNull();
  });

  it('o campo volta a ser o que era', () => {
    expect(withoutScan(`24${EAN}`, EAN)).toBe('24');
    expect(withoutScan(`2${EAN}4`, EAN)).toBe('24');
    expect(withoutScan('24', EAN)).toBe('24');
  });
});
