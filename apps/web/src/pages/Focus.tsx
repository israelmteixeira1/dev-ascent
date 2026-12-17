import { useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker } from 'react-router';
import { focusStateSchema, type Focus, type FocusState } from '@devascent/domain';
import { api, ApiError } from '../api/client';
import { useSession } from '../auth/session';

type View = {
  id: object | null;
  remote: FocusState | null;
  draft: Focus;
  status: string;
  busy: boolean;
  uncertain: boolean;
};
const label = (value: Focus) => (value === null ? 'None' : value === 'arena' ? 'Arena' : 'Flashcards');

export function FocusPanel({
  track,
  onFocus,
}: {
  track: string;
  onFocus: (track: string, value: FocusState | null) => void;
}) {
  const { user, expire, registerSignOutGuard, signOutPending } = useSession();
  const identity = `${user?.id}:${track}`;
  const id = useMemo(() => ({ identity }), [identity]);
  const token = useRef<object | null>(null);
  const generation = useRef(0);
  const drafts = useRef(new Map<string, Focus>());
  const [workKeys, setWorkKeys] = useState<Set<string>>(() => new Set());
  function markWork(key: string, value: boolean) {
    setWorkKeys((previous) => {
      const next = new Set(previous);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });
  }
  const pending = useRef(new Map<string, { focus: Focus; expectedVersion: number }>());
  const controller = useRef<AbortController | null>(null);
  const [retryFocused, setRetryFocused] = useState<'save' | 'focus' | null>(null);
  const [view, setView] = useState<View>({
    id: null,
    remote: null,
    draft: null,
    status: '',
    busy: true,
    uncertain: false,
  });
  const current = view.id === id ? view : { id, remote: null, draft: null, status: '', busy: true, uncertain: false };
  const prefix = `${user?.id}:`;
  const hasWork = !!user && [...workKeys].some((key) => key.startsWith(prefix));
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const signOutDecision = useRef<((proceed: boolean) => void) | null>(null);
  useEffect(() => {
    if (!hasWork || !registerSignOutGuard) return;
    const unregister = registerSignOutGuard(
      () =>
        new Promise<boolean>((resolve) => {
          if (signOutDecision.current) {
            resolve(false);
            return;
          }
          signOutDecision.current = resolve;
          setConfirmSignOut(true);
        }),
    );
    return () => {
      unregister();
      signOutDecision.current?.(false);
      signOutDecision.current = null;
      setConfirmSignOut(false);
    };
  }, [hasWork, prefix, registerSignOutGuard]);
  function decideSignOut(proceed: boolean) {
    signOutDecision.current?.(proceed);
    signOutDecision.current = null;
    setConfirmSignOut(false);
  }
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (!hasWork) return false;
    const currentParams = new URLSearchParams(currentLocation.search);
    const nextParams = new URLSearchParams(nextLocation.search);
    const trackChanged = currentParams.get('track') !== nextParams.get('track');
    currentParams.delete('track');
    nextParams.delete('track');
    return !(
      trackChanged &&
      currentLocation.pathname === nextLocation.pathname &&
      currentLocation.hash === nextLocation.hash &&
      currentParams.toString() === nextParams.toString()
    );
  });
  useEffect(() => {
    if (!hasWork) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasWork]);

  useEffect(() => {
    const abort = new AbortController();
    const operation = ++generation.current;
    token.current = id;
    controller.current = abort;
    const cleanup = () => {
      generation.current++;
      controller.current?.abort();
      abort.abort();
    };
    onFocus(track, null);
    if (pending.current.has(identity)) {
      setView({
        id,
        remote: null,
        draft: pending.current.get(identity)!.focus,
        status: 'Save could not be confirmed. Retry the same save.',
        busy: false,
        uncertain: true,
      });
      return cleanup;
    }
    setView({
      id,
      remote: null,
      draft: drafts.current.get(identity) ?? null,
      status: 'Loading focus…',
      busy: true,
      uncertain: false,
    });
    api<unknown>(`/api/focus?${new URLSearchParams({ track })}`, { signal: abort.signal })
      .then((data) => {
        if (
          abort.signal.aborted ||
          token.current !== id ||
          generation.current !== operation ||
          pending.current.has(identity)
        )
          return;
        const remote = focusStateSchema.parse(data);
        setView({
          id,
          remote,
          draft: drafts.current.has(identity) ? drafts.current.get(identity)! : remote.focus,
          status: '',
          busy: false,
          uncertain: false,
        });
        onFocus(track, remote);
      })
      .catch((error: unknown) => {
        if (abort.signal.aborted || token.current !== id || generation.current !== operation) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setView((v) => ({ ...v, busy: false, status: 'Focus could not be loaded.' }));
      });
    return cleanup;
  }, [identity, id, track, expire, onFocus]);

  async function readCurrent(reason: string, reconcile = false) {
    const abort = new AbortController();
    const operation = ++generation.current;
    controller.current = abort;
    setView((v) => ({ ...v, busy: true, status: 'Checking current focus…' }));
    try {
      const remote = focusStateSchema.parse(
        await api<unknown>(`/api/focus?${new URLSearchParams({ track })}`, { signal: abort.signal }),
      );
      if (
        abort.signal.aborted ||
        token.current !== id ||
        generation.current !== operation ||
        (pending.current.has(identity) && !reconcile)
      )
        return;
      if (reconcile) pending.current.delete(identity);
      onFocus(track, remote);
      setView((v) => ({
        ...v,
        remote,
        draft: drafts.current.has(identity) ? drafts.current.get(identity)! : remote.focus,
        busy: false,
        status: reason,
        uncertain: false,
      }));
    } catch (error) {
      if (abort.signal.aborted || token.current !== id || generation.current !== operation) return;
      if (error instanceof ApiError && error.status === 401) expire();
      else
        setView((v) => ({
          ...v,
          remote: null,
          busy: false,
          status: 'Focus could not be checked. Your choice is retained; try again.',
        }));
    }
  }
  async function save(retry = false) {
    if (current.busy || signOutPending) return;
    const existing = pending.current.get(identity);
    if (retry ? !existing : !!existing || !current.remote) return;
    const tuple = existing ?? { focus: current.draft, expectedVersion: current.remote!.version };
    pending.current.set(identity, tuple);
    drafts.current.set(identity, tuple.focus);
    markWork(identity, true);
    const abort = new AbortController();
    const operation = ++generation.current;
    controller.current = abort;
    onFocus(track, null);
    setView((v) => ({ ...v, busy: true, uncertain: true, status: 'Saving focus…' }));
    try {
      const remote = focusStateSchema.parse(
        await api<unknown>(`/api/focus?${new URLSearchParams({ track })}`, {
          method: 'PUT',
          body: tuple,
          signal: abort.signal,
        }),
      );
      if (abort.signal.aborted || token.current !== id || generation.current !== operation) return;
      if (retry) {
        await readCurrent('Current focus checked. Review your choice before saving.', true);
      } else {
        pending.current.delete(identity);
        drafts.current.delete(identity);
        markWork(identity, false);
        onFocus(track, remote);
        setView({ id, remote, draft: remote.focus, busy: false, uncertain: false, status: 'Focus saved.' });
      }
    } catch (error) {
      if (abort.signal.aborted || token.current !== id || generation.current !== operation) return;
      if (error instanceof ApiError && error.status === 401) {
        expire();
      } else if (error instanceof ApiError && error.status === 409) {
        await readCurrent(
          'Focus changed elsewhere. Review the current focus and explicitly save your choice or use the current value.',
          true,
        );
      } else {
        setView((v) => ({
          ...v,
          remote: null,
          busy: false,
          status: 'Save could not be confirmed. Retry the same save.',
        }));
      }
    }
  }
  useEffect(() => () => controller.current?.abort(), [id]);
  return (
    <div>
      {confirmSignOut && (
        <div role="alert">
          Your focus choices have not been confirmed. A pending save may still take effect even if you sign out. Sign
          out and lose local choices?
          <button type="button" onClick={() => decideSignOut(false)}>
            Stay signed in
          </button>
          <button type="button" onClick={() => decideSignOut(true)}>
            Sign out anyway
          </button>
        </div>
      )}
      {blocker.state === 'blocked' && (
        <div role="alert">
          Your focus choices have not been confirmed. A pending save may still take effect. Leave and lose local
          choices?
          <button type="button" onClick={() => blocker.reset()}>
            Stay
          </button>
          <button type="button" onClick={() => blocker.proceed()}>
            Leave
          </button>
        </div>
      )}
      <h3>Optional focus</h3>
      <p>
        Focus only guides recommendations when activities have equal priority. It does not change your progress or
        track.
      </p>
      {current.remote && (
        <p>
          Current focus: {label(current.remote.focus)} (version {current.remote.version})
        </p>
      )}
      <label>
        Focus{' '}
        <select
          value={current.draft ?? 'none'}
          disabled={current.busy || current.uncertain || signOutPending}
          onChange={(event) => {
            const draft = event.target.value === 'none' ? null : (event.target.value as Focus);
            drafts.current.set(identity, draft);
            markWork(identity, true);
            setView((v) => ({ ...v, draft, status: '' }));
          }}
        >
          <option value="none">{current.remote ? 'None' : 'None (local choice; server unknown)'}</option>
          <option value="flashcards">Flashcards</option>
          <option value="arena">Arena</option>
        </select>
      </label>{' '}
      <button
        type="button"
        disabled={current.busy || !current.remote || current.uncertain || signOutPending}
        onClick={() => {
          void save();
        }}
      >
        Save focus
      </button>{' '}
      {current.remote && (
        <button
          type="button"
          disabled={current.busy || current.uncertain || signOutPending}
          onClick={() => {
            drafts.current.delete(identity);
            markWork(identity, false);
            setView((v) => ({ ...v, draft: current.remote!.focus, status: 'Using current focus.' }));
          }}
        >
          Use current focus
        </button>
      )}
      <p role="status">{current.status}</p>
      {((current.uncertain && !current.busy) || retryFocused === 'save') && (
        <button
          type="button"
          aria-disabled={current.busy || !current.uncertain || signOutPending}
          onFocus={() => setRetryFocused('save')}
          onBlur={() => setRetryFocused(null)}
          onClick={() => {
            if (!current.busy && current.uncertain && !signOutPending) void save(true);
          }}
        >
          Retry save
        </button>
      )}
      {((!current.uncertain && !current.remote && !current.busy) || retryFocused === 'focus') && (
        <button
          type="button"
          aria-disabled={current.busy || !!current.remote || signOutPending}
          onFocus={() => setRetryFocused('focus')}
          onBlur={() => setRetryFocused(null)}
          onClick={() => {
            if (!current.busy && !current.remote && !signOutPending)
              void readCurrent('Current focus loaded. Review your choice before saving.');
          }}
        >
          Retry focus
        </button>
      )}
    </div>
  );
}
