import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ARENA_LIMITS, JUDGE_LIMITS, type ArenaProblem, type ProblemAttempt, type RunReport } from '@devascent/domain';
import { ApiError } from '../api/client';
import { getProblem, listAttempts, recordAttempt, runSolution } from '../api/arena';
import { useSession } from '../auth/session';
import { Timer } from '../workspace/Timer';
import { useActiveTimer } from '../workspace/useActiveTimer';
import pages from '../pages/pages.module.css';
import { UnverifiedBadge } from './ArenaPage';
import { CodeEditor } from './CodeEditor';
import { formatDate, formatDuration, formatInput, formatValue, TIMER_CHOICES, TIMER_MINUTES } from './format';
import { firstFailure, RunResults } from './RunResults';
import styles from './arena.module.css';

type Loaded = { key: string; problem: ArenaProblem | 'not-found' | 'error' };

/**
 * The attempt in progress survives a reload until it is saved: the code, when it started and the
 * time spent on it, so a reload changes neither the duration nor the review dates.
 */
export const draftKey = (userId: string, slug: string) =>
  `devascent:arena:draft:user:${encodeURIComponent(userId)}:${encodeURIComponent(slug)}`;

export type Draft = {
  source: string;
  startedAt: string;
  elapsedSeconds: number;
  minutes?: number;
  stuckNote?: string;
  engaged?: boolean;
};

function hasLegacyDraft(slug: string): boolean {
  try {
    return localStorage.getItem(`devascent:arena:draft:${slug}`) !== null;
  } catch {
    return false;
  }
}

// Unowned legacy keys cannot be attributed safely; leave them untouched and never import them.
function readDraft(userId: string, slug: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(userId, slug));
    if (raw === null) return null;
    const draft = JSON.parse(raw) as Partial<Draft>;
    const valid =
      typeof draft.source === 'string' &&
      typeof draft.startedAt === 'string' &&
      !Number.isNaN(Date.parse(draft.startedAt)) &&
      typeof draft.elapsedSeconds === 'number' &&
      draft.elapsedSeconds >= 0;
    return valid ? (draft as Draft) : null;
  } catch {
    return null;
  }
}

type StoredDraft = Draft & { owner: string; rev: string };
type DraftState = 'ready' | 'conflict' | 'unavailable';

// All read-modify-write operations use the same per-user/problem lock.
function draftSession(userId: string, slug: string) {
  const key = draftKey(userId, slug);
  // randomUUID and Web Locks both require a secure context in browsers.
  let owner: string | null = null;
  try {
    owner = globalThis.crypto?.randomUUID?.() ?? null;
  } catch {
    // Without a secure identity, never claim or change a shared draft.
  }
  let rev: string | null = null;
  let state: DraftState = 'ready';
  const controller = new AbortController();
  const locked = async <T,>(fn: () => T): Promise<T | null> => {
    if (!owner || !navigator.locks?.request) {
      state = 'unavailable';
      return null;
    }
    try {
      return await navigator.locks.request(key, { signal: controller.signal }, () => {
        if (controller.signal.aborted) return null;
        return fn();
      });
    } catch {
      state = 'unavailable';
      return null;
    }
  };
  const acquire = async () =>
    locked(() => {
      const raw = localStorage.getItem(key);
      let draft: Draft | null = null;
      if (raw !== null) {
        draft = readDraft(userId, slug);
        if (!draft) {
          state = 'unavailable';
          return;
        }
        rev = crypto.randomUUID();
        localStorage.setItem(key, JSON.stringify({ ...draft, owner, rev }));
      }
      return draft;
    });
  const write = async (draft: Draft): Promise<string | null> => {
    if (state !== 'ready') return null;
    return locked(() => {
      if (state !== 'ready') return null;
      const raw = localStorage.getItem(key);
      const current = raw === null ? null : (JSON.parse(raw) as StoredDraft);
      if (rev === null ? current !== null : !current || current.owner !== owner || current.rev !== rev) {
        state = 'conflict';
        return null;
      }
      const next = crypto.randomUUID();
      localStorage.setItem(key, JSON.stringify({ ...draft, owner, rev: next }));
      rev = next;
      return next;
    });
  };
  const remove = async (snapshot: string | null) => {
    if (!snapshot || state !== 'ready') return false;
    return (
      (await locked(() => {
        const raw = localStorage.getItem(key);
        const current = raw === null ? null : (JSON.parse(raw) as StoredDraft);
        if (!current || current.owner !== owner || current.rev !== snapshot) {
          state = 'conflict';
          return false;
        }
        localStorage.removeItem(key);
        rev = null;
        return true;
      })) ?? false
    );
  };
  return { acquire, write, remove, status: () => state, dispose: () => controller.abort() };
}

export function ProblemPage() {
  const { slug = '' } = useParams();
  const [params] = useSearchParams();
  const track = params.get('track');
  const { expire, user } = useSession();
  const [retries, setRetries] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [saved, setSaved] = useState<{ key: string; attempt: ProblemAttempt } | null>(null);
  const [practiceVersion, setPracticeVersion] = useState(0);
  const [history, setHistory] = useState<{ key: string; cursor: string | null; loading: boolean; error: boolean }>({
    key: '',
    cursor: null,
    loading: false,
    error: false,
  });
  const [progressState, setProgressState] = useState<'ready' | 'loading' | 'error'>('ready');
  const refreshVersion = useRef(0);
  const key = `${user?.id ?? ''}:${slug}:${retries}`;
  const historyVersion = useRef(0);
  useLayoutEffect(() => {
    const versionRef = historyVersion;
    return () => {
      versionRef.current++;
    };
  }, [key]);

  useEffect(() => {
    const controller = new AbortController();
    const versionRef = refreshVersion;
    getProblem(slug, controller.signal).then(
      (problem) => {
        setLoaded({ key, problem });
        setHistory({
          key,
          cursor: problem.attemptsTruncated ? (problem.attempts.at(-1)?.id ?? null) : null,
          loading: false,
          error: false,
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setLoaded({ key, problem: error instanceof ApiError && error.status === 404 ? 'not-found' : 'error' });
      },
    );
    return () => {
      controller.abort();
      versionRef.current++;
    };
  }, [key, slug, expire]);

  const problem = loaded?.key === key ? loaded.problem : null;

  const onSaved = (attempt: ProblemAttempt, cleared: boolean) => {
    setLoaded((current) => {
      if (current?.key !== key || typeof current.problem !== 'object' || current.problem === null) return current;
      const attempts = [attempt, ...current.problem.attempts.filter((a) => a.id !== attempt.id)];
      return { key, problem: { ...current.problem, attempts } };
    });
    setSaved({ key, attempt });
    if (cleared) setPracticeVersion((version) => version + 1);
    refreshProgress();
  };

  const refreshProgress = () => {
    const version = ++refreshVersion.current;
    setProgressState('loading');
    void getProblem(slug).then(
      (fresh) => {
        if (version !== refreshVersion.current) return;
        setLoaded((current) =>
          current?.key === key && typeof current.problem === 'object' && current.problem !== null
            ? { key, problem: { ...current.problem, progress: fresh.progress } }
            : current,
        );
        setProgressState('ready');
      },
      (error: unknown) => {
        if (version !== refreshVersion.current) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setProgressState('error');
      },
    );
  };

  const loadMore = async () => {
    if (history.key !== key || !history.cursor || history.loading) return;
    const version = historyVersion.current;
    setHistory((h) => ({ ...h, loading: true, error: false }));
    try {
      const page = await listAttempts(slug, history.cursor);
      if (version !== historyVersion.current) return;
      setLoaded((current) => {
        if (current?.key !== key || typeof current.problem !== 'object' || current.problem === null) return current;
        const ids = new Set(current.problem.attempts.map((a) => a.id));
        return {
          key,
          problem: {
            ...current.problem,
            attempts: [...current.problem.attempts, ...page.attempts.filter((a) => !ids.has(a.id))],
          },
        };
      });
      setHistory((h) => (h.key === key ? { ...h, cursor: page.nextCursor, loading: false } : h));
    } catch (error) {
      if (version !== historyVersion.current) return;
      if (error instanceof ApiError && error.status === 401) expire();
      else setHistory((h) => (h.key === key ? { ...h, loading: false, error: true } : h));
    }
  };

  return (
    <main className={`${pages.page} ${styles.page}`}>
      <nav className={pages.breadcrumb} aria-label="Breadcrumb">
        <Link to={params.has('track') ? `/?${new URLSearchParams({ track: params.get('track') ?? '' })}` : '/'}>
          DevAscent
        </Link>{' '}
        / <Link to={track ? `/arena?${new URLSearchParams({ track })}` : '/arena'}>LeetCode Arena</Link>
      </nav>
      {problem === null && (
        <p className={pages.notice} role="status">
          Loading the problem…
        </p>
      )}
      {problem === 'not-found' && <p className={pages.alert}>This problem does not exist.</p>}
      {problem === 'error' && (
        <div className={pages.alert} role="alert">
          The problem could not be loaded.{' '}
          <button type="button" className={pages.secondary} onClick={() => setRetries((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}
      {typeof problem === 'object' && problem !== null && user && (
        <>
          <ProblemHeader problem={problem} />
          {saved?.key === key && (
            <p className={styles.saved} role="status">
              Attempt saved.{' '}
              {progressState === 'loading'
                ? 'Updating progress…'
                : progressState === 'error'
                  ? 'Progress could not be refreshed.'
                  : problem.progress.nextReviewAt
                    ? `Next review on ${formatDate(problem.progress.nextReviewAt)}.`
                    : 'Review cycle complete.'}
              {progressState === 'error' && (
                <button type="button" onClick={refreshProgress}>
                  Retry progress
                </button>
              )}
            </p>
          )}
          {/* A saved attempt starts a fresh one: new timer, starter code. */}
          <Practice
            key={`${user.id}:${key}:${practiceVersion}`}
            userId={user.id}
            problem={problem}
            onSaved={onSaved}
            history={history.key === key ? history : null}
            loadMore={() => {
              void loadMore();
            }}
          />
        </>
      )}
    </main>
  );
}

function ProblemHeader({ problem }: { problem: ArenaProblem }) {
  return (
    <header className={pages.header}>
      <h1>{problem.title}</h1>
      <p className={pages.meta}>
        <span className={`${styles.difficulty} ${styles[problem.difficulty]}`}>{problem.difficulty}</span>
        <span>{problem.pattern}</span>
        {!problem.verifiedAgainstLeetCode && <UnverifiedBadge />}
        <a href={problem.leetcodeUrl} target="_blank" rel="noreferrer">
          Statement on LeetCode
        </a>
      </p>
      <p className={pages.lead}>{problem.summary}</p>
      {!problem.verifiedAgainstLeetCode && (
        <p className={pages.notice}>
          The test cases were not checked against the official statement yet: a failure may be the test, not you.
        </p>
      )}
    </header>
  );
}

type RunState =
  | { state: 'idle' }
  | { state: 'running' }
  | { state: 'done'; report: RunReport }
  | { state: 'failed'; message: string };

function Practice({
  userId,
  problem,
  onSaved,
  history,
  loadMore,
}: {
  userId: string;
  problem: ArenaProblem;
  onSaved: (attempt: ProblemAttempt, cleared: boolean) => void;
  history: { cursor: string | null; loading: boolean; error: boolean } | null;
  loadMore: () => void;
}) {
  const [ready, setReady] = useState<{ session: ReturnType<typeof draftSession>; draft: Draft | null } | null>(null);
  useEffect(() => {
    const session = draftSession(userId, problem.slug);
    let active = true;
    void session.acquire().then((draft) => {
      if (active)
        setReady({
          session,
          draft: session.status() === 'unavailable' ? readDraft(userId, problem.slug) : (draft ?? null),
        });
    });
    return () => {
      active = false;
      session.dispose();
    };
  }, [userId, problem.slug]);
  if (!ready) return <p role="status">Loading draft…</p>;
  return (
    <PracticeEditor
      problem={problem}
      onSaved={onSaved}
      session={ready.session}
      draft={ready.draft}
      history={history}
      loadMore={loadMore}
    />
  );
}

function PracticeEditor({
  problem,
  onSaved,
  session,
  draft,
  history,
  loadMore,
}: {
  problem: ArenaProblem;
  onSaved: (attempt: ProblemAttempt, cleared: boolean) => void;
  session: ReturnType<typeof draftSession>;
  draft: Draft | null;
  history: { cursor: string | null; loading: boolean; error: boolean } | null;
  loadMore: () => void;
}) {
  const { expire } = useSession();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [draftState, setDraftState] = useState<DraftState>(session.status());
  const savingRef = useRef(false);
  const reportDraftState = () => {
    if (mounted.current) setDraftState(session.status());
  };
  const [legacyDraft] = useState(() => hasLegacyDraft(problem.slug));
  const [source, setSource] = useState(draft?.source ?? problem.starterCode);
  const [stuckNote, setStuckNote] = useState(typeof draft?.stuckNote === 'string' ? draft.stuckNote : '');
  const [minutes, setMinutes] = useState(
    draft?.minutes && TIMER_CHOICES.some((choice) => choice === draft.minutes)
      ? draft.minutes
      : TIMER_MINUTES[problem.difficulty],
  );
  const { elapsedSeconds } = useActiveTimer(draft?.elapsedSeconds ?? 0);
  const [startedAt] = useState(() => (draft ? new Date(draft.startedAt) : new Date()));
  const [engaged, setEngaged] = useState(draft?.engaged === true);
  const [run, setRun] = useState<RunState>({ state: 'idle' });
  const [saving, setSaving] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const readOnly = saving || confirmed;
  // The last report, with the code it judged: a report of other code says nothing about this one.
  const [lastRun, setLastRun] = useState<{ report: RunReport; source: string } | null>(null);

  const snapshot = { source, startedAt: startedAt.toISOString(), elapsedSeconds, minutes, stuckNote, engaged };
  useEffect(() => {
    if (savingRef.current || confirmed) return;
    void session
      .write({ source, startedAt: startedAt.toISOString(), elapsedSeconds, minutes, stuckNote, engaged })
      .then(() => {
        if (mounted.current) setDraftState(session.status());
      });
  }, [session, source, startedAt, elapsedSeconds, minutes, stuckNote, engaged, confirmed]);

  const saveSnapshot = async () => {
    savingRef.current = true;
    const revision = await session.write(snapshot);
    reportDraftState();
    return revision;
  };

  const onRun = async () => {
    setEngaged(true);
    setRun({ state: 'running' });
    try {
      const report = await runSolution(problem.slug, source);
      setRun({ state: 'done', report });
      setLastRun({ report, source });
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof ApiError && error.status === 401) return expire();
      const message =
        error instanceof ApiError && (error.code === 'judge_busy' || error.code === 'service_unavailable')
          ? error.message
          : 'The solution could not be run. Try again.';
      setRun({ state: 'failed', message });
    }
  };

  return (
    <>
      {draftState !== 'ready' && (
        <p className={pages.alert} role="alert">
          {draftState === 'conflict'
            ? 'Draft conflict: another practice changed this draft. Its data is preserved; copy your current work before leaving.'
            : 'Draft lock unavailable or storage failed. Existing data is preserved, but your edits are not safely saved; copy your work before leaving.'}
        </p>
      )}
      {legacyDraft && (
        <p className={pages.alert} role="alert">
          A legacy draft exists on this browser, but its owner cannot be verified. It was not imported or deleted. On a
          private device, confirm you are its owner before inspecting the browser’s developer tools: under Application
          or Storage, find Local Storage for this site and the key <code>devascent:arena:draft:{problem.slug}</code>. If
          it is yours, copy its source manually into the editor. Do not inspect or copy it on a shared device or if it
          may belong to someone else.
        </p>
      )}
      <div className={styles.layout}>
        <section className={styles.description} aria-label="Problem description" tabIndex={0}>
          <Editorial problem={problem} />
          <Examples problem={problem} />
        </section>
        <div className={styles.rightPanel}>
          <section className={styles.workbench} aria-label="Solution">
            <div className={styles.toolbar}>
              <Timer elapsedSeconds={elapsedSeconds} suggestedMinutes={minutes} />
              <label className={styles.inline}>
                <span>Time box</span>
                <select value={minutes} disabled={readOnly} onChange={(e) => setMinutes(Number(e.target.value))}>
                  {TIMER_CHOICES.map((m) => (
                    <option key={m} value={m}>
                      {m} min
                    </option>
                  ))}
                </select>
              </label>
              <code className={styles.signature}>{problem.functionSignature}</code>
            </div>
            <label htmlFor="solution" className={styles.editorLabel}>
              Your solution (Python)
            </label>
            <CodeEditor
              id="solution"
              value={source}
              onChange={setSource}
              describedBy="editor-help"
              readOnly={readOnly}
            />
            <p id="editor-help" className={styles.help}>
              Tab indents and Shift+Tab dedents. Press Esc, then Tab, to leave the editor.
            </p>
            <div className={pages.buttons}>
              <button
                type="button"
                className={pages.primary}
                disabled={run.state === 'running' || readOnly}
                onClick={() => void onRun()}
              >
                {run.state === 'running' ? 'Running…' : 'Run'}
              </button>
              <button
                type="button"
                className={pages.secondary}
                disabled={readOnly || source === problem.starterCode}
                onClick={() => setSource(problem.starterCode)}
              >
                Reset code
              </button>
            </div>
            {run.state === 'failed' && (
              <p className={pages.alert} role="alert">
                {run.message}
              </p>
            )}
            {run.state === 'done' && <RunResults report={run.report} kind={problem.kind} />}
          </section>

          <FinishAttempt
            problem={problem}
            source={source}
            lastReport={lastRun?.report ?? null}
            runFailed={run.state === 'failed'}
            changedSinceRun={lastRun !== null && lastRun.source !== source}
            startedAt={startedAt}
            elapsedSeconds={elapsedSeconds}
            stuckNote={stuckNote}
            setStuckNote={setStuckNote}
            busy={run.state === 'running'}
            saving={saving}
            confirmed={confirmed}
            setSaving={(value) => {
              savingRef.current = value;
              setSaving(value);
            }}
            saveSnapshot={saveSnapshot}
            clearSnapshot={async (revision) => {
              const cleared = await session.remove(revision);
              reportDraftState();
              return cleared;
            }}
            isMounted={() => mounted.current}
            onSaved={(attempt, cleared) => {
              if (!mounted.current) return;
              setConfirmed(true);
              onSaved(attempt, cleared);
            }}
          />
          <History
            attempts={problem.attempts}
            history={history}
            loadMore={loadMore}
            onRestore={(code) => {
              if (readOnly) return;
              if (
                source !== problem.starterCode &&
                source !== code &&
                !window.confirm('Replace your current code with this attempt?')
              )
                return;
              setSource(code);
              setEngaged(true);
            }}
            readOnly={readOnly}
          />
        </div>
      </div>
    </>
  );
}

function Editorial({ problem }: { problem: ArenaProblem }) {
  const [shownHints, setShownHints] = useState(0);
  const [showApproach, setShowApproach] = useState(false);
  const hideHintsRef = useRef<HTMLButtonElement>(null);
  const showHintRef = useRef<HTMLButtonElement>(null);
  const focusHint = useRef<'hide' | 'show' | null>(null);
  useLayoutEffect(() => {
    if (focusHint.current === 'hide') hideHintsRef.current?.focus();
    if (focusHint.current === 'show') showHintRef.current?.focus();
    focusHint.current = null;
  }, [shownHints]);
  return (
    <section aria-label="Statement">
      <h2>Statement</h2>
      <p className={styles.editorialText}>{problem.statement ?? problem.summary}</p>
      {problem.constraints && (
        <>
          <h3>Constraints</h3>
          <ul>
            {problem.constraints.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </>
      )}
      {problem.examples && (
        <>
          <h3>Worked examples</h3>
          <ol>
            {problem.examples.map((e, i) => (
              <li key={i}>
                <dl className={styles.values}>
                  <dt>Input</dt>
                  <dd>{e.input}</dd>
                  <dt>Output</dt>
                  <dd>{e.output}</dd>
                  <dt>Explanation</dt>
                  <dd>{e.explanation}</dd>
                </dl>
              </li>
            ))}
          </ol>
        </>
      )}
      {problem.hints && (
        <section aria-label="Hints">
          <h3>Hints</h3>
          <div id="arena-hints" aria-live="polite">
            {problem.hints.slice(0, shownHints).map((hint, i) => (
              <p key={i}>{hint}</p>
            ))}
          </div>
          {shownHints > 0 && (
            <button
              type="button"
              className={pages.secondary}
              ref={hideHintsRef}
              aria-controls="arena-hints"
              onClick={() => {
                focusHint.current = 'show';
                setShownHints(0);
              }}
            >
              Hide hints
            </button>
          )}
          {shownHints < problem.hints.length && (
            <button
              type="button"
              className={pages.secondary}
              ref={showHintRef}
              aria-controls="arena-hints"
              onClick={() => {
                if (shownHints + 1 === problem.hints!.length) focusHint.current = 'hide';
                setShownHints((n) => n + 1);
              }}
            >
              Show hint {shownHints + 1}
            </button>
          )}
        </section>
      )}
      {(problem.approach || problem.complexity) && (
        <section aria-label="Approach">
          <h3>Approach and complexity</h3>
          <button
            type="button"
            className={pages.secondary}
            aria-expanded={showApproach}
            aria-controls="arena-approach"
            onClick={() => setShowApproach((shown) => !shown)}
          >
            {showApproach ? 'Hide approach and Big O' : 'Show approach and Big O'}
          </button>
          <div id="arena-approach" hidden={!showApproach}>
            {showApproach && problem.approach && <p className={styles.editorialText}>{problem.approach}</p>}
            {showApproach && problem.complexity && <p className={styles.editorialText}>{problem.complexity}</p>}
          </div>
        </section>
      )}
    </section>
  );
}

function Examples({ problem }: { problem: ArenaProblem }) {
  return (
    <section className={pages.section} aria-label="Examples">
      <h2>Examples</h2>
      <ol className={styles.caseList}>
        {problem.visibleCases.map((c) => (
          <li key={c.name} className={styles.case}>
            <p className={styles.caseHeading}>{c.name}</p>
            <dl className={styles.values}>
              <dt>Input</dt>
              <dd>
                <code>{formatInput(problem.kind, 'ops' in c ? c.ops : c.args)}</code>
              </dd>
              <dt>Expected</dt>
              <dd>
                <code>{formatValue(c.expected)}</code>
              </dd>
            </dl>
          </li>
        ))}
      </ol>
      {problem.hiddenCaseCount > 0 && (
        <p className={pages.notice}>
          Plus {problem.hiddenCaseCount} hidden {problem.hiddenCaseCount === 1 ? 'case' : 'cases'}: a run shows only
          whether they pass.
        </p>
      )}
    </section>
  );
}

type FinishProps = {
  problem: ArenaProblem;
  source: string;
  lastReport: RunReport | null;
  runFailed: boolean;
  /** The code was edited after the last run: that run no longer judges it. */
  changedSinceRun: boolean;
  startedAt: Date;
  elapsedSeconds: number;
  stuckNote: string;
  setStuckNote: (note: string) => void;
  busy: boolean;
  saving: boolean;
  confirmed: boolean;
  setSaving: (saving: boolean) => void;
  isMounted: () => boolean;
  saveSnapshot: () => Promise<string | null>;
  clearSnapshot: (revision: string | null) => Promise<boolean>;
  onSaved: (attempt: ProblemAttempt, cleared: boolean) => void;
};

/**
 * Records the attempt with the result of the last run: passed only when every case passed and
 * the code is still the code that ran.
 */
function FinishAttempt({
  problem,
  source,
  lastReport,
  runFailed,
  changedSinceRun,
  startedAt,
  elapsedSeconds,
  stuckNote,
  setStuckNote,
  busy,
  saving,
  confirmed,
  setSaving,
  isMounted,
  saveSnapshot,
  clearSnapshot,
  onSaved,
}: FinishProps) {
  const { expire } = useSession();

  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState<{
    source: string;
    report: RunReport | null;
    runFailed: boolean;
    outcome: 'passed' | 'failed';
  } | null>(null);
  const [basis, setBasis] = useState({ source, lastReport, runFailed, busy });
  if (
    basis.source !== source ||
    basis.lastReport !== lastReport ||
    basis.runFailed !== runFailed ||
    basis.busy !== busy
  ) {
    setBasis({ source, lastReport, runFailed, busy });
    if (manual) setManual(null);
  }
  const current = changedSinceRun || runFailed || lastReport?.status === 'judge-error' ? null : lastReport;
  const manualOutcome =
    manual?.source === source && manual.report === lastReport && manual.runFailed === runFailed ? manual.outcome : null;
  const outcome = current ? (current.status === 'passed' ? 'passed' : 'failed') : manualOutcome;
  const passed = current?.status === 'passed';
  const failedTest = current && !passed ? firstFailure(current) : null;

  const save = async () => {
    if (!outcome || busy || saving || confirmed) return;
    // The API's string length limit counts UTF-16 code units, as JavaScript does.
    if (source.length > JUDGE_LIMITS.maxSourceChars) {
      setError(
        `Code exceeds the ${JUDGE_LIMITS.maxSourceChars.toLocaleString('en-US')} UTF-16 code unit limit. Shorten it before saving. Your draft may be preserved locally if draft storage is available; copy your work to be safe.`,
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const revision = await saveSnapshot();
      if (!isMounted()) return;
      const attempt = await recordAttempt(problem.slug, {
        startedAt: startedAt.toISOString(),
        durationSeconds: Math.min(elapsedSeconds, ARENA_LIMITS.maxDurationSeconds),
        outcome,
        failedTest,
        stuckNote: stuckNote.trim(),
        source,
      });
      const cleared = await clearSnapshot(revision);
      if (isMounted()) {
        onSaved(attempt, cleared);
      }
      if (!cleared && isMounted()) {
        setSaving(false);
        setError(
          'Attempt saved, but the draft was preserved. This view is read-only. Copy your code and note before leaving. To start a new attempt, resolve the draft issue and return; the preserved draft may reopen, so do not save it again as the same attempt.',
        );
      }
    } catch (cause) {
      if (!isMounted()) return;
      setSaving(false);
      if (cause instanceof ApiError && cause.status === 401) return expire();
      setError('The attempt could not be saved. Try again.');
    }
  };

  return (
    <section className={`${pages.section} ${styles.finish}`} aria-label="Finish the attempt">
      <h2>Finish the attempt</h2>
      {current && <p className={pages.notice}>Current judge report (not a certified result).</p>}
      <p className={pages.notice}>
        {runFailed || lastReport?.status === 'judge-error'
          ? 'The latest run could not be completed; its result says nothing about your code.'
          : changedSinceRun
            ? 'The code changed after the last run; that result does not judge this code.'
            : lastReport === null
              ? 'No run yet; this code has not been judged.'
              : passed
                ? 'Your last run passed every case.'
                : `Your last run did not pass${failedTest ? `: first failure on “${failedTest}”` : ''}. The attempt will count as failed.`}
      </p>
      {!current && (
        <>
          <p className={pages.notice}>
            Run again, or choose your own assessment to record this attempt manually. Manual results affect review
            progress; history does not distinguish them from judge results. If unsure, leave the draft unsaved.
          </p>
          <label htmlFor="manual-outcome">Manual outcome</label>
          <select
            id="manual-outcome"
            value={manualOutcome ?? ''}
            disabled={saving || busy || confirmed}
            onChange={(e) =>
              setManual(
                e.target.value === ''
                  ? null
                  : { source, report: lastReport, runFailed, outcome: e.target.value as 'passed' | 'failed' },
              )
            }
          >
            <option value="">Choose an assessment</option>
            <option value="passed">Passed (self-assessed)</option>
            <option value="failed">Failed (self-assessed)</option>
          </select>
        </>
      )}
      <label htmlFor="stuck-note">Where did you get stuck?</label>
      <textarea
        id="stuck-note"
        rows={3}
        maxLength={ARENA_LIMITS.maxStuckNoteLength}
        value={stuckNote}
        readOnly={saving || confirmed}
        onChange={(e) => setStuckNote(e.target.value)}
      />
      <div className={pages.buttons}>
        <button
          type="button"
          className={pages.primary}
          disabled={saving || busy || confirmed || !outcome}
          onClick={() => void save()}
        >
          Save attempt
        </button>
        <span className={pages.notice}>{formatDuration(elapsedSeconds)} so far</span>
      </div>
      {saving && <p role="status">Saving attempt… Editing is temporarily unavailable.</p>}
      {error && (
        <p className={pages.alert} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function History({
  attempts,
  onRestore,
  readOnly,
  history,
  loadMore,
}: {
  attempts: ProblemAttempt[];
  onRestore: (source: string) => void;
  readOnly: boolean;
  history: { cursor: string | null; loading: boolean; error: boolean } | null;
  loadMore: () => void;
}) {
  return (
    <section className={pages.section} aria-label="Your attempts">
      <h2>Your attempts</h2>
      {attempts.length > 0 && (
        <p className={pages.notice}>
          Outcomes are client-reported and are not certified. History does not distinguish self-assessed outcomes from
          judge results.
        </p>
      )}
      {attempts.length === 0 ? (
        <p className={pages.notice}>No attempt yet.</p>
      ) : (
        <ol className={styles.history}>
          {attempts.map((a) => (
            <li key={a.id}>
              <p className={pages.meta}>
                <span className={`${styles.caseStatus} ${a.outcome === 'passed' ? styles.passed : styles.failed}`}>
                  Recorded outcome: {a.outcome === 'passed' ? 'Passed' : 'Failed'}
                </span>
                <span>{formatDate(a.startedAt)}</span>
                <span>{formatDuration(a.durationSeconds)}</span>
                {a.failedTest && <span>Failed on “{a.failedTest}”</span>}
              </p>
              {a.stuckNote && <p className={styles.stuck}>{a.stuckNote}</p>}
              {a.source != null ? (
                <details>
                  <summary>View submitted code</summary>
                  <pre className={styles.output}>
                    <code>{a.source}</code>
                  </pre>
                  <button
                    type="button"
                    className={pages.secondary}
                    disabled={readOnly}
                    onClick={() => onRestore(a.source!)}
                  >
                    Restore code
                  </button>
                </details>
              ) : (
                <p className={pages.notice}>No code saved for this attempt.</p>
              )}
            </li>
          ))}
        </ol>
      )}
      {history?.error && <p role="alert">Could not load older attempts. Try again.</p>}
      {history?.cursor && (
        <button type="button" className={pages.secondary} disabled={history.loading} onClick={loadMore}>
          {history.loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </section>
  );
}
