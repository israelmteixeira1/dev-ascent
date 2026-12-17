import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import type { SessionUser } from '@devascent/domain';
import { api, ApiError, bindSessionUser, isBoundSessionUser } from '../api/client';
import styles from '../pages/pages.module.css';

type Session = {
  status: 'loading' | 'signed-in' | 'signed-out' | 'unavailable';
  user: SessionUser | null;
  expired?: boolean;
  /** True once the server ended the session; false if it could not, and the user stays signed in. */
  signOut: () => Promise<boolean | null>;
  signOutPending: boolean;
  registerSignOutGuard?: (guard: () => Promise<boolean>) => () => void;
  /** A request answered 401: the session ended while the app was open. */
  expire: () => void;
};

const SessionContext = createContext<Session | null>(null);

/** Asks the API once who is signed in. The session itself lives in an httpOnly cookie. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Pick<Session, 'status' | 'user'>>({ status: 'loading', user: null });

  const signOutGuard = useRef<(() => Promise<boolean>) | null>(null);
  const signOutInFlight = useRef(false);
  const [signOutPending, setSignOutPending] = useState(false);
  const registerSignOutGuard = useCallback((guard: () => Promise<boolean>) => {
    signOutGuard.current = guard;
    return () => {
      if (signOutGuard.current === guard) signOutGuard.current = null;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api<{ user: SessionUser }>('/api/me', { signal: controller.signal, bootstrap: true }).then(
      ({ user }) => {
        if (controller.signal.aborted) return;
        bindSessionUser(user.id);
        setState({ status: 'signed-in', user });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setState({
            status: error instanceof ApiError && error.status === 401 ? 'signed-out' : 'unavailable',
            user: null,
          });
      },
    );
    return () => controller.abort();
  }, []);

  const [expired, setExpired] = useState(false);
  const expire = useCallback(() => {
    setExpired(true);
    setState({ status: 'signed-out', user: null });
  }, []);

  const signOut = useCallback(async () => {
    const userId = state.user?.id;
    if (!userId || !isBoundSessionUser(userId) || signOutInFlight.current) return null;
    signOutInFlight.current = true;
    setSignOutPending(true);
    try {
      if (signOutGuard.current && !(await signOutGuard.current())) return null;
      if (!isBoundSessionUser(userId)) return null;
      try {
        await api('/api/auth/logout', { method: 'POST' });
      } catch (error) {
        if (!isBoundSessionUser(userId)) return null;
        if (error instanceof ApiError && error.status === 401) {
          expire();
          return null;
        }
        // The cookie and the session row may still be valid: never pretend the user left.
        return false;
      }
      if (!isBoundSessionUser(userId)) return null;
      setState({ status: 'signed-out', user: null });
      return true;
    } finally {
      signOutInFlight.current = false;
      setSignOutPending(false);
    }
  }, [state.user, expire]);

  const value = useMemo(
    () => ({ ...state, signOut, signOutPending, expire, expired, registerSignOutGuard }),
    [state, signOut, signOutPending, expire, expired, registerSignOutGuard],
  );
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('useSession needs a SessionProvider');
  return session;
}

/** Layout route: renders the page only with a session, otherwise the login page with the way back. */
export function RequireAuth() {
  const session = useSession();
  const location = useLocation();
  if (session.status === 'loading') {
    return (
      <main className={styles.page}>
        <p className={styles.notice} role="status">
          Loading…
        </p>
      </main>
    );
  }
  if (session.status === 'unavailable')
    return (
      <main className={styles.page}>
        <p role="alert">Session could not be checked. Reload the page to try again.</p>
      </main>
    );
  if (session.status === 'signed-out') {
    const next = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  return <Outlet />;
}
