// O aviso que a tela anterior mandou junto ("Mercadoria no estoque.") aparece uma vez: some do
// histórico do navegador, para não voltar no F5 nem no Voltar.
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

export function useNotice(): string | null {
  const location = useLocation();
  const navigate = useNavigate();
  const [notice] = useState(() => (location.state as { notice?: string } | null)?.notice ?? null);
  const address = location.pathname + location.search;
  const pending = location.state !== null && notice !== null;
  useEffect(() => {
    if (pending) void navigate(address, { replace: true, state: null });
  }, [pending, address, navigate]);
  return notice;
}
