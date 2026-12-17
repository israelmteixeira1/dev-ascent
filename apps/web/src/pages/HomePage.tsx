import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { trackOrDefault } from '../content/tracks';
import { useSession } from '../auth/session';
import { useInterviewCapability } from '../auth/interview-capability';
import styles from './pages.module.css';
import { Journey } from './Journey';
import { ResumeDraft } from './ResumeDraft';

export function HomePage() {
  const { user, signOut } = useSession();
  const capability = useInterviewCapability();
  const [params] = useSearchParams();
  const trackQuery = params.has('track')
    ? `?${new URLSearchParams({ track: trackOrDefault(params.get('track')).slug })}`
    : '';
  const [signOutFailed, setSignOutFailed] = useState(false);
  const onSignOut = () => {
    setSignOutFailed(false);
    void signOut().then((done) => setSignOutFailed(done === false));
  };

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1>DevAscent</h1>
        <p className={styles.lead}>Practice for technical interviews, in English.</p>
        <p className={styles.meta}>
          <span>Signed in as {user?.name}</span>
          <button type="button" className={styles.secondary} onClick={onSignOut}>
            Sign out
          </button>
        </p>
        {signOutFailed && (
          <p className={styles.alert} role="alert">
            Sign-out failed. Try again.
          </p>
        )}
      </header>
      <Journey />
      <ResumeDraft key={user?.id} />
      {capability.status === 'error' && (
        <p role="status">
          Could not check interview availability.{' '}
          <button type="button" onClick={capability.retry}>
            Try again
          </button>
        </p>
      )}
      <h2>Choose an activity</h2>
      <p>Choose any area below to practice.</p>
      <ul className={styles.cards}>
        {capability.status === 'on' && (
          <li>
            <Link className={styles.card} to={`/interviews${trackQuery}`}>
              <span className={styles.cardTitle}>Guided interviews</span>
            </Link>
          </li>
        )}
        <li>
          <Link className={styles.card} to="/system-design">
            <span className={styles.cardTitle}>System Design Lab</span>
            <span className={styles.cardText}>
              Draw an architecture, simulate it under load and explain your design in English.
            </span>
          </Link>
        </li>
        <li>
          <Link className={styles.card} to={`/flashcards${trackQuery}`}>
            <span className={styles.cardTitle}>Flashcards</span>
            <span className={styles.cardText}>
              Review concepts every day with spaced repetition and rehearse your behavioral stories.
            </span>
          </Link>
        </li>
        <li>
          <Link className={styles.card} to={`/arena${trackQuery}`}>
            <span className={styles.cardTitle}>LeetCode Arena</span>
            <span className={styles.cardText}>
              Solve coding problems in Python against a timer, with a local judge and spaced reviews.
            </span>
          </Link>
        </li>
      </ul>
    </main>
  );
}
