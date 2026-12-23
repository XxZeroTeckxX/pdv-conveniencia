import type { Environment } from '../api/health.ts';

/** Faixa fixa que deixa claro quando a tela é do ambiente de desenvolvimento. */
export function EnvironmentBanner({ environment }: { environment: Environment | null }) {
  if (environment !== 'development') return null;
  return (
    <div className="environment-banner" role="note">
      Ambiente de teste: nada aqui vale de verdade
    </div>
  );
}
