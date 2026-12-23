// Volta para a tela de onde a pessoa veio (com a busca e o período dela); aberta direto pelo
// endereço, vai para a tela da área.
import { useNavigate } from 'react-router';

export function BackLink({ to, label = 'Voltar' }: { to: string; label?: string }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="link"
      onClick={() => {
        const state = window.history.state as { idx?: number } | null;
        if ((state?.idx ?? 0) > 0) void navigate(-1);
        else void navigate(to);
      }}
    >
      {label}
    </button>
  );
}
