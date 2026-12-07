import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import { ArenaPage } from './arena/ArenaPage';
import { ProblemPage } from './arena/ProblemPage';
import { RequireAuth, SessionProvider } from './auth/session';
import { RouteErrorBoundary } from './ErrorBoundary';
import { FlashcardsPage } from './flashcards/FlashcardsPage';
import { ReviewPage } from './flashcards/ReviewPage';
import { CatalogPage } from './pages/CatalogPage';
import { ChallengeIntroPage } from './pages/ChallengeIntroPage';
import { HomePage } from './pages/HomePage';
import { InterviewRoute } from './pages/InterviewRoute';
import { HowSimulationWorksPage } from './pages/HowSimulationWorksPage';
import { LoginPage } from './pages/LoginPage';
import { NotFoundPage } from './pages/NotFoundPage';

const WorkspacePage = lazy(() =>
  import('./pages/WorkspacePage').then(({ WorkspacePage }) => ({ default: WorkspacePage })),
);

export function App() {
  return (
    <RouteErrorBoundary>
      <SessionProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* Everything else needs a session. */}
          <Route element={<RequireAuth />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/interviews" element={<InterviewRoute />} />
            <Route path="/flashcards" element={<FlashcardsPage />} />
            <Route path="/flashcards/review" element={<ReviewPage />} />
            <Route path="/arena" element={<ArenaPage />} />
            <Route path="/arena/:slug" element={<ProblemPage />} />
            <Route path="/system-design" element={<CatalogPage />} />
            <Route path="/system-design/how-simulation-works" element={<HowSimulationWorksPage />} />
            <Route path="/system-design/:slug" element={<ChallengeIntroPage />} />
            <Route
              path="/system-design/:slug/attempts/:attemptId"
              element={
                <Suspense fallback={<main role="status">Loading workspace…</main>}>
                  <WorkspacePage />
                </Suspense>
              }
            />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </SessionProvider>
    </RouteErrorBoundary>
  );
}
