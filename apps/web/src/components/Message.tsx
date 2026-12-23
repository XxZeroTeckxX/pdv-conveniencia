// Avisos da tela: erro (vermelho) e confirmação (verde). Nada aparece quando não há texto.
export function ErrorMessage({ text }: { text: string | null }) {
  return text === null ? null : (
    <p className="form-error" role="alert">
      {text}
    </p>
  );
}

/** Não deu para carregar: o erro com o botão. "Tente de novo." sem ter onde. */
export function LoadError({ text, onRetry }: { text: string | null; onRetry: () => void }) {
  return text === null ? null : (
    <div className="actions">
      <ErrorMessage text={text} />
      <button type="button" onClick={onRetry}>
        Tentar de novo
      </button>
    </div>
  );
}

export function OkMessage({ text }: { text: string | null }) {
  return text === null ? null : (
    <p className="form-ok" role="status">
      {text}
    </p>
  );
}
