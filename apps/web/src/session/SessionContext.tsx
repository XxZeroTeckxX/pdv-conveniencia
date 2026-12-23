// Quem está logado neste PC. Consulta GET /api/session ao abrir; se o servidor estiver fora do
// ar, tenta de novo sozinho. Depois, a cada minuto: o segundo usuário criado no outro computador
// e o acesso que mudou só apareciam ao recarregar, e o app do caixa não tem F5.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { apiGet, apiSend, SESSION_EXPIRED_EVENT, type SessionExpired } from '../api/client.ts';
import type { SessionInfo, SessionUser } from '../api/types.ts';
import { hasUnsavedWork } from '../components/unsaved-work.ts';
import { useRefresh } from '../components/useRefresh.ts';

const RETRY_MS = 3000;
/** Alguém fez o primeiro acesso em outra janela ou no servidor. */
const SETUP_DONE_NOTICE = 'O primeiro acesso já foi feito. Entre com o PIN escolhido nele.';

interface SessionValue {
  info: SessionInfo | null;
  /**
   * A sessão das telas abertas. É a de agora; ou a que caiu com algo por salvar, enquanto a
   * tela espera atrás do PIN.
   */
  held: SessionInfo | null;
  /** A sessão caiu no meio de uma gravação, que não foi feita. */
  lostSave: boolean;
  /** Recado para a tela de entrada: por que ela apareceu, quando deu certo. */
  entryNotice: string | null;
  /** Ainda não deu para consultar o servidor. */
  loading: boolean;
  /** `background`: a tela perguntando sozinha, que não conta como uso. */
  refresh: (background?: boolean) => Promise<void>;
  login: (userId: number, pin: string) => Promise<SessionUser>;
  logout: () => Promise<void>;
  /** Volta à tela de entrada, com o recado. O que estava aberto não vale mais. */
  enterAgain: (notice: string) => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

/** Sem mudança, fica o mesmo objeto: as telas não se redesenham a cada consulta. */
function newer(now: SessionInfo | null, next: SessionInfo): SessionInfo {
  return now !== null && JSON.stringify(now) === JSON.stringify(next) ? now : next;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [held, setHeld] = useState<SessionInfo | null>(null);
  const [lostSave, setLostSave] = useState(false);
  const [entryNotice, setEntryNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);
  const asking = useRef(0);
  const neededSetup = useRef(false);

  const refresh = useCallback(async (background = false) => {
    // A tela perguntando sozinha não passa na frente de quem acabou de entrar ou de sair.
    if (background && asking.current > 0) return;
    request.current += 1;
    const mine = request.current;
    if (!background) asking.current += 1;
    const next = await apiGet<SessionInfo>('/api/session', { background }).finally(() => {
      if (!background) asking.current -= 1;
    });
    // Fora de ordem, a resposta de antes de entrar traria de volta a tela do PIN.
    if (mine !== request.current) return;
    if (neededSetup.current && !next.setup.needed) setEntryNotice(SETUP_DONE_NOTICE);
    neededSetup.current = next.setup.needed;
    setInfo((now) => newer(now, next));
    if (next.user !== null) {
      setLostSave(false);
      setEntryNotice(null);
    }
    setHeld((now) => {
      const unsaved = hasUnsavedWork();
      if (next.user === null) return unsaved ? now : null;
      // Outra aba trocou de usuário: o que esta tem por salvar espera a pessoa voltar a ela.
      const other = (now?.user ?? null) !== null && now?.user?.id !== next.user.id;
      return background && other && unsaved ? now : newer(now, next);
    });
    setLoading(false);
  }, []);
  useRefresh(() => {
    refresh(true).catch(() => undefined);
  });

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (): Promise<void> => {
      try {
        await refresh();
      } catch {
        if (!stopped) timer = setTimeout(() => void load(), RETRY_MS);
      }
    };
    void load();
    // A sessão caiu por falta de uso (o administrador com outros usuários, em 30 min; os
    // demais, em 12 h): volta para o login.
    const expired = (event: Event): void => {
      if ((event as SessionExpired).detail.lostSave) setLostSave(true);
      void refresh().catch(() => undefined);
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, expired);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener(SESSION_EXPIRED_EVENT, expired);
    };
  }, [refresh]);

  const login = useCallback(
    async (userId: number, pin: string) => {
      const { user } = await apiSend<{ user: SessionUser }>('POST', '/api/session/login', {
        userId,
        pin,
      });
      await refresh();
      return user;
    },
    [refresh],
  );

  const logout = useCallback(async () => {
    await apiSend('POST', '/api/session/logout', undefined, { saves: false });
    await refresh();
    setHeld(null);
  }, [refresh]);

  const enterAgain = useCallback(
    async (notice: string) => {
      setEntryNotice(notice);
      await refresh();
      setHeld(null);
    },
    [refresh],
  );

  const value = useMemo(
    () => ({ info, held, lostSave, entryNotice, loading, refresh, login, logout, enterAgain }),
    [info, held, lostSave, entryNotice, loading, refresh, login, logout, enterAgain],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Para as telas abertas, a sessão é a delas, mesmo que tenha caído e estejam esperando o PIN. */
export function HeldSession({ info, children }: { info: SessionInfo; children: ReactNode }) {
  const session = useSession();
  const value = useMemo(() => ({ ...session, info }), [session, info]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (value === null) throw new Error('useSession fora do SessionProvider');
  return value;
}

/** Usuário único: um só usuário ativo; a troca de usuário não aparece. */
export function useSingleUser(): boolean {
  return useSession().info?.singleUser === true;
}

/** Usuário logado (as telas internas só aparecem com alguém logado). */
export function useCurrentUser(): SessionUser {
  const user = useSession().info?.user;
  if (!user) throw new Error('Nenhum usuário logado');
  return user;
}
