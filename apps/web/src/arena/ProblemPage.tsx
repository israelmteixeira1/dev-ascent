import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  ARENA_LIMITS,
  nextProblemReview,
  type ArenaProblem,
  type ProblemAttempt,
  type ProblemProgress,
  type RunReport,
} from '@devascent/domain';
import { ApiError } from '../api/client';
import { getProblem, recordAttempt, runSolution } from '../api/arena';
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

/** The same rule the API applies, so a saved attempt updates the page without a reload. */
function progressOf(attempts: ProblemAttempt[], now: Date): ProblemProgress {
  const [last] = attempts;
  const next = nextProblemReview(attempts.map((a) => ({ startedAt: new Date(a.startedAt), outcome: a.outcome })));
  return {
    attemptCount: attempts.length,
    lastAttempt: last ? { startedAt: last.startedAt, outcome: last.outcome } : null,
    nextReviewAt: next?.toISOString() ?? null,
    due: !last || (next !== null && next.getTime() <= now.getTime()),
  };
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
  const key = `${slug}:${retries}`;

  useEffect(() => {
    const controller = new AbortController();
    getProblem(slug, controller.signal).then(
      (problem) => setLoaded({ key, problem }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setLoaded({ key, problem: error instanceof ApiError && error.status === 404 ? 'not-found' : 'error' });
      },
    );
    return () => controller.abort();
  }, [key, slug, expire]);

  const problem = loaded?.key === key ? loaded.problem : null;

  const onSaved = (attempt: ProblemAttempt, cleared: boolean) => {
    setLoaded((current) => {
      if (current?.key !== key || typeof current.problem !== 'object' || current.problem === null) return current;
      const attempts = [attempt, ...current.problem.attempts];
      return { key, problem: { ...current.problem, attempts, progress: progressOf(attempts, new Date()) } };
    });
    setSaved({ key, attempt });
    if (cleared) setPracticeVersion((version) => version + 1);
  };

  return (
    <main className={`${pages.page} ${styles.page}`}>
      <nav className={pages.breadcrumb} aria-label="Breadcrumb">
        <Link to="/">DevAscent</Link> /{' '}
        <Link to={track ? `/arena?${new URLSearchParams({ track })}` : '/arena'}>LeetCode Arena</Link>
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
              {problem.progress.nextReviewAt
                ? `Next review on ${formatDate(problem.progress.nextReviewAt)}.`
                : 'Review cycle complete.'}
            </p>
          )}
          {/* A saved attempt starts a fresh one: new timer, starter code. */}
          <Practice key={`${user.id}:${key}:${practiceVersion}`} userId={user.id} problem={problem} onSaved={onSaved} />
          <History attempts={problem.attempts} />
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
}: {
  userId: string;
  problem: ArenaProblem;
  onSaved: (attempt: ProblemAttempt, cleared: boolean) => void;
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
  return <PracticeEditor problem={problem} onSaved={onSaved} session={ready.session} draft={ready.draft} />;
}

function PracticeEditor({
  problem,
  onSaved,
  session,
  draft,
}: {
  problem: ArenaProblem;
  onSaved: (attempt: ProblemAttempt, cleared: boolean) => void;
  session: ReturnType<typeof draftSession>;
  draft: Draft | null;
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
        <CodeEditor id="solution" value={source} onChange={setSource} describedBy="editor-help" readOnly={readOnly} />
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

      {run.state !== 'done' && <Examples problem={problem} />}

      <FinishAttempt
        problem={problem}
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
    </>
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
  const current = changedSinceRun || runFailed ? null : lastReport;
  const passed = current?.status === 'passed';
  const failedTest = current && !passed ? firstFailure(current) : null;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const revision = await saveSnapshot();
      if (!isMounted()) return;
      const attempt = await recordAttempt(problem.slug, {
        startedAt: startedAt.toISOString(),
        durationSeconds: Math.min(elapsedSeconds, ARENA_LIMITS.maxDurationSeconds),
        outcome: passed ? 'passed' : 'failed',
        failedTest,
        stuckNote: stuckNote.trim(),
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
      <p className={pages.notice}>
        {runFailed
          ? 'The latest run could not be completed: run it again, or the attempt will count as failed.'
          : changedSinceRun
            ? 'The code changed after the last run: run it again, or the attempt will count as failed.'
            : lastReport === null
              ? 'No run yet: the attempt will count as failed.'
              : passed
                ? 'Your last run passed every case.'
                : `Your last run did not pass${failedTest ? `: first failure on “${failedTest}”` : ''}. The attempt will count as failed.`}
      </p>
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
          disabled={saving || busy || confirmed}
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

function History({ attempts }: { attempts: ProblemAttempt[] }) {
  return (
    <section className={pages.section} aria-label="Your attempts">
      <h2>Your attempts</h2>
      {attempts.length === 0 ? (
        <p className={pages.notice}>No attempt yet.</p>
      ) : (
        <ol className={styles.history}>
          {attempts.map((a) => (
            <li key={a.id}>
              <p className={pages.meta}>
                <span className={`${styles.caseStatus} ${a.outcome === 'passed' ? styles.passed : styles.failed}`}>
                  {a.outcome === 'passed' ? 'Passed' : 'Failed'}
                </span>
                <span>{formatDate(a.startedAt)}</span>
                <span>{formatDuration(a.durationSeconds)}</span>
                {a.failedTest && <span>Failed on “{a.failedTest}”</span>}
              </p>
              {a.stuckNote && <p className={styles.stuck}>{a.stuckNote}</p>}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
