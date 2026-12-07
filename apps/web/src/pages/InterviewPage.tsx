import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useBlocker } from 'react-router';
import type { Interview, InterviewEvaluation, InterviewResponse } from '@devascent/domain';
import { api, ApiError } from '../api/client';
import { useSession } from '../auth/session';
import { useUnsavedWarning } from '../workspace/useUnsavedWarning';
import {
  clearPendingInterviewCreation,
  readPendingInterviewCreation,
  savePendingInterviewCreation,
} from './pending-interview-creation';
import styles from './pages.module.css';

type Item = { id: string; state: Interview };
type Question = { id: string; prompt: string };
type Draft = { answer: string; evaluation: InterviewEvaluation };
type ConflictField = 'answer' | keyof InterviewEvaluation;
type Conflict = { remote: Draft; fields: ConflictField[] };
type Command = { path: string; body: unknown; key: string };
const empty = (): Draft => ({
  answer: '',
  evaluation: {
    rubricVersion: 1,
    communication: null,
    problemSolving: null,
    technicalKnowledge: null,
    collaboration: null,
  },
});
const responseDrafts = (item: Item): Record<string, Draft> =>
  Object.fromEntries(
    item.state.responses.map((r: InterviewResponse) => [r.questionId, { answer: r.answer, evaluation: r.evaluation }]),
  );
const sameDraft = (a: Draft, b: Draft) =>
  a.answer === b.answer &&
  a.evaluation.rubricVersion === b.evaluation.rubricVersion &&
  a.evaluation.communication === b.evaluation.communication &&
  a.evaluation.problemSolving === b.evaluation.problemSolving &&
  a.evaluation.technicalKnowledge === b.evaluation.technicalKnowledge &&
  a.evaluation.collaboration === b.evaluation.collaboration;
const isExpired = (error: unknown) => error instanceof ApiError && error.status === 401;
const fields = [
  ['communication', 'Communication'],
  ['problemSolving', 'Problem solving'],
  ['technicalKnowledge', 'Technical knowledge'],
  ['collaboration', 'Collaboration'],
] as const;

export function InterviewPage() {
  const { user } = useSession();
  return <InterviewWorkspace key={user?.id} userId={user?.id} />;
}

function InterviewWorkspace({ userId }: { userId: string | undefined }) {
  const [questions, setQuestions] = useState<Question[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [current, setCurrent] = useState<Item | null>(null);
  const [question, setQuestion] = useState('');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [duration, setDuration] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recovery] = useState(() => (userId ? readPendingInterviewCreation(userId) : { available: true, value: null }));
  const [storageUnavailable, setStorageUnavailable] = useState(!recovery.available);
  const [pending, setPending] = useState<Command | null>(() => {
    const saved = recovery.value;
    return saved
      ? { path: '/api/interviews', body: { durationSeconds: saved.durationSeconds }, key: saved.idempotencyKey }
      : null;
  });
  const [cleanup, setCleanup] = useState<{ command: Command; item: Item | null } | null>(null);
  const [consent, setConsent] = useState(false);
  const [conflict, setConflict] = useState(false);
  // Retain only the question identifier after an uncertain retry, never answer content.
  const [uncertainQuestion, setUncertainQuestion] = useState<string | undefined>();
  const [divergent, setDivergent] = useState<Record<string, Conflict>>({});
  const [now, setNow] = useState(0);

  const load = useCallback(() => {
    const fetchData = async () => {
      const catalog = await api<{ version: number; questions: Question[] }>('/api/interviews/questions');
      const all: Item[] = [];
      let after: string | undefined;
      do {
        const page = await api<Item[]>(`/api/interviews${after ? `?after=${encodeURIComponent(after)}` : ''}`);
        all.push(...page);
        after = page.length === 50 ? page[page.length - 1]!.id : undefined;
      } while (after);
      return { catalog, all };
    };
    return fetchData().then(
      ({ catalog, all }) => {
        setQuestions(catalog.questions);
        setQuestion((q) => q || catalog.questions[0]?.id || '');
        setItems(all);
        setLoading(false);
      },
      (error: unknown) => {
        setError(
          isExpired(error)
            ? 'Your session expired. Sign in again, then retry loading.'
            : 'Could not load interviews or questions. Check your connection and try again.',
        );
        setLoading(false);
      },
    );
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const open = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      const item = await api<Item>(`/api/interviews/${encodeURIComponent(id)}`);
      setCurrent(item);
      setDrafts(responseDrafts(item));
      setDivergent({});
      setPending(null);
      setConflict(false);
    } catch (error) {
      setError(
        isExpired(error)
          ? 'Your session expired. Sign in again before opening this interview.'
          : 'Could not open this interview. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };
  const finishCleanup = (command: Command, item: Item | null) => {
    if (!userId || !clearPendingInterviewCreation(userId, command.key)) {
      setCleanup({ command, item });
      setPending(command);
      setError('The request is resolved, but recovery storage could not be cleared. Retry storage cleanup.');
      return;
    }
    setCleanup(null);
    setPending(null);
    if (item) {
      setCurrent(item);
      setItems((old) => [item, ...old.filter((i) => i.id !== item.id)]);
      setError('');
    } else {
      setError('The creation request was rejected. You may start a new interview.');
    }
  };
  const reconcile = (item: Item, submittedQuestion?: string) => {
    if (!current) return;
    const original = responseDrafts(current);
    const server = responseDrafts(item);
    const merged = { ...server };
    const conflicts: Record<string, Conflict> = {};
    for (const [id, local] of Object.entries(drafts)) {
      const before = original[id] ?? empty();
      const remote = server[id] ?? empty();
      const result: Draft = { answer: remote.answer, evaluation: { ...remote.evaluation } };
      const disputed: ConflictField[] = [];
      const previous = divergent[id]?.fields ?? [];
      const mergeField = <T,>(key: ConflictField, base: T, ours: T, theirs: T): T => {
        if (ours === theirs) return theirs;
        if (previous.includes(key) || (ours !== base && (theirs !== base || id === submittedQuestion))) {
          disputed.push(key);
          return ours;
        }
        return ours !== base ? ours : theirs;
      };
      result.answer = mergeField('answer', before.answer, local.answer, remote.answer);
      for (const [key] of fields) {
        result.evaluation[key] = mergeField(key, before.evaluation[key], local.evaluation[key], remote.evaluation[key]);
      }
      result.evaluation.rubricVersion = mergeField(
        'rubricVersion',
        before.evaluation.rubricVersion,
        local.evaluation.rubricVersion,
        remote.evaluation.rubricVersion,
      );
      merged[id] = result;
      if (disputed.length) conflicts[id] = { remote, fields: disputed };
    }
    setDrafts(merged);
    setDivergent(conflicts);
  };
  const send = async (command: Command) => {
    setBusy(true);
    setError('');
    try {
      const item = await api<Item>(command.path, { method: 'POST', body: command.body, idempotencyKey: command.key });
      if (command.path === '/api/interviews') {
        finishCleanup(command, item);
        return;
      }
      if (current) {
        const body = command.body as { rowVersion: number; questionId?: string };
        reconcile(item, item.state.rowVersion > body.rowVersion + 1 ? body.questionId : undefined);
      }
      setCurrent(item);
      setItems((old) => [item, ...old.filter((i) => i.id !== item.id)]);
      setPending(null);
      setConflict(false);
    } catch (e) {
      if (command.path === '/api/interviews' && e instanceof ApiError && (e.status === 409 || e.status === 410)) {
        finishCleanup(command, null);
      } else if (command.path === '/api/interviews') {
        setPending(command);
        setError(
          isExpired(e)
            ? 'Your session expired. Sign in again, then retry the same request; do not start another. The recovery key remains in this tab.'
            : 'The creation request remains unresolved. Retry the same request; do not start another.',
        );
      } else if (e instanceof ApiError && e.status === 409) {
        if (pending?.key === command.key) {
          const body = command.body as { questionId?: string };
          setUncertainQuestion(body.questionId);
        }
        setConflict(true);
        setPending(null);
        setError(
          `The server could not apply this change: ${e.message} Reload the server version before trying again. Your text remains here.`,
        );
      } else if (
        e instanceof ApiError &&
        (e.status === 400 || (e.status === 404 && command.path !== '/api/interviews'))
      ) {
        setPending(null);
        setError(
          `The request was rejected: ${e.message} Your text remains here; correct it or copy it before leaving.`,
        );
      } else {
        setPending(command);
        setError(
          isExpired(e)
            ? 'Your session expired. Copy your answer before signing in again.'
            : 'The request failed. Retry the same request; your text remains here.',
        );
      }
    } finally {
      setBusy(false);
    }
  };
  const command = (path: string, body: unknown) => void send({ path, body, key: crypto.randomUUID() });
  const create = () => {
    if (!userId || !consent || pending || busy) return;
    const saved = { idempotencyKey: crypto.randomUUID(), durationSeconds: duration === '' ? null : Number(duration) };
    if (!savePendingInterviewCreation(userId, saved)) {
      setError(
        'Recovery storage is unavailable or already contains a request. Restore storage or reload to recover it before starting an interview.',
      );
      return;
    }
    const request = {
      path: '/api/interviews',
      body: { durationSeconds: saved.durationSeconds },
      key: saved.idempotencyKey,
    };
    setPending(request);
    void send(request);
  };
  const refresh = async () => {
    if (!current) return;
    setBusy(true);
    setError('');
    try {
      const item = await api<Item>(`/api/interviews/${encodeURIComponent(current.id)}`);
      reconcile(item, uncertainQuestion);
      setUncertainQuestion(undefined);
      setCurrent(item);
      setConflict(false);
    } catch (error) {
      setError(
        isExpired(error)
          ? 'Your session expired. Copy your text before signing in again; it remains here until you leave.'
          : 'Could not reload the server version. Your text remains here.',
      );
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (!window.confirm('Delete this interview and all its answers? This cannot be undone.')) return;
    setBusy(true);
    setError('');
    try {
      await api(`/api/interviews/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setItems((old) => old.filter((i) => i.id !== id));
      if (current?.id === id) {
        setCurrent(null);
        setDrafts({});
      }
    } catch (error) {
      setError(
        isExpired(error)
          ? 'Your session expired. Copy any unsaved text before signing in again, then reload to check whether the interview was deleted.'
          : 'Could not delete the interview. It may already have been deleted; reload to check.',
      );
    } finally {
      setBusy(false);
    }
  };
  const savedDrafts = current ? responseDrafts(current) : {};
  const unsaved = Object.entries(drafts).some(([id, value]) => !sameDraft(value, savedDrafts[id] ?? empty()));
  useUnsavedWarning(unsaved || !!pending || busy || storageUnavailable);
  const blocker = useBlocker(unsaved || !!pending || busy || storageUnavailable);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || blocker.state !== 'blocked') return;
    dialog.showModal();
    return () => dialog.close();
  }, [blocker.state]);
  const draft = drafts[question] ?? empty();
  const update = (next: Draft) => setDrafts((old) => ({ ...old, [question]: next }));
  const disabled = busy || !!pending || conflict || storageUnavailable;
  const elapsed = current
    ? current.state.elapsedMs +
      (current.state.status === 'active' && current.state.activeSince
        ? Math.max(0, now - Date.parse(current.state.activeSince))
        : 0)
    : 0;
  return (
    <main className={styles.page}>
      {blocker.state === 'blocked' && (
        <dialog
          ref={dialogRef}
          aria-labelledby="leave-interview-title"
          onCancel={(event) => {
            event.preventDefault();
            blocker.reset();
          }}
        >
          <h2 id="leave-interview-title">Leave interview?</h2>
          <p>Unsaved text or pending requests may be lost.</p>
          <button type="button" autoFocus onClick={() => blocker.reset()}>
            Stay
          </button>{' '}
          <button type="button" onClick={() => blocker.proceed()}>
            Leave
          </button>
        </dialog>
      )}
      <p>
        <Link to="/">DevAscent</Link>
      </p>
      <h1>Guided interview</h1>
      <p>
        Practice manually. Your ratings are self-assessments, not a certified evaluation. Timer expiry never discards
        answers.
      </p>
      {loading && <p role="status">Loading interviews…</p>}
      {storageUnavailable && (
        <div>
          <p role="alert">
            Recovery storage is unavailable or invalid; a pending request may exist. Restore storage before continuing.
          </p>
          <button
            type="button"
            onClick={() => {
              if (!userId) return;
              const restored = readPendingInterviewCreation(userId);
              if (!restored.available) return;
              const saved = restored.value;
              setPending(
                saved
                  ? {
                      path: '/api/interviews',
                      body: { durationSeconds: saved.durationSeconds },
                      key: saved.idempotencyKey,
                    }
                  : null,
              );
              setStorageUnavailable(false);
            }}
          >
            Retry reading storage
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!loading && !questions.length && (
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            setError('');
            void load();
          }}
        >
          Retry loading
        </button>
      )}
      {pending && (
        <div>
          {pending.path === '/api/interviews' && !cleanup && (
            <p>A creation request is unresolved. Retry the same request before starting another interview.</p>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => (cleanup ? finishCleanup(cleanup.command, cleanup.item) : void send(pending))}
          >
            {cleanup ? 'Retry storage cleanup' : 'Retry request'}
          </button>
        </div>
      )}
      {conflict && current && (
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          Reload server version
        </button>
      )}
      {questions.length > 0 && (
        <>
          <label>
            Question{' '}
            <select value={question} disabled={disabled} onChange={(e) => setQuestion(e.target.value)}>
              {questions.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.prompt}
                </option>
              ))}
            </select>
          </label>
          {!current && (
            <section>
              <h2>Start a session</h2>
              <label>
                <input
                  type="checkbox"
                  checked={consent}
                  disabled={disabled}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                Store a recovery key and timer in this tab to recover a creation request after reload. Answers are not
                stored.
              </label>
              <label>
                Timer in seconds (optional, 1–86400){' '}
                <input
                  type="number"
                  min="1"
                  max="86400"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                />
              </label>{' '}
              <button
                type="button"
                disabled={
                  disabled ||
                  !consent ||
                  !userId ||
                  (duration !== '' &&
                    (!Number.isInteger(Number(duration)) || Number(duration) < 1 || Number(duration) > 86400))
                }
                onClick={create}
              >
                Start interview
              </button>
            </section>
          )}
          {current && (
            <section>
              <h2>Interview: {current.state.status}</h2>
              <p>
                Elapsed: {Math.floor(elapsed / 1000)} seconds
                {current.state.durationSeconds !== null
                  ? ` / ${current.state.durationSeconds} seconds${elapsed >= current.state.durationSeconds * 1000 ? ' (target reached)' : ''}`
                  : ' (no timer)'}
              </p>
              <p>{questions.find((q) => q.id === question)?.prompt}</p>
              {divergent[question] && (
                <section aria-label="Conflicting versions">
                  <h3>Conflicting versions</h3>
                  <p>Server answer:</p>
                  <pre>{divergent[question].remote.answer || '(empty)'}</pre>
                  <p>Server self-assessment:</p>
                  <ul>
                    {fields.map(([key, label]) => (
                      <li key={key}>
                        {label}: {divergent[question]!.remote.evaluation[key] ?? 'Not assessed'}
                      </li>
                    ))}
                  </ul>
                  <p>
                    Your local answer and self-assessment are shown below. Choose a version for each conflict before
                    saving, or choose one side for all conflicts.
                  </p>
                  {divergent[question].fields.map((key) => {
                    const label =
                      key === 'answer'
                        ? 'Answer'
                        : key === 'rubricVersion'
                          ? 'Rubric version'
                          : fields.find(([field]) => field === key)![1];
                    const resolve = (useServer: boolean) => {
                      const conflict = divergent[question]!;
                      if (useServer) {
                        const next = { ...draft, evaluation: { ...draft.evaluation } };
                        if (key === 'answer') next.answer = conflict.remote.answer;
                        else if (key === 'rubricVersion')
                          next.evaluation.rubricVersion = conflict.remote.evaluation.rubricVersion;
                        else next.evaluation[key] = conflict.remote.evaluation[key];
                        update(next);
                      }
                      setDivergent((old) => {
                        const next = { ...old };
                        const remaining = next[question]!.fields.filter((field) => field !== key);
                        if (remaining.length) next[question] = { ...next[question]!, fields: remaining };
                        else delete next[question];
                        return next;
                      });
                    };
                    return (
                      <div key={key}>
                        <p>Conflict: {label}</p>
                        <button type="button" disabled={disabled} onClick={() => resolve(false)}>
                          Keep local {label}
                        </button>{' '}
                        <button type="button" disabled={disabled} onClick={() => resolve(true)}>
                          Use server {label}
                        </button>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      setDivergent((old) => {
                        const next = { ...old };
                        delete next[question];
                        return next;
                      })
                    }
                  >
                    Keep local version
                  </button>{' '}
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      const conflict = divergent[question]!;
                      const next = { ...draft, evaluation: { ...draft.evaluation } };
                      for (const key of conflict.fields) {
                        if (key === 'answer') next.answer = conflict.remote.answer;
                        else if (key === 'rubricVersion')
                          next.evaluation.rubricVersion = conflict.remote.evaluation.rubricVersion;
                        else next.evaluation[key] = conflict.remote.evaluation[key];
                      }
                      update(next);
                      setDivergent((old) => {
                        const next = { ...old };
                        delete next[question];
                        return next;
                      });
                    }}
                  >
                    Use server version
                  </button>
                </section>
              )}
              <label>
                Answer{' '}
                <textarea
                  maxLength={20000}
                  value={draft.answer}
                  readOnly={disabled || current.state.status === 'completed'}
                  onChange={(e) => update({ ...draft, answer: e.target.value })}
                />
              </label>
              <fieldset disabled={disabled || current.state.status === 'completed'}>
                <legend>Self-assessment (optional)</legend>
                {fields.map(([key, label]) => (
                  <label key={key}>
                    {label}{' '}
                    <select
                      value={draft.evaluation[key] ?? ''}
                      onChange={(e) =>
                        update({
                          ...draft,
                          evaluation: {
                            ...draft.evaluation,
                            [key]: e.target.value === '' ? null : Number(e.target.value),
                          },
                        })
                      }
                    >
                      <option value="">Not assessed</option>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </fieldset>
              <button
                type="button"
                disabled={disabled || !!divergent[question] || current.state.status === 'completed'}
                onClick={() =>
                  command(`/api/interviews/${current.id}/responses`, {
                    rowVersion: current.state.rowVersion,
                    questionId: question,
                    ...draft,
                  })
                }
              >
                Save answer
              </button>{' '}
              {current.state.status !== 'completed' && (
                <>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      command(`/api/interviews/${current.id}/transition`, {
                        rowVersion: current.state.rowVersion,
                        action: current.state.status === 'active' ? 'pause' : 'resume',
                      })
                    }
                  >
                    {current.state.status === 'active' ? 'Pause' : 'Continue'}
                  </button>{' '}
                  <button
                    type="button"
                    disabled={disabled || unsaved || Object.keys(divergent).length > 0}
                    onClick={() => {
                      if (unsaved || Object.keys(divergent).length > 0) return;
                      if (window.confirm('Complete this interview? Save your answers first.'))
                        command(`/api/interviews/${current.id}/transition`, {
                          rowVersion: current.state.rowVersion,
                          action: 'complete',
                        });
                    }}
                  >
                    Complete
                  </button>
                </>
              )}
              {(unsaved || Object.keys(divergent).length > 0) &&
                (current.state.status === 'completed' ? (
                  <p>
                    Copy your unsaved answers and self-assessments before leaving; changes cannot be saved in this
                    completed interview.
                  </p>
                ) : (
                  <p>Save every changed answer and self-assessment, and resolve conflicts, before completing.</p>
                ))}
              <p>Save each answer before leaving or completing. Unsaved text stays only in this page.</p>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  if (window.confirm('Leave this interview? Unsaved text will be lost.')) {
                    setCurrent(null);
                    setDrafts({});
                  }
                }}
              >
                Close interview
              </button>{' '}
              <button type="button" disabled={disabled} onClick={() => void remove(current.id)}>
                Delete interview
              </button>
            </section>
          )}
          {!current && (
            <section>
              <h2>Saved interviews</h2>
              {items.length === 0 ? (
                <p>No saved interviews.</p>
              ) : (
                <ul>
                  {items.map((item) => (
                    <li key={item.id}>
                      {item.state.startedAt} — {item.state.status}{' '}
                      <button type="button" disabled={disabled} onClick={() => void open(item.id)}>
                        Open
                      </button>{' '}
                      <button type="button" disabled={disabled} onClick={() => void remove(item.id)}>
                        Delete
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
