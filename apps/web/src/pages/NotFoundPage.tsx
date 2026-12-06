import { Link } from 'react-router';
import styles from './pages.module.css';

export function NotFoundPage({ title = 'Page not found' }: { title?: string }) {
  return (
    <main className={styles.page}>
      <h1>{title}</h1>
      {title === 'Page not found' ? (
        <nav aria-label="Explore DevAscent">
          <p>Choose an area to continue:</p>
          <ul>
            <li>
              <Link to="/">Home</Link>
            </li>
            <li>
              <Link to="/arena">LeetCode Arena</Link>
            </li>
            <li>
              <Link to="/flashcards">Flashcards</Link>
            </li>
            <li>
              <Link to="/system-design">System Design Lab</Link>
            </li>
          </ul>
        </nav>
      ) : (
        <p>
          <Link to="/system-design">Back to the challenges</Link>
        </p>
      )}
    </main>
  );
}
