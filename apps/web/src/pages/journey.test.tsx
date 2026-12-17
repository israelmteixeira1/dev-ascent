import { MemoryRouter } from '../test/interview-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { DueSummary } from '@devascent/domain';
import { nextAction } from './Journey';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { mockApi, SIGNED_IN } from '../test/api';

describe('home journey', () => {
  it('preserves unrelated query parameters when changing track', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/due': { body: empty } });
    function Location() {
      const location = useLocation();
      return <output>{location.search}</output>;
    }
    render(
      <MemoryRouter initialEntries={['/?track=general&foo=one&foo=two']}>
        <App />
        <Location />
      </MemoryRouter>,
    );
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Track' }), 'telnyx-ai-fde');
    expect(screen.getByText('?track=telnyx-ai-fde&foo=one&foo=two')).toBeInTheDocument();
  });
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
  it('offers activities without implying a recommendation when empty', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/due': { body: empty } });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Choose an activity' })).toBeInTheDocument();
    expect(screen.queryByText(/ignore the suggestion/i)).not.toBeInTheDocument();
  });
  it('offers the latest saved global draft even when the next action fails', async () => {
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': { status: 503 },
      'GET /api/attempts/resume': {
        body: {
          attempt: {
            id: '1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
            challengeSlug: 'payment-gateway',
            status: 'draft',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-02T00:00:00.000Z',
          },
        },
      },
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Your next action could not be loaded/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /Resume.*Payment Gateway/i })).toHaveAttribute(
      'href',
      '/system-design/payment-gateway/attempts/1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
    );
    expect(screen.getByText(/Last saved/)).toBeInTheDocument();
    expect(screen.getByText(/not specific to your track/i)).toBeInTheDocument();
  });
  it('explains a newer server catalog without a futile retry', async () => {
    let calls = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': { body: empty },
      'GET /api/attempts/resume': () => {
        calls++;
        return {
          body: {
            attempt: {
              id: '1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
              challengeSlug: 'new-server-challenge',
              status: 'draft',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-02T00:00:00.000Z',
            },
          },
        };
      },
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const message = await screen.findByText(/reload the page/i);
    expect(message).toHaveAttribute('role', 'status');
    expect(within(message).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(calls).toBe(1);
  });
  it.each(['success', 'failure'] as const)('preserves keyboard focus during and after a retry: %s', async (outcome) => {
    let resolve!: (value: { status?: number; body?: unknown }) => void;
    let calls = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': { body: empty },
      'GET /api/attempts/resume': () =>
        ++calls === 1
          ? { status: 503 }
          : new Promise((r) => {
              resolve = r;
            }),
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const error = await screen.findByText(/Your saved draft could not be loaded/);
    const button = within(error).getByRole('button', { name: 'Try again' });
    const user = userEvent.setup();
    for (let i = 0; i < 10 && document.activeElement !== button; i++) await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls).toBe(2));
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(calls).toBe(2);
    await act(async () => {
      resolve(outcome === 'success' ? { body: { attempt: null } } : { status: 503 });
      await Promise.resolve();
    });
    expect(button).toHaveFocus();
    if (outcome === 'success')
      expect(await screen.findByText('No saved System Design drafts yet.')).toBeInTheDocument();
    else expect(await screen.findByText(/Your saved draft could not be loaded/)).toBeInTheDocument();
  });
  it('does not steal focus when the user tabs away while retrying', async () => {
    let resolve!: (value: { body: unknown }) => void;
    let calls = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': { body: empty },
      'GET /api/attempts/resume': () =>
        ++calls === 1
          ? { status: 503 }
          : new Promise((r) => {
              resolve = r;
            }),
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const button = within(await screen.findByText(/Your saved draft could not be loaded/)).getByRole('button', {
      name: 'Try again',
    });
    const user = userEvent.setup();
    for (let i = 0; i < 10 && document.activeElement !== button; i++) await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(calls).toBe(2));
    await user.tab();
    const next = document.activeElement;
    expect(next).not.toBe(button);
    await act(async () => {
      resolve({ body: { attempt: null } });
      await Promise.resolve();
    });
    expect(next).toHaveFocus();
  });
  it('retries a draft failure independently and distinguishes an empty result', async () => {
    let calls = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': { body: empty },
      'GET /api/attempts/resume': () => (++calls === 1 ? { status: 503 } : { body: { attempt: null } }),
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const error = await screen.findByText(/Your saved draft could not be loaded/);
    expect(error).toHaveAttribute('role', 'status');
    const user = userEvent.setup();
    const button = within(error).getByRole('button', { name: 'Try again' });
    for (let i = 0; i < 10 && document.activeElement !== button; i++) await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText('No saved System Design drafts yet.')).toBeInTheDocument();
  });
  it.each([
    ['null response', null],
    [
      'non UUID id',
      {
        attempt: {
          id: 'abc',
          challengeSlug: 'payment-gateway',
          status: 'draft',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
    ],
    [
      'non ISO date',
      {
        attempt: {
          id: '1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
          challengeSlug: 'payment-gateway',
          status: 'draft',
          createdAt: 'January 1, 2026',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
    ],
    ['missing attempt', {}],
    ['invalid attempt', { attempt: { id: 'secret-draft', challengeSlug: 'payment-gateway', status: 'draft' } }],
    [
      'unsafe path',
      {
        attempt: {
          id: '..',
          challengeSlug: 'payment-gateway',
          status: 'draft',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
    ],
    [
      'invalid date',
      {
        attempt: {
          id: '1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
          challengeSlug: 'payment-gateway',
          status: 'draft',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: 'not-a-date',
        },
      },
    ],
    [
      'submitted attempt',
      {
        attempt: {
          id: '1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
          challengeSlug: 'payment-gateway',
          status: 'submitted',
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      },
    ],
  ])('treats a malformed %s as a retryable error without exposing content', async (_label, body) => {
    let calls = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': { body: empty },
      'GET /api/attempts/resume': () => (++calls === 1 ? { body } : { body: { attempt: null } }),
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const error = await screen.findByText(/Your saved draft could not be loaded/);
    expect(screen.queryByText('No saved System Design drafts yet.')).not.toBeInTheDocument();
    expect(screen.queryByText(/secret-draft/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Resume.*Payment Gateway/i })).not.toBeInTheDocument();
    await userEvent.click(within(error).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No saved System Design drafts yet.')).toBeInTheDocument();
  });
  it.each(['401', '200'] as const)('ignores a late draft %s after changing accounts', async (reply) => {
    let resolve!: (value: { status?: number; body?: unknown }) => void;
    let calls = 0;
    let account = 0;
    mockApi({
      'GET /api/me': () => (account++ === 0 ? SIGNED_IN : { body: { user: { id: 'user-2', name: 'Bob' } } }),
      'GET /api/due': { body: empty },
      'GET /api/attempts/resume': () =>
        ++calls === 1
          ? new Promise((r) => {
              resolve = r;
            })
          : { body: { attempt: null } },
    });
    const first = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    first.unmount();
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText('No saved System Design drafts yet.');
    await act(async () => {
      resolve(
        reply === '401'
          ? { status: 401 }
          : {
              body: {
                attempt: {
                  id: '1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
                  challengeSlug: 'payment-gateway',
                  status: 'draft',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  updatedAt: '2026-01-02T00:00:00.000Z',
                },
              },
            },
      );
      await Promise.resolve();
    });
    expect(screen.getByText('Signed in as Bob')).toBeInTheDocument();
    expect(screen.getByText('No saved System Design drafts yet.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Resume.*Payment Gateway/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
  });
  it('keeps the global draft request across track changes and handles its current 401', async () => {
    let resolve!: (value: { status: number }) => void;
    let calls = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/due': { body: empty },
      'GET /api/attempts/resume': () => {
        calls++;
        return new Promise((r) => {
          resolve = r;
        });
      },
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Track' }), 'telnyx-ai-fde');
    expect(calls).toBe(1);
    await act(async () => {
      resolve({ status: 401 });
      await Promise.resolve();
    });
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });
  it('expires the session on a current draft 401', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/due': { body: empty }, 'GET /api/attempts/resume': { status: 401 } });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toBeInTheDocument();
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
  it('prefers the chosen focus only when both activities are at the same priority', () => {
    const both = {
      ...empty,
      flashcards: { due: 2, new: 1, decks: [] },
      arena: { reviews: [problem('oldest', '2026-01-01')], unattempted: 1 },
    };
    expect(nextAction(both, 'arena')?.label).toBe('Review oldest');
    expect(nextAction(both, 'arena')?.reason).toMatch(/focus/i);
    expect(nextAction(both, 'flashcards')?.label).toBe('Review flashcards');
    expect(nextAction({ ...both, flashcards: { due: 1, new: 1, decks: [] } }, 'flashcards')?.label).toBe(
      'Review oldest',
    );
    const newWork = { ...both, flashcards: { due: 1, new: 1, decks: [] }, arena: { reviews: [], unattempted: 1 } };
    expect(nextAction(newWork, 'arena')?.label).toBe('Explore Arena problems');
    expect(nextAction({ ...newWork, arena: { reviews: [], unattempted: 0 } }, 'arena')?.label).toBe('Study flashcards');
  });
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
