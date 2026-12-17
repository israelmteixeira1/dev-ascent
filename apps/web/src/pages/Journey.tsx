import { useCallback, useEffect, useState } from 'react';
import type { FocusState } from '@devascent/domain';
import { Link, useLocation, useSearchParams } from 'react-router';
import type { DueSummary } from '@devascent/domain';
import { api, ApiError } from '../api/client';
import { useSession } from '../auth/session';
import { listTracks, trackOrDefault } from '../content/tracks';
import styles from './pages.module.css';
import { FocusPanel } from './Focus';

type Action = { label: string; reason: string; to: string };

export function nextAction(summary: DueSummary, focus: 'flashcards' | 'arena' | null = null): Action | null {
  const track = summary.track;
  const query = new URLSearchParams({ track });
  // New cards are already included in due, so only the difference is a review.
  const reviews = Math.max(0, summary.flashcards.due - summary.flashcards.new);
  const problem = [...summary.arena.reviews].sort(
    (a, b) => a.reviewAt.localeCompare(b.reviewAt) || a.slug.localeCompare(b.slug),
  )[0];
  if (reviews > 0 && !(focus === 'arena' && problem))
    return {
      label: 'Review flashcards',
      reason: `${reviews} ${reviews === 1 ? 'card' : 'cards'} ready for review; reviews come before new work.${problem && focus === 'flashcards' ? ' Flashcards are your focus.' : ''}`,
      to: `/flashcards/review?${query}`,
    };
  if (problem)
    return {
      label: `Review ${problem.title}`,
      reason: `This Arena problem is due for review; the oldest review comes first.${reviews > 0 && focus === 'arena' ? ' Arena is your focus.' : ''}`,
      to: `/arena/${encodeURIComponent(problem.slug)}?${query}`,
    };
  if (summary.flashcards.due > 0 && !(focus === 'arena' && summary.arena.unattempted > 0))
    return {
      label: 'Study flashcards',
      reason: `${summary.flashcards.due} new ${summary.flashcards.due === 1 ? 'card is' : 'cards are'} ready to study.${summary.arena.unattempted > 0 && focus === 'flashcards' ? ' Flashcards are your focus.' : ''}`,
      to: `/flashcards/review?${query}`,
    };
  if (summary.arena.unattempted > 0)
    return {
      label: 'Explore Arena problems',
      reason: `${summary.arena.unattempted} unattempted ${summary.arena.unattempted === 1 ? 'problem is' : 'problems are'} available.${summary.flashcards.due > 0 && focus === 'arena' ? ' Arena is your focus.' : ''}`,
      to: `/arena?${query}`,
    };
  return null;
}

export function Journey() {
  const [params, setParams] = useSearchParams();
  const track = trackOrDefault(params.get('track'));
  const { user } = useSession();
  const location = useLocation();
  const [focus, setFocus] = useState<{
    key: string;
    user: string | undefined;
    track: string;
    value: FocusState | null;
  } | null>(null);
  const onFocus = useCallback(
    (slug: string, value: FocusState | null) => {
      setFocus({ key: location.key, user: user?.id, track: slug, value });
    },
    [location.key, user?.id],
  );
  const currentFocus =
    focus?.key === location.key && focus.user === user?.id && focus.track === track.slug ? focus.value : null;
  return (
    <section className={styles.section} aria-labelledby="next-action">
      <h2 id="next-action">Next action</h2>
      <label className={styles.journeyTrack}>
        Track{' '}
        <select
          value={track.slug}
          onChange={(event) => {
            const next = new URLSearchParams(params);
            next.set('track', event.target.value);
            setParams(next);
          }}
        >
          {listTracks().map((item) => (
            <option key={item.slug} value={item.slug}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <FocusPanel key={user?.id} track={track.slug} onFocus={onFocus} />
      <JourneyResult key={`${user?.id}:${track.slug}`} track={track.slug} focus={currentFocus} />
    </section>
  );
}

function JourneyResult({ track, focus }: { track: string; focus: FocusState | null }) {
  const { expire } = useSession();
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ retry: number; value: DueSummary | 'error' } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api<DueSummary>(`/api/due?${new URLSearchParams({ track })}`, { signal: controller.signal }).then(
      (value) => {
        if (!controller.signal.aborted) setLoaded({ retry, value });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) expire();
        else setLoaded({ retry, value: 'error' });
      },
    );
    return () => controller.abort();
  }, [retry, track, expire]);
  const value = loaded?.retry === retry ? loaded.value : null;
  const action = value && value !== 'error' ? nextAction(value, focus?.focus ?? null) : null;
  return (
    <>
      {!focus && value && value !== 'error' && (
        <p role="status">Focus unavailable or loading; this suggestion does not account for it.</p>
      )}
      {value === null && <p role="status">Loading your next action…</p>}
      {value === 'error' && (
        <div role="status" className={styles.alert}>
          Your next action could not be loaded.{' '}
          <button className={styles.secondary} type="button" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </button>
        </div>
      )}
      {value &&
        value !== 'error' &&
        (action ? (
          <div>
            <p>{action.reason}</p>
            <Link className={styles.primary} to={action.to}>
              {action.label}
            </Link>
          </div>
        ) : (
          <p>Nothing due or new in this track. Choose an area below to practice.</p>
        ))}
    </>
  );
}
