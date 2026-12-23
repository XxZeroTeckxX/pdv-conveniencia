// Ajustes: o que se mexe de vez em quando, num lugar só, com o menu ao lado.
import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { errorText } from '../api/client.ts';
import { ErrorMessage } from '../components/Message.tsx';
import { hasUnsavedWork } from '../components/unsaved-work.ts';
import { LeaveDialog } from '../components/UnsavedWorkGuard.tsx';
import { useCurrentUser, useSession } from '../session/SessionContext.tsx';

const SECTIONS: readonly { to: string; label: string; adminOnly?: boolean }[] = [
  { to: 'loja', label: 'Loja' },
  { to: 'taxas', label: 'Taxas do cartão' },
  { to: 'backup', label: 'Backup', adminOnly: true },
  { to: 'pin', label: 'Trocar PIN' },
  { to: 'usuarios', label: 'Usuários', adminOnly: true },
  { to: 'historico', label: 'Histórico', adminOnly: true },
  { to: 'app-do-caixa', label: 'App do caixa' },
  { to: 'sobre', label: 'Sobre' },
];

export function SettingsLayout() {
  const admin = useCurrentUser().role === 'admin';
  const { logout } = useSession();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sem rede, "Sair" não fazia nada, calado. Quem entra depois começa no Início.
  const leave = (): void => {
    setAsking(false);
    setError(null);
    logout()
      .then(() => navigate('/', { replace: true }))
      .catch((reason: unknown) => {
        setError(errorText(reason, 'Não consegui sair.'));
      });
  };

  return (
    <div className="page">
      <h1>Ajustes</h1>
      <div className="settings">
        <nav className="settings-menu" aria-label="Ajustes">
          {SECTIONS.filter((section) => admin || section.adminOnly !== true).map((section) => (
            <NavLink key={section.to} to={`/ajustes/${section.to}`}>
              {section.label}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => {
              if (hasUnsavedWork()) setAsking(true);
              else leave();
            }}
          >
            Sair
          </button>
          <ErrorMessage text={error} />
        </nav>
        <Outlet />
      </div>
      {asking && (
        <LeaveDialog
          onLeave={leave}
          onStay={() => {
            setAsking(false);
          }}
        />
      )}
    </div>
  );
}
