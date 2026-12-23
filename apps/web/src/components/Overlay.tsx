// Moldura de toda janela por cima da tela. Enquanto ela está aberta, o teclado é dela:
// - o Tab não sai para a tela de trás, e um clique no vazio não tira o cursor do campo;
// - sem campo, o foco fica na própria janela: o Enter não aciona o botão que a abriu;
// - a leitura do leitor não vaza para a tela de trás; quem quer tratar passa `onScan`;
// - ao fechar, o foco volta para onde estava.
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useScanner, type ScanHandler } from './scanner-context.ts';

const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), ' +
  'textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

const ignore = (): undefined => undefined;

/** A janela mais de cima? (A troca de usuário, F12, pode abrir sobre outra.) */
function isOnTop(node: HTMLElement): boolean {
  return [...document.querySelectorAll('.overlay')].at(-1) === node;
}

export function Overlay({
  label,
  onEscape,
  onScan = ignore,
  children,
}: {
  label: string;
  onEscape?: () => void;
  onScan?: ScanHandler;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Antes de a janela montar: o autoFocus dela muda o foco logo em seguida.
  const [opener] = useState(() => document.activeElement);
  useScanner(onScan);

  useLayoutEffect(() => {
    const node = ref.current;
    // O campo com autoFocus já pegou o foco; sem ele, o foco vem para a janela.
    if (node !== null && !node.contains(document.activeElement)) node.focus();
    return () => {
      // Depois de a janela sair mesmo da tela, e se ninguém mais pegou o foco.
      queueMicrotask(() => {
        const free = document.activeElement === null || document.activeElement === document.body;
        if (node?.isConnected === true || !free) return;
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      });
    };
  }, [opener]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const node = ref.current;
    // (Escondida atrás do PIN, com a sessão caída, também não é com ela.)
    if (node === null || node.getClientRects().length === 0 || !isOnTop(node)) return;
    if (event.key === 'Escape' && onEscape !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
    } else if (event.key === 'Tab') {
      const items = [...node.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (item) => item.getClientRects().length > 0,
      );
      const active = document.activeElement;
      const edge = event.shiftKey ? items[0] : items.at(-1);
      const inside = active !== node && node.contains(active);
      if (inside && active !== edge) return;
      event.preventDefault();
      (event.shiftKey ? items.at(-1) : items[0])?.focus();
    }
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent): void => {
      onKey(event);
    };
    window.addEventListener('keydown', listener, true);
    return () => {
      window.removeEventListener('keydown', listener, true);
    };
  }, []);

  const keepFocus = (event: MouseEvent): void => {
    if ((event.target as Element).closest(`${FOCUSABLE}, label`) === null) event.preventDefault();
  };

  return (
    <div
      ref={ref}
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      tabIndex={-1}
      onMouseDown={keepFocus}
    >
      {children}
    </div>
  );
}
