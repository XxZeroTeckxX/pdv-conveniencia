// Ouve o teclado do sistema inteiro à procura do leitor. Quando a sequência era
// uma leitura, a tecla do fim (Enter ou Tab) não segue (não envia formulário, não aciona botão
// nem leva o cursor), o campo onde ele estava volta a ser o que era, e o código vai para a tela
// ou janela que estiver por cima. Tela que não espera produto só ignora a leitura.
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import { ScanDetector, withoutScan } from '../logic/scanner.ts';
import { ScannerContext, type ScanHandler } from './scanner-context.ts';

type TextField = HTMLInputElement | HTMLTextAreaElement;

const NOT_TEXT = new Set(['checkbox', 'radio', 'file', 'button', 'submit']);

function textField(element: Element | null): TextField | null {
  if (element instanceof HTMLTextAreaElement) return element;
  if (element instanceof HTMLInputElement && !NOT_TEXT.has(element.type)) return element;
  return null;
}

/** Escreve no campo como se fosse digitado: o estado da tela acompanha. */
function writeField(field: TextField, value: string): void {
  if (field.value === value) return;
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  const property = Object.getOwnPropertyDescriptor(prototype.prototype, 'value');
  property?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

export function ScannerProvider({ children }: { children: ReactNode }) {
  const handlers = useRef<ScanHandler[]>([]);

  useEffect(() => {
    const detector = new ScanDetector();
    // O campo e o que havia nele quando cada trecho começou (o leitor pode fazer pausas).
    let starts: ({ field: TextField; value: string } | null)[] = [];
    const onKey = (event: KeyboardEvent): void => {
      const result = detector.push({
        key: event.key,
        at: event.timeStamp,
        repeat: event.repeat,
        modified: event.ctrlKey || event.altKey || event.metaKey,
      });
      if (result === null) return;
      if (result === 'start' || result === 'pause') {
        if (result === 'start') starts = [];
        const field = textField(document.activeElement);
        starts.push(field === null ? null : { field, value: field.value });
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const { code } = result;
      const start = starts[result.run] ?? null;
      const field = textField(document.activeElement);
      // O foco pode ter ido para outro campo na primeira tecla: lá, tira só o código.
      const before =
        field === null ? '' : field === start?.field ? start.value : withoutScan(field.value, code);
      if (start !== null && start.field !== field) writeField(start.field, start.value);
      if (field !== null) writeField(field, before);
      for (const handler of [...handlers.current].reverse()) {
        if (handler({ code, before }) !== false) return;
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
    };
  }, []);

  const register = useCallback((handler: ScanHandler) => {
    handlers.current.push(handler);
    return () => {
      handlers.current = handlers.current.filter((item) => item !== handler);
    };
  }, []);

  return <ScannerContext value={register}>{children}</ScannerContext>;
}
