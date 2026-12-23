// Foco que se perde na venda: um clique fora do campo deixava o leitor e
// as teclas do pagamento sem efeito, sem aviso.
import { describe, expect, it } from 'vitest';
import { isNumpadOff, isTypingTag, shouldReclaimFocus } from './focus.ts';

const key = (name: string, ctrlKey = false) => ({
  key: name,
  ctrlKey,
  altKey: false,
  metaKey: false,
});

describe('foco da venda', () => {
  it('com o foco "no nada" (clique fora), a leitura e as teclas do pagamento voltam ao campo', () => {
    for (const name of ['7', 'a', ',', 'Enter', 'Backspace', 'F6', 'F9']) {
      expect(shouldReclaimFocus(key(name), 'BODY')).toBe(true);
      expect(shouldReclaimFocus(key(name), 'TD')).toBe(true);
    }
  });

  it('não rouba o foco de um campo de digitar, nem atalhos com Ctrl, nem Tab e F12', () => {
    expect(shouldReclaimFocus(key('7'), 'INPUT')).toBe(false);
    expect(shouldReclaimFocus(key('c', true), 'BODY')).toBe(false);
    expect(shouldReclaimFocus(key('Tab'), 'BODY')).toBe(false);
    expect(shouldReclaimFocus(key('F12'), 'BODY')).toBe(false);
    expect(isTypingTag('input')).toBe(true);
    expect(isTypingTag('BUTTON')).toBe(false);
  });

  it('teclado numérico com o Num Lock desligado', () => {
    expect(isNumpadOff({ key: 'Delete', code: 'NumpadDecimal' })).toBe(true);
    expect(isNumpadOff({ key: 'Clear', code: 'Numpad5' })).toBe(true);
    expect(isNumpadOff({ key: ',', code: 'NumpadDecimal' })).toBe(false);
    expect(isNumpadOff({ key: '5', code: 'Numpad5' })).toBe(false);
    expect(isNumpadOff({ key: 'Enter', code: 'NumpadEnter' })).toBe(false);
    expect(isNumpadOff({ key: 'Delete', code: 'Delete' })).toBe(false);
  });

  it('num botão, Enter e espaço são do botão; o leitor (dígitos) volta ao campo', () => {
    expect(shouldReclaimFocus(key('Enter'), 'BUTTON')).toBe(false);
    expect(shouldReclaimFocus(key(' '), 'BUTTON')).toBe(false);
    expect(shouldReclaimFocus(key('F6'), 'A')).toBe(false);
    expect(shouldReclaimFocus(key('7'), 'BUTTON')).toBe(true);
  });
});
