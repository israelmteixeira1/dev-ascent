import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DueSummary } from '@devascent/domain';
import { nextAction } from './Journey';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { mockApi, SIGNED_IN } from '../test/api';

describe('home journey', () => {
  it.each(['/arena', '/arena/two-sum', '/flashcards'])(
    'preserves the track in the home breadcrumb from %s',
    async (path) => {
      mockApi({ 'GET /api/me': SIGNED_IN });
      render(
        <MemoryRouter initialEntries={[`${path}?track=telnyx-ai-fde`]}>
          <App />
        </MemoryRouter>,
      );
      expect(await screen.findByRole('link', { name: 'DevAscent' })).toHaveAttribute('href', '/?track=telnyx-ai-fde');
    },
  );
  it.each(['/arena', '/arena/two-sum', '/flashcards'])(
    'keeps the plain home breadcrumb without a track from %s',
    async (path) => {
      mockApi({ 'GET /api/me': SIGNED_IN });
      render(
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>,
      );
      expect(await screen.findByRole('link', { name: 'DevAscent' })).toHaveAttribute('href', '/');
    },
  );
  it('returns from Arena to the selected home track and keeps compatible card links', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/due': { body: empty } });
    render(
      <MemoryRouter initialEntries={['/arena?track=telnyx-ai-fde&other=ignored']}>
        <App />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('link', { name: 'DevAscent' }));
    expect(await screen.findByRole('combobox', { name: 'Track' })).toHaveValue('telnyx-ai-fde');
    expect(screen.getByRole('link', { name: /^Flashcards/ })).toHaveAttribute(
      'href',
      '/flashcards?track=telnyx-ai-fde',
    );
    expect(screen.getByRole('link', { name: /^LeetCode Arena/ })).toHaveAttribute('href', '/arena?track=telnyx-ai-fde');
  });
  it('suggests a due review before new work and explains why', async () => {
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': {
        body: {
          track: 'general',
          generatedAt: '2026-01-01T00:00:00Z',
          flashcards: { due: 4, new: 3, decks: [] },
          arena: { reviews: [], unattempted: 5 },
        },
      },
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Next action' })).toBeInTheDocument();
    expect(await screen.findByText(/1 card ready for review/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review flashcards' })).toHaveAttribute(
      'href',
      '/flashcards/review?track=general',
    );
  });
});

const empty: DueSummary = {
  track: 'general',
  generatedAt: '20220201',
  flashcards: { due: 0, new: 0, decks: [] },
  arena: { reviews: [], unattempted: 0 },
};
const problem = (slug: string, reviewAt: string) => ({
  slug,
  title: slug,
  reviewAt,
  difficulty: 'easy' as const,
  pattern: 'hash',
  lastOutcome: 'failed' as const,
});

describe('deterministic suggestions', () => {
  it('chooses the oldest Arena review over new cards and problems', () => {
    const result = nextAction({
      ...empty,
      flashcards: { due: 3, new: 3, decks: [] },
      arena: { reviews: [problem('later', '2026-01-02'), problem('oldest', '2026-01-01')], unattempted: 9 },
    });
    expect(result?.label).toBe('Review oldest');
    expect(result?.to).toBe('/arena/oldest?track=general');
  });
  it('does not count new cards twice and returns no suggestion when empty', () => {
    expect(nextAction({ ...empty, flashcards: { due: 3, new: 3, decks: [] } })?.reason).toMatch('3 new cards');
    expect(nextAction(empty)).toBeNull();
  });
  it('offers unattempted Arena work only when there are no reviews or cards', () => {
    expect(nextAction({ ...empty, arena: { reviews: [], unattempted: 2 } })?.to).toBe('/arena?track=general');
  });
});

describe('journey states', () => {
  it('shows loading when returning to a track until its new request finishes', async () => {
    const pending: Array<(value: { body: DueSummary }) => void> = [];
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/due': () => new Promise((resolve) => pending.push(resolve)) });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText('Loading your next action…');
    await waitFor(() => expect(pending).toHaveLength(1));
    pending[0]!({ body: empty });
    await screen.findByText(/Nothing due or new/);
    const select = screen.getByRole('combobox', { name: 'Track' });
    await userEvent.selectOptions(select, 'telnyx-ai-fde');
    await waitFor(() => expect(pending).toHaveLength(2));
    await userEvent.selectOptions(select, 'general');
    expect(screen.getByText('Loading your next action…')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing due or new/)).not.toBeInTheDocument();
    await waitFor(() => expect(pending).toHaveLength(3));
    pending[2]!({ body: { ...empty, arena: { reviews: [], unattempted: 2 } } });
    expect(await screen.findByRole('link', { name: 'Explore Arena problems' })).toBeInTheDocument();
  });
  it('loads the selected track and keeps manual choices available', async () => {
    let resolve!: (value: { body: DueSummary }) => void;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Loading your next action…')).toHaveAttribute('role', 'status');
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    resolve({ body: empty });
    expect(await screen.findByText(/Nothing due or new/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /System Design Lab/ })).toHaveAttribute('href', '/system-design');
    expect(screen.getByRole('link', { name: /^Flashcards/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^LeetCode Arena/ })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Track' }), 'telnyx-ai-fde');
    expect(screen.getByText('Loading your next action…')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Flashcards/ })).toHaveAttribute(
      'href',
      '/flashcards?track=telnyx-ai-fde',
    );
    expect(screen.getByRole('link', { name: /^LeetCode Arena/ })).toHaveAttribute('href', '/arena?track=telnyx-ai-fde');
  });
  it('reports an error and retries without losing manual navigation', async () => {
    let calls = 0;
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/due': () => (++calls === 1 ? { status: 503 } : { body: empty }) });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const error = await screen.findByText(/Your next action could not be loaded/);
    expect(error).toHaveAttribute('role', 'status');
    await userEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Nothing due or new/)).toBeInTheDocument();
  });
  it.each(['track change', 'new session'] as const)('ignores a late 401 after %s', async (change) => {
    let rejectOld!: (value: { status: number }) => void;
    let calls = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': () =>
        ++calls === 1
          ? new Promise((resolve) => {
              rejectOld = resolve;
            })
          : { body: empty },
    });
    const first = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText('Loading your next action…');
    await waitFor(() => expect(rejectOld).toBeTypeOf('function'));
    if (change === 'track change')
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Track' }), 'telnyx-ai-fde');
    else {
      first.unmount();
      render(
        <MemoryRouter>
          <App />
        </MemoryRouter>,
      );
    }
    await screen.findByText(/Nothing due or new/);
    await act(async () => {
      rejectOld({ status: 401 });
      await Promise.resolve();
    });
    expect(screen.getByText(/Nothing due or new/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
  });
  it('expires the session on 401', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/due': { status: 401 } });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute(
      'href',
      '/api/auth/github?next=%2F',
    );
  });
});
