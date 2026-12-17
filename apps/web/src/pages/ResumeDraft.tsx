import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { resumeDraftResponseSchema, type AttemptSummary } from '@devascent/domain';
import { api, ApiError } from '../api/client';
import { useSession } from '../auth/session';
import { getChallenge } from '../content/challenges';
import styles from './pages.module.css';

function parseResume(value: unknown): AttemptSummary | null | 'error' {
  const parsed = resumeDraftResponseSchema.safeParse(value);
  return parsed.success ? parsed.data.attempt : 'error';
}

export function ResumeDraft() {
  const { expire } = useSession();
  const [retry, setRetry] = useState(0);
  const [retryFocused, setRetryFocused] = useState(false);
  const retryPending = useRef(false);
  const [loaded, setLoaded] = useState<{ retry: number; value: AttemptSummary | null | 'error' } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api<unknown>('/api/attempts/resume', { signal: controller.signal }).then(
      (response) => {
        if (!controller.signal.aborted) {
          retryPending.current = false;
          setLoaded({ retry, value: parseResume(response) });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        retryPending.current = false;
        if (error instanceof ApiError && error.status === 401) expire();
        else setLoaded({ retry, value: 'error' });
      },
    );
    return () => controller.abort();
  }, [retry, expire]);
  const loading = loaded?.retry !== retry;
  const value = loading ? null : loaded.value;
  const challenge = value && value !== 'error' ? getChallenge(value.challengeSlug) : undefined;
  return (
    <section className={styles.section} aria-labelledby="resume-draft">
      <h2 id="resume-draft">Resume a draft</h2>
      <p>System Design challenges are not specific to your track.</p>
      {(value === 'error' || (loading && loaded?.value === 'error') || (retryFocused && retry > 0)) && (
        <p role="status">
          {loading
            ? 'Loading your saved draft… '
            : value === 'error'
              ? 'Your saved draft could not be loaded. '
              : 'Draft check complete. '}
          <button
            type="button"
            aria-disabled={loading || value !== 'error'}
            onFocus={() => setRetryFocused(true)}
            onBlur={() => setRetryFocused(false)}
            onClick={() => {
              if (loading || value !== 'error' || retryPending.current) return;
              retryPending.current = true;
              setRetry((n) => n + 1);
            }}
          >
            Try again
          </button>
        </p>
      )}
      {loading ? (
        loaded?.value !== 'error' && <p role="status">Loading your saved draft…</p>
      ) : value && value !== 'error' && !challenge ? (
        <p role="status">
          Your saved draft belongs to a challenge unavailable in this version. Reload the page to update the catalog.
        </p>
      ) : value === 'error' ? null : value && challenge ? (
        <div>
          <Link
            className={styles.secondary}
            to={`/system-design/${encodeURIComponent(value.challengeSlug)}/attempts/${encodeURIComponent(value.id)}`}
          >
            Resume {challenge.title}
          </Link>
          <p>
            Last saved: <time dateTime={value.updatedAt}>{new Date(value.updatedAt).toLocaleString()}</time>
          </p>
        </div>
      ) : (
        <p>No saved System Design drafts yet.</p>
      )}
    </section>
  );
}
