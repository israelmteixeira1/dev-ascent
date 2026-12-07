import { useInterviewCapability } from '../auth/interview-capability';
import { InterviewPage } from './InterviewPage';

export function InterviewRoute() {
  const { status, retry } = useInterviewCapability();
  if (status === 'loading') return <main role="status">Checking interview availability…</main>;
  if (status === 'error')
    return (
      <main>
        <p role="alert">Could not check interview availability.</p>
        <button type="button" onClick={retry}>
          Try again
        </button>
      </main>
    );
  if (status === 'off')
    return (
      <main>
        <p>Interviews are unavailable.</p>
      </main>
    );
  return <InterviewPage />;
}
