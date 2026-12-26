import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type Session, type User } from './api.js';

const KEY = 'krikbuzz.token';

export interface SessionState {
  user: User | null;
  token: string | null;
  start: (s: Session) => void;
  end: () => void;
  /** Opens the login form, for actions that need an account. */
  askLogin: () => void;
  loginAsked: number;
}

export function useSession(): SessionState {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(KEY));
  const [user, setUser] = useState<User | null>(null);
  const [loginAsked, setLoginAsked] = useState(0);
  const askLogin = useCallback(() => setLoginAsked((n) => n + 1), []);

  const end = useCallback(() => {
    localStorage.removeItem(KEY);
    setToken(null);
    setUser(null);
  }, []);

  useEffect(() => {
    if (!token || user) return;
    let cancelled = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    const check = () => api.me(token).then(
      (r) => !cancelled && setUser(r.user),
      // Only a refused token logs the fan out. Without a signal, keep asking.
      (err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) end();
        else again = setTimeout(check, 5000);
      },
    );
    void check();
    return () => {
      cancelled = true;
      clearTimeout(again);
    };
  }, [token, user, end]);

  const start = useCallback((s: Session) => {
    localStorage.setItem(KEY, s.token);
    setToken(s.token);
    setUser(s.user);
  }, []);
  return { user, token, start, end, askLogin, loginAsked };
}

export function AccountMenu({ session }: { session: SessionState }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const logOut = useRef<HTMLButtonElement>(null);
  const justLoggedIn = useRef(false);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!session.loginAsked) return;
    setMode('login');
    setError(null);
    dialog.current?.showModal();
  }, [session.loginAsked]);

  // The form disappears on login, so keyboard users are moved to what replaced it.
  useEffect(() => {
    if (session.user && justLoggedIn.current) logOut.current?.focus();
    justLoggedIn.current = false;
  }, [session.user]);

  // Without a signal the name can't be fetched, but the fan is still logged in.
  if (session.token) {
    return (
      <div className="account">
        {session.user && <span className="me">{session.user.name}</span>}
        <button ref={logOut} className="button on-board" onClick={session.end}>Log out</button>
      </div>
    );
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get('email')).trim();
    const password = String(form.get('password'));
    setBusy(true);
    setError(null);
    try {
      justLoggedIn.current = true;
      session.start(
        mode === 'login'
          ? await api.login({ email, password })
          : await api.signup({ email, password, name: String(form.get('name')).trim() }),
      );
    } catch (err) {
      justLoggedIn.current = false;
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const signup = mode === 'signup';

  return (
    <div className="account">
      <button className="button on-board" onClick={session.askLogin}>Log in</button>
      <dialog ref={dialog} aria-labelledby="account-title" onClick={(e) => e.target === dialog.current && dialog.current.close()}>
        <form onSubmit={submit}>
          <h2 id="account-title">{signup ? 'Create account' : 'Log in'}</h2>
          {signup && <label>Name<input name="name" autoComplete="nickname" required maxLength={50} /></label>}
          <label>Email<input name="email" type="email" autoComplete="email" required /></label>
          <label>
            Password
            <input name="password" type="password" autoComplete={signup ? 'new-password' : 'current-password'} required minLength={signup ? 8 : undefined} aria-describedby={signup ? 'pw-hint' : undefined} />
            {signup && <small id="pw-hint">At least 8 characters</small>}
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="button primary" disabled={busy}>{signup ? 'Create account' : 'Log in'}</button>
          <div className="form-foot">
            <button type="button" className="link" onClick={() => { setMode(signup ? 'login' : 'signup'); setError(null); }}>
              {signup ? 'I already have an account' : 'Create an account instead'}
            </button>
            <button type="button" className="link" onClick={() => dialog.current?.close()}>Close</button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
