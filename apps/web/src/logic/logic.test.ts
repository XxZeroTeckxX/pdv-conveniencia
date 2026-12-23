import { describe, expect, it } from 'vitest';
import { errorFrom } from '../api/client.ts';
import {
  exportReminderText,
  formatSignedQty,
  formatSize,
  formatStock,
  restoredText,
} from './labels.ts';
import { isPinComplete, newPinProblem, PinTyping, pressPinKey } from './pin-entry.ts';

describe('digitação do PIN', () => {
  it('aceita só dígitos, até 4; Backspace apaga; Esc limpa', () => {
    let pin = '';
    for (const key of ['1', 'a', '2', ' ', '3']) pin = pressPinKey(pin, key);
    expect(pin).toBe('123');
    expect(isPinComplete(pin)).toBe(false);
    pin = pressPinKey(pin, 'Backspace');
    expect(pin).toBe('12');
    pin = pressPinKey(pressPinKey(pin, '9'), '8');
    expect(pin).toBe('1298');
    expect(isPinComplete(pin)).toBe(true);
    expect(pressPinKey(pin, '7')).toBe('1298');
    expect(pressPinKey(pin, 'Escape')).toBe('');
  });

  it('um número a mais é sobra da mesma digitação, até uma pausa', () => {
    const typing = new PinTyping();
    expect([0, 300, 600, 900].map((at) => typing.push(at, false))).toEqual(Array(4).fill('use'));
    typing.finish();
    // 22580: o 0 chega com o PIN já entregue.
    expect(typing.push(1200, false)).toBe('ignore');
    expect(typing.push(1500, false)).toBe('ignore');
    expect(typing.push(2300, false)).toBe('use');
    // Quem limpa começa de novo na hora.
    typing.finish();
    typing.restart();
    expect(typing.push(2400, false)).toBe('use');
  });

  it('o leitor não gasta tentativa, nem com uma pausa no 4º número', () => {
    /** O que sobra na tela para virar PIN, com `pause` ms de pausa depois da tecla `after`. */
    const readBy = (after: number, pause: number): string[] => {
      const typing = new PinTyping();
      const sent: string[] = [];
      let typed = '';
      let at = 0;
      let sendAt = Number.POSITIVE_INFINITY;
      Array.from('7896004000015').forEach((digit, index) => {
        at += index === after ? pause : 10;
        if (at >= sendAt) {
          sent.push(typed);
          typing.finish();
          typed = '';
          sendAt = Number.POSITIVE_INFINITY;
        }
        const counts = typing.push(at, sendAt !== Number.POSITIVE_INFINITY);
        if (counts === 'scan') {
          typed = '';
          sendAt = Number.POSITIVE_INFINITY;
        }
        if (counts !== 'use') return;
        typed += digit;
        if (typed.length === 4) sendAt = at + typing.waitMs;
      });
      if (sendAt !== Number.POSITIVE_INFINITY) sent.push(typed);
      return sent;
    };
    for (const pause of [10, 100, 200]) {
      for (let after = 1; after < 13; after += 1) {
        expect(readBy(after, pause), `${String(pause)} ms na tecla ${String(after)}`).toEqual([]);
      }
    }
  });

  it('quem digita depressa não espera mais do que o necessário', () => {
    const typing = new PinTyping();
    for (const at of [0, 90, 180, 270]) typing.push(at, false);
    expect(typing.waitMs).toBe(80);
    // Bateu no 5º número sem querer, logo depois: o PIN vai mesmo assim.
    expect(typing.push(340, true)).toBe('ignore');
  });

  it('PIN novo: 4 números, iguais nas duas vezes', () => {
    expect(newPinProblem('12', '12')).toBe('O PIN precisa ter 4 números.');
    expect(newPinProblem('12a4', '12a4')).toBe('O PIN precisa ter 4 números.');
    expect(newPinProblem('1234', '1243')).toBe('Os dois PINs estão diferentes.');
    expect(newPinProblem('1234', '1234')).toBeNull();
  });
});

describe('textos da interface', () => {
  it('tamanho de arquivo em pt-BR', () => {
    expect(formatSize(500)).toBe('500 B');
    expect(formatSize(1536)).toBe('1,5 KB');
    expect(formatSize(3_500_000)).toBe('3,3 MB');
  });

  it('depois de restaurar: para que dia voltou, com qual PIN entrar e onde está o de antes', () => {
    const restoredCreatedAt = '2020-12-19T23:00:00.000Z';
    const back = 'Pronto: o sistema voltou para a cópia de 19/12/2020, 20:00. ';
    expect(restoredText({ restoredCreatedAt, safetyBackup: 'x_safety_x.zip' })).toBe(
      `${back}Entre com o PIN que valia naquele dia. ` +
        'O que havia antes está guardado em Ajustes › Backup: "Antes de restaurar".',
    );
    expect(restoredText({ restoredCreatedAt, safetyBackup: null })).toBe(
      `${back}Entre com o PIN que valia naquele dia.`,
    );
  });
});

describe('erros da API', () => {
  it('usa o código e a mensagem que o servidor mandou', () => {
    const error = errorFrom(403, {
      error: { code: 'FORBIDDEN', message: 'Só o administrador pode fazer isso.' },
    });
    expect(error).toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Só o administrador pode fazer isso.',
    });
  });

  it('resposta estranha vira uma mensagem genérica com o código HTTP', () => {
    expect(errorFrom(502, null)).toMatchObject({
      code: 'UNEXPECTED',
      message: 'O servidor respondeu com erro (502).',
    });
    expect(errorFrom(500, { error: 'texto' }).code).toBe('UNEXPECTED');
  });
});

describe('lembrete de exportação', () => {
  it('mostra a data do último arquivo para o Drive, que o servidor manda com hora', () => {
    // O servidor manda a data e hora em UTC; 02:30 de 13/12 em UTC é 23:30 de 12/12 na loja.
    expect(
      exportReminderText({ due: true, lastExportAt: '2026-12-13T02:30:44.220Z', days: 7 }),
    ).toBe('A última cópia no Google Drive é de 12/12/2026.');
    expect(exportReminderText({ due: true, lastExportAt: null, days: 7 })).toBe(
      'Falta salvar uma cópia do sistema no Google Drive.',
    );
  });
});

describe('textos do estoque', () => {
  it('quantidades com sinal', () => {
    expect(formatSignedQty(12_000)).toBe('+12');
    expect(formatSignedQty(-3000)).toBe('−3');
    expect(formatSignedQty(0)).toBe('0');
    expect(formatStock(-3000)).toBe('−3');
    expect(formatStock(1_234_000)).toBe('1.234');
  });
});
