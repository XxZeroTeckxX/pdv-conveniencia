// Moldura das telas com alguém dentro: menu lateral, com o que mais se usa primeiro,
// e os avisos no alto da tela (caixa aberto depois da hora, relógio, cópia para o Drive).
import { useCallback, useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { exportReminderText } from '../logic/labels.ts';
import { canQuickSwitch } from '../logic/pending-sale.ts';
import { shortDay } from '../logic/text.ts';
import { useCurrentUser, useSession, useSingleUser } from '../session/SessionContext.tsx';
import { useCashStatus } from './cash-status.ts';
import { CashStatusProvider } from './CashStatusProvider.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { Icon, type IconName } from './Icon.tsx';
import { Overlay } from './Overlay.tsx';
import { PendingSaleBanner } from './PendingSaleBanner.tsx';
import { QuickSwitchOpenContext } from './quick-switch-context.ts';
import { useScrollMemory } from './scroll-memory.ts';
import { hasUnsavedWork } from './unsaved-work.ts';
import { UnsavedWorkGuard } from './UnsavedWorkGuard.tsx';
import { useLoginUsers } from './useLoginUsers.ts';
import { UserPicker } from './UserPicker.tsx';

/** Tecla da troca rápida de usuário. */
export const QUICK_SWITCH_KEY = 'F12';

interface MenuItem {
  to: string;
  label: string;
  icon: IconName;
  /** Outros começos de endereço que são desta área. */
  also?: readonly string[];
}

const MENU: readonly MenuItem[] = [
  { to: '/', label: 'Início', icon: 'home' },
  { to: '/venda', label: 'Vender', icon: 'sell' },
  { to: '/caixa', label: 'Caixa', icon: 'cash', also: ['/vendas'] },
  { to: '/produtos', label: 'Produtos', icon: 'products', also: ['/combos'] },
  { to: '/entrada', label: 'Entrada', icon: 'entry', also: ['/entradas'] },
  { to: '/relatorios', label: 'Relatórios', icon: 'reports' },
];

const MENU_END: readonly MenuItem[] = [
  { to: '/ajuda', label: 'Ajuda', icon: 'help' },
  { to: '/ajustes', label: 'Ajustes', icon: 'settings' },
];

function isActive(item: MenuItem, path: string): boolean {
  if (item.to === '/') return path === '/';
  return [item.to, ...(item.also ?? [])].some(
    (start) => path === start || path.startsWith(`${start}/`),
  );
}

function MenuLink({ item }: { item: MenuItem }) {
  const active = isActive(item, useLocation().pathname);
  return (
    <Link
      to={item.to}
      className={active ? 'active' : ''}
      aria-current={active ? 'page' : undefined}
    >
      <Icon name={item.icon} />
      {item.label}
    </Link>
  );
}

function QuickSwitch({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const list = useLoginUsers();
  const [unsaved] = useState(hasUnsavedWork);
  const done = useCallback(() => {
    onClose();
    void navigate('/');
  }, [navigate, onClose]);
  // O foco vem para a janela: os números digitados vão para o PIN, não para a venda.
  return (
    <Overlay label="Trocar usuário" onEscape={onClose}>
      <div className="card stack">
        <div className="card-header">
          <h2>Trocar usuário</h2>
          <button type="button" onClick={onClose}>
            Fechar <kbd>Esc</kbd>
          </button>
        </div>
        {unsaved && (
          <p className="field-warning">
            O que você mudou nesta tela ainda não foi salvo. Trocando de usuário, isso se perde.
          </p>
        )}
        <UserPicker list={list} onLoggedIn={done} />
      </div>
    </Overlay>
  );
}

/** Relógio do PC fora de hora: só o administrador vê, como o lembrete. */
function ClockBanner() {
  const warning = useSession().info?.admin?.clockWarning;
  if (warning === undefined || warning === null) return null;
  return (
    <div className="reminder-banner" role="alert">
      <strong>O relógio deste PC está errado.</strong> {warning}
    </div>
  );
}

function ExportReminderBanner() {
  const reminder = useSession().info?.admin?.exportReminder;
  if (reminder?.due !== true) return null;
  return (
    <div className="reminder-banner" role="alert">
      {exportReminderText(reminder)} <Link to="/ajustes/backup">Salvar agora</Link>
    </div>
  );
}

/**
 * Aviso de caixa aberto além do fechamento previsto mais a margem, em todas
 * as telas e para todos.
 */
function CashBanner() {
  const open = useCashStatus().status?.open;
  if (open?.overdue !== true) return null;
  return (
    <div className="reminder-banner cash-banner" role="alert">
      <strong>O caixa de {shortDay(open.businessDate).toLowerCase()} ainda está aberto.</strong>{' '}
      <Link to="/caixa/fechar">Fechar o caixa</Link>
    </div>
  );
}

export function Layout() {
  const user = useCurrentUser();
  const path = useLocation().pathname;
  // Com um usuário só não há para quem trocar: nem botão nem F12.
  const singleUser = useSingleUser();
  const [switching, setSwitching] = useState(false);
  useScrollMemory();

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === QUICK_SWITCH_KEY) {
        event.preventDefault();
        // Com venda pendente, a troca espera a venda ser resolvida.
        if (!singleUser && canQuickSwitch(window.localStorage)) setSwitching(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [singleUser]);

  const close = useCallback(() => {
    setSwitching(false);
  }, []);

  return (
    <CashStatusProvider>
      <nav className="rail" aria-label="Menu">
        {MENU.map((item) => (
          <MenuLink key={item.to} item={item} />
        ))}
        <span className="rail-gap" />
        {!singleUser && (
          <button
            type="button"
            className="link"
            title={`${user.name}: trocar usuário (${QUICK_SWITCH_KEY})`}
            onClick={() => {
              if (canQuickSwitch(window.localStorage)) setSwitching(true);
            }}
          >
            <span className="rail-name">{user.name}</span>
          </button>
        )}
        {MENU_END.map((item) => (
          <MenuLink key={item.to} item={item} />
        ))}
      </nav>
      <PendingSaleBanner />
      <CashBanner />
      {user.role === 'admin' && <ClockBanner />}
      {user.role === 'admin' && <ExportReminderBanner />}
      <main className="content">
        <QuickSwitchOpenContext value={switching}>
          {/* Um erro numa tela não derruba o menu: trocar de tela já resolve. */}
          <ErrorBoundary key={path}>
            <Outlet />
          </ErrorBoundary>
        </QuickSwitchOpenContext>
      </main>
      {switching && !singleUser && <QuickSwitch onClose={close} />}
      <UnsavedWorkGuard />
    </CashStatusProvider>
  );
}
