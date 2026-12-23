// Janela por cima da tela: título, conteúdo e, no pé, a mensagem de erro e os botões. O pé
// fica sempre à vista, mesmo com a janela mais alta que a tela.
// - Com `onSubmit`, é um formulário: o Enter vai ao campo que falta e, com tudo
//   preenchido, confirma. Sem ele, é uma pergunta: o foco fica na janela, e o Enter não faz
//   nada sem a pessoa escolher.
// - Enquanto o pedido vai (`busy`), nem "Voltar" nem Esc fecham: fechar no meio dava a
//   entender que não gravou, e a pessoa fazia de novo.
import type { ReactNode, SyntheticEvent } from 'react';
import { enterGoesOn } from './enter-stops.ts';
import { ErrorMessage } from './Message.tsx';
import { Overlay } from './Overlay.tsx';

export function Dialog({
  title,
  wide = false,
  busy = false,
  error = null,
  actions,
  backLabel = 'Voltar',
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  wide?: boolean;
  busy?: boolean;
  error?: string | null;
  /** Os botões que confirmam; o de voltar vem sozinho, depois deles. */
  actions: ReactNode;
  backLabel?: string;
  onClose: () => void;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  const className = wide ? 'card form wide' : 'card form';
  const content = (
    <>
      <h2>{title}</h2>
      {children}
      <div className="dialog-foot">
        <ErrorMessage text={error} />
        <div className="actions">
          {actions}
          <button type="button" disabled={busy} onClick={onClose}>
            {backLabel}
          </button>
        </div>
      </div>
    </>
  );
  return (
    <Overlay
      label={title}
      onEscape={() => {
        if (!busy) onClose();
      }}
    >
      {onSubmit === undefined ? (
        <div className={className}>{content}</div>
      ) : (
        <form
          className={className}
          aria-busy={busy}
          onKeyDown={enterGoesOn}
          onSubmit={(event: SyntheticEvent) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {content}
        </form>
      )}
    </Overlay>
  );
}
