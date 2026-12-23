// Erro inesperado numa tela: em vez de o React desmontar o app todo e deixar a tela
// em branco, mostra o que aconteceu e uma saída. Na venda, a saída limpa o carrinho em
// andamento (que pode ser a causa e voltaria a cada recarga); a venda pendente, que já foi
// finalizada e espera o servidor, nunca é apagada daqui.
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Texto do botão e o que ele faz antes de recarregar (ex.: limpar o carrinho). */
  reset?: { label: string; action: () => void };
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('Erro na tela:', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;
    const { reset } = this.props;
    return (
      <div className="card" role="alert">
        <h2>Algo deu errado nesta tela</h2>
        <p className="form-error">{error.message}</p>
        <div className="actions">
          {reset !== undefined && (
            <button
              type="button"
              className="primary"
              onClick={() => {
                reset.action();
                window.location.reload();
              }}
            >
              {reset.label}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              window.location.reload();
            }}
          >
            Recarregar a tela
          </button>
        </div>
      </div>
    );
  }
}
