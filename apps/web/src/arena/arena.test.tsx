import { MemoryRouter } from '../test/interview-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useNavigate } from 'react-router';
import * as sessionModule from '../auth/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArenaProblem, ProblemAttempt, ProblemSummary, RunReport } from '@devascent/domain';
import { App } from '../App';
import { callsOf, mockApi, SIGNED_IN } from '../test/api';
import { draftKey, ProblemPage, type Draft } from './ProblemPage';

const NEW = { attemptCount: 0, lastAttempt: null, nextReviewAt: null, due: true };

const summary = (overrides: Partial<ProblemSummary> & Pick<ProblemSummary, 'slug' | 'title'>): ProblemSummary => ({
  leetcodeUrl: `https://leetcode.com/problems/${overrides.slug}/`,
  pattern: 'hash-map',
  difficulty: 'easy',
  priority: 1,
  order: 1,
  summary: `Summary of ${overrides.title}.`,
  status: 'draft',
  verifiedAgainstLeetCode: false,
  progress: NEW,
  ...overrides,
});

const STARTER = 'def two_sum(nums: list[int], target: int) -> list[int]:\n    pass\n';

const TWO_SUM: ArenaProblem = {
  ...summary({ slug: 'two-sum', title: 'Two Sum' }),
  kind: 'function',
  functionSignature: 'def two_sum(nums: list[int], target: int) -> list[int]',
  starterCode: STARTER,
  timeLimitS: 2,
  visibleCases: [
    { name: 'pair at the start', args: [[2, 7, 11, 15], 9], expected: [0, 1] },
    { name: 'equal values', args: [[3, 3], 6], expected: [0, 1] },
  ],
  hiddenCaseCount: 2,
  attempts: [],
};

const REPORT: RunReport = {
  status: 'failed',
  totalMs: 9,
  error: null,
  cases: [
    {
      hidden: false,
      name: 'pair at the start',
      status: 'passed',
      durationMs: 2,
      input: [[2, 7, 11, 15], 9],
      expected: [0, 1],
      actual: [0, 1],
      stdout: '',
    },
    {
      hidden: false,
      name: 'equal values',
      status: 'failed',
      durationMs: 3,
      input: [[3, 3], 6],
      expected: [0, 1],
      actual: [0, 0],
      stdout: 'debug line\n',
    },
    { hidden: true, name: 'zeros', status: 'passed', durationMs: 2 },
    { hidden: true, name: 'values at the limits', status: 'error', durationMs: 2 },
  ],
};

const PASSED: RunReport = {
  ...REPORT,
  status: 'passed',
  cases: REPORT.cases.map((c) => ({ ...c, status: 'passed' as const })),
};

const SAVED: ProblemAttempt = {
  id: 'attempt-1',
  startedAt: '2026-11-16T12:00:00.000Z',
  durationSeconds: 75,
  outcome: 'failed',
  failedTest: 'equal values',
  stuckNote: 'Used the same index twice.',
  source: null,
};

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <App />
    </MemoryRouter>,
  );

const openTwoSum = async (problem: ArenaProblem = TWO_SUM, handlers: Parameters<typeof mockApi>[0] = {}) => {
  const spy = mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems/two-sum': { body: problem }, ...handlers });
  renderAt('/arena/two-sum');
  await screen.findByRole('heading', { name: 'Two Sum', level: 1 });
  await screen.findByRole('textbox', { name: 'Your solution (Python)' });
  return spy;
};

const editor = () => screen.getByRole('textbox', { name: 'Your solution (Python)' });

const chooseManualIfNeeded = async (container: HTMLElement = document.body) => {
  const select = within(container).queryByRole('combobox', { name: 'Manual outcome' });
  if (select && !select.hasAttribute('disabled')) await userEvent.selectOptions(select, 'failed');
};

beforeEach(() => {
  localStorage.clear();
  const tails = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (name: string, options: LockOptions | (() => unknown), cb?: () => unknown) => {
        const callback = typeof options === 'function' ? options : cb!;
        const signal = typeof options === 'function' ? undefined : options.signal;
        const prior = tails.get(name) ?? Promise.resolve();
        const result = prior
          .catch(() => {})
          .then(() => {
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            return callback();
          });
        tails.set(name, result);
        void result.then(
          () => {
            if (tails.get(name) === result) tails.delete(name);
          },
          () => {
            if (tails.get(name) === result) tails.delete(name);
          },
        );
        return result;
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  delete (navigator as { locks?: LockManager }).locks;
});

describe('long attempt history', () => {
  it('does not expire the session when an old pagination request returns 401 after changing problems', async () => {
    let resolvePage!: (reply: { status: number; body: null }) => void;
    const pending = new Promise<{ status: number; body: null }>((resolve) => {
      resolvePage = resolve;
    });
    const pageRequest = vi.fn(() => pending);
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems/two-sum': { body: { ...TWO_SUM, attempts: [SAVED], attemptsTruncated: true } },
      'GET /api/arena/problems/other': { body: { ...TWO_SUM, slug: 'other', title: 'Other problem' } },
      'GET /api/arena/problems/two-sum/attempts': pageRequest,
    });
    function Navigate() {
      const navigate = useNavigate();
      return <button onClick={() => void navigate('/arena/other')}>Other</button>;
    }
    render(
      <MemoryRouter initialEntries={['/arena/two-sum']}>
        <Navigate />
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: /load more/i });
    await userEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(pageRequest).toHaveBeenCalledTimes(1));
    await userEvent.click(screen.getByRole('button', { name: 'Other' }));
    await screen.findByRole('heading', { name: 'Other problem' });
    await act(async () => {
      resolvePage({ status: 401, body: null });
      await pending;
    });
    expect(screen.getByRole('heading', { name: 'Other problem' })).toBeInTheDocument();
  });

  it.each(['account switch', 'unmount'] as const)('ignores a late pagination 401 after %s', async (change) => {
    let resolvePage!: (reply: { status: number; body: null }) => void;
    const pending = new Promise<{ status: number; body: null }>((resolve) => {
      resolvePage = resolve;
    });
    const expire = vi.fn();
    const session = {
      status: 'signed-in' as const,
      user: { id: 'user-1', name: 'Ada' },
      signOut: () => Promise.resolve(true),
      signOutPending: false,
      expire,
    };
    const spy = vi.spyOn(sessionModule, 'useSession').mockReturnValue(session);
    const pageRequest = vi.fn(() => pending);
    mockApi({
      'GET /api/arena/problems/two-sum': { body: { ...TWO_SUM, attempts: [SAVED], attemptsTruncated: true } },
      'GET /api/arena/problems/two-sum/attempts': pageRequest,
    });
    const view = (show: boolean) => (
      <MemoryRouter initialEntries={['/arena/two-sum']}>
        <Routes>
          <Route path="/arena/:slug" element={show ? <ProblemPage /> : <p>Left</p>} />
        </Routes>
      </MemoryRouter>
    );
    const rendered = render(view(true));
    await screen.findByRole('button', { name: /load more/i });
    await userEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(pageRequest).toHaveBeenCalledTimes(1));
    if (change === 'account switch') {
      spy.mockReturnValue({ ...session, user: { id: 'user-2', name: 'Grace' } });
      rendered.rerender(view(true));
      await screen.findByRole('heading', { name: 'Two Sum' });
    } else {
      rendered.rerender(view(false));
      expect(screen.getByText('Left')).toBeInTheDocument();
    }
    await act(async () => {
      resolvePage({ status: 401, body: null });
      await pending;
    });
    expect(expire).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('expires the session for a current pagination 401', async () => {
    await openTwoSum(
      { ...TWO_SUM, attempts: [SAVED], attemptsTruncated: true },
      { 'GET /api/arena/problems/two-sum/attempts': { status: 401, body: null } },
    );
    await userEvent.click(screen.getByRole('button', { name: /load more/i }));
    expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('loads and restores an older attempt beyond the initial 50', async () => {
    const attempts = Array.from({ length: 50 }, (_, i) => ({ ...SAVED, id: `recent-${i}`, source: `recent ${i}` }));
    const older = { ...SAVED, id: 'old', source: 'old saved source', stuckNote: 'older note' };
    await openTwoSum(
      { ...TWO_SUM, attempts, attemptsTruncated: true },
      {
        'GET /api/arena/problems/two-sum/attempts': { body: { attempts: [older], nextCursor: null } },
      },
    );
    await userEvent.click(screen.getByRole('button', { name: /load more/i }));
    expect(await screen.findByText('older note')).toBeInTheDocument();
    const item = screen.getByText('older note').closest('li')!;
    await userEvent.click(within(item).getByText('View submitted code'));
    await userEvent.click(within(item).getByRole('button', { name: 'Restore code' }));
    expect(editor()).toHaveValue('old saved source');
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
  });

  it('keeps the saved attempt and offers progress retry when refresh fails', async () => {
    let loads = 0;
    await openTwoSum(TWO_SUM, {
      'GET /api/arena/problems/two-sum': () =>
        ++loads === 2
          ? { status: 503, body: { error: { code: 'unavailable', message: 'unavailable' } } }
          : { body: { ...TWO_SUM, progress: { ...NEW, nextReviewAt: '2027-01-19T12:00:00.000Z' } } },
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(await screen.findByText(/Progress could not be refreshed/)).toBeInTheDocument();
    expect(screen.getByText(SAVED.stuckNote)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry progress' }));
    expect(await screen.findByText(/Next review on.*Jan.*19.*2027/i)).toBeInTheDocument();
  });

  it('uses the server progress after saving a truncated history', async () => {
    const attempts = Array.from({ length: 50 }, (_, i) => ({ ...SAVED, id: `recent-${i}` }));
    const server = { ...NEW, attemptCount: 101, nextReviewAt: '2027-01-19T12:00:00.000Z' };
    let loads = 0;
    await openTwoSum(TWO_SUM, {
      'GET /api/arena/problems/two-sum': () => ({
        body: {
          ...TWO_SUM,
          attempts,
          attemptsTruncated: true,
          progress: ++loads === 1 ? { ...NEW, attemptCount: 100 } : server,
        },
      }),
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(await screen.findByText(/Next review on.*Jan.*19.*2027/i)).toBeInTheDocument();
  });
});

describe('arena list', () => {
  it('offers another track when the default track has no problems', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems': { body: [] } });
    renderAt('/arena');
    expect(await screen.findByText(/This track has no problems yet/)).toBeInTheDocument();
    expect(screen.getByText(/choose another track/i)).toBeInTheDocument();
  });
  const problems: ProblemSummary[] = [
    summary({
      slug: 'two-sum',
      title: 'Two Sum',
      progress: { ...NEW, attemptCount: 1, nextReviewAt: '2026-11-14T12:00:00.000Z' },
    }),
    summary({
      slug: 'lru-cache',
      title: 'LRU Cache',
      difficulty: 'medium',
      order: 6,
      verifiedAgainstLeetCode: true,
      progress: {
        attemptCount: 2,
        lastAttempt: { startedAt: '2026-11-15T12:00:00.000Z', outcome: 'passed' },
        nextReviewAt: '2026-11-18T12:00:00.000Z',
        due: false,
      },
    }),
    summary({ slug: 'valid-palindrome', title: 'Valid Palindrome', priority: 2 }),
  ];

  it('is linked from the home page', async () => {
    renderAt('/');
    expect(await screen.findByRole('link', { name: /LeetCode Arena/ })).toHaveAttribute('href', '/arena');
  });

  it('splits the priority list from the backlog and says where each problem stands', async () => {
    const spy = mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems': { body: problems } });
    renderAt('/arena?track=telnyx-ai-fde');
    const priority = await screen.findByRole('region', { name: 'Priority list' });
    const twoSum = within(priority).getByRole('link', { name: /Two Sum/ });
    expect(twoSum).toHaveAttribute('href', '/arena/two-sum?track=telnyx-ai-fde');
    expect(twoSum).toHaveTextContent('easyhash-mapUnverifiedDue');
    const lru = within(priority).getByRole('link', { name: /LRU Cache/ });
    expect(lru).toHaveTextContent('Next review Nov 18, 2026');
    expect(lru).not.toHaveTextContent('Unverified');
    expect(within(screen.getByRole('region', { name: 'Backlog' })).getByRole('link')).toHaveTextContent('New');
    expect(screen.getByText('1 problem to review today.')).toBeInTheDocument();
    expect(callsOf(spy).some((c) => c.path === '/api/arena/problems')).toBe(true);
  });

  it('returns to the selected track through the problem breadcrumb', async () => {
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems': { body: problems },
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
    });
    renderAt('/arena?track=telnyx-ai-fde');
    await userEvent.click(await screen.findByRole('link', { name: /Two Sum/ }));
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await userEvent.click(screen.getByRole('link', { name: 'LeetCode Arena' }));
    expect(await screen.findByRole('combobox', { name: 'Track' })).toHaveValue('telnyx-ai-fde');
  });

  it('offers to try again when the list fails to load', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems': { status: 503, body: null } });
    renderAt('/arena');
    expect(await screen.findByRole('alert')).toHaveTextContent('The problems could not be loaded.');
  });
});

describe('arena problem', () => {
  it('blocks oversized Unicode source before saving and preserves the draft', async () => {
    const spy = await openTwoSum();
    const source = '😀'.repeat(25_000) + 'a';
    fireEvent.change(editor(), { target: { value: source } });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/50,000.*draft/i);
    expect(callsOf(spy).filter((c) => c.path.endsWith('/attempts'))).toHaveLength(0);
    await vi.waitFor(() =>
      expect((JSON.parse(localStorage.getItem(draftKey('user-1', 'two-sum'))!) as Draft).source).toBe(source),
    );
  });
  it('accepts source at the UTF-16 limit', async () => {
    const source = '😀'.repeat(25_000);
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    fireEvent.change(editor(), { target: { value: source } });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved\./);
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({ source });
  });
  it('retains keyboard focus when revealing the last hint and approach', async () => {
    await openTwoSum({ ...TWO_SUM, hints: ['Only hint'], approach: 'Approach secret' });
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Show hint 1' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Only hint')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide hints' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: /show approach/i })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Approach secret')).toBeInTheDocument();
    const approach = screen.getByRole('button', { name: /hide approach/i });
    expect(approach).toHaveFocus();
    expect(approach).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: /show approach/i })).toHaveFocus();
    expect(screen.queryByText('Approach secret')).not.toBeInTheDocument();
    screen.getByRole('button', { name: 'Hide hints' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Show hint 1' })).toHaveFocus();
  });
  it('preserves current code when restoration is declined and restores on confirmation', async () => {
    await openTwoSum({
      ...TWO_SUM,
      attempts: [
        { ...SAVED, source: 'old code' },
        { ...SAVED, id: 'legacy', source: null },
      ],
    });
    expect(screen.getByText('No code saved for this attempt.')).toBeInTheDocument();
    await userEvent.click(screen.getByText('View submitted code'));
    expect(screen.getByText('old code')).toBeInTheDocument();
    await userEvent.clear(editor());
    await userEvent.type(editor(), 'new code');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await userEvent.click(screen.getByRole('button', { name: 'Restore code' }));
    expect(editor()).toHaveValue('new code');
    await userEvent.click(screen.getByRole('button', { name: 'Restore code' }));
    expect(editor()).toHaveValue('old code');
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockRestore();
  });
  it('shows original editorial while revealing hints progressively and solution only on request', async () => {
    await openTwoSum({
      ...TWO_SUM,
      statement: 'Original statement',
      constraints: ['Unique constraint'],
      examples: [{ input: 'Input one', output: 'Output one', explanation: 'Explanation one' }],
      hints: ['First hint secret', 'Second hint secret'],
      approach: 'Approach secret',
      complexity: 'O(n) secret',
    });
    expect(screen.getByText('Original statement')).toBeInTheDocument();
    expect(screen.getByText('Unique constraint')).toBeInTheDocument();
    expect(screen.getByText('Explanation one')).toBeInTheDocument();
    expect(screen.queryByText('First hint secret')).not.toBeInTheDocument();
    expect(screen.queryByText('Approach secret')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /show hint/i }));
    expect(screen.getByText('First hint secret')).toBeInTheDocument();
    expect(screen.queryByText('Second hint secret')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /show hint/i }));
    expect(screen.getByText('Second hint secret')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /hide hints/i }));
    expect(screen.queryByText('First hint secret')).not.toBeInTheDocument();
    expect(screen.queryByText('Second hint secret')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /show approach/i }));
    expect(screen.getByText('Approach secret')).toBeInTheDocument();
    expect(screen.getByText('O(n) secret')).toBeInTheDocument();
  });
  it('opens on the starter code with the unverified warning and the examples', async () => {
    await openTwoSum();
    expect(editor()).toHaveValue(STARTER);
    expect(screen.getByText('Unverified')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Statement on LeetCode' })).toHaveAttribute(
      'href',
      'https://leetcode.com/problems/two-sum/',
    );
    const examples = screen.getByRole('region', { name: 'Examples' });
    expect(examples).toHaveTextContent('[2,7,11,15], 9');
    expect(examples).toHaveTextContent('Plus 2 hidden cases');
  });

  it('says it when the problem does not exist', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN });
    renderAt('/arena/nope');
    expect(await screen.findByText('This problem does not exist.')).toBeInTheDocument();
  });

  it.each([
    ['easy', '25:00'],
    ['medium', '35:00'],
    ['hard', '45:00'],
  ] as const)('times an %s problem at %s by default, and the time box can change', async (difficulty, box) => {
    await openTwoSum({ ...TWO_SUM, difficulty });
    expect(screen.getByTitle('Active time on this practice')).toHaveTextContent(`00:00 / ${box}`);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Time box' }), '60');
    expect(screen.getByTitle('Active time on this practice')).toHaveTextContent('00:00 / 60:00');
  });

  it('indents with Tab and lets Esc, then Tab, leave the editor', async () => {
    await openTwoSum();
    await userEvent.clear(editor());
    await userEvent.type(editor(), 'def f():{Enter}x{Tab}y');
    expect(editor()).toHaveValue('def f():\n    x    y');
    expect(editor()).toHaveFocus();
    await userEvent.keyboard('{Escape}{Tab}');
    expect(editor()).not.toHaveFocus();
  });

  it('runs the code and shows the visible cases in full and the hidden ones as pass or fail', async () => {
    const spy = await openTwoSum(TWO_SUM, { 'POST /api/arena/problems/two-sum/run': { body: REPORT } });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));

    const results = await screen.findByRole('region', { name: 'Results' });
    expect(within(results).getByRole('status')).toHaveTextContent('2 of 4 cases passed · 9 ms');
    const visible = within(results).getByRole('list', { name: 'Visible cases' });
    const failed = within(visible).getAllByRole('listitem')[1]!;
    expect(failed).toHaveTextContent('Wrong answer');
    expect(failed).toHaveTextContent('Input[3,3], 6Expected[0,1]Output[0,0]');
    expect(failed).toHaveTextContent('debug line');

    const hidden = within(results).getAllByRole('list', { name: 'Hidden cases' })[0]!;
    expect(
      within(hidden)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Passedzeros2 ms', 'Errorvalues at the limits2 ms']);
    expect(callsOf(spy).find((c) => c.method === 'POST')?.body).toEqual({ source: STARTER });
  });

  it('shows why a solution did not load', async () => {
    await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/run': {
        body: { status: 'compile-error', totalMs: 0, error: 'SyntaxError: invalid syntax', cases: [] },
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const results = await screen.findByRole('region', { name: 'Results' });
    expect(results).toHaveTextContent('The solution could not be loaded.');
    expect(results).toHaveTextContent('SyntaxError: invalid syntax');
  });

  it('passes on what the API says when the judge is busy', async () => {
    await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/run': {
        status: 409,
        body: { error: { code: 'judge_busy', message: 'The judge is running another solution.' } },
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The judge is running another solution.');
  });

  it('records a failed attempt with the first failure, the time and the note, then starts over', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const spy = await openTwoSum(TWO_SUM, {
      'GET /api/arena/problems/two-sum': {
        body: { ...TWO_SUM, progress: { ...NEW, nextReviewAt: '2026-11-17T12:00:00.000Z' } },
      },
      'POST /api/arena/problems/two-sum/run': { body: REPORT },
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    // The page is on screen before its effects run: wait for the timer to start before time moves on.
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    act(() => {
      vi.advanceTimersByTime(75_000);
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    await user.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByRole('region', { name: 'Results' });
    expect(screen.getByText(/first failure on “equal values”/)).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Where did you get stuck?' }), 'Used the same index twice.');
    await chooseManualIfNeeded();
    await user.click(screen.getByRole('button', { name: 'Save attempt' }));

    expect(await screen.findByText(/Attempt saved\. Next review on/)).toBeInTheDocument();
    const body = callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      durationSeconds: 75,
      outcome: 'failed',
      failedTest: 'equal values',
      stuckNote: 'Used the same index twice.',
      source: STARTER,
    });
    expect(new Date(body.startedAt as string).getTime()).not.toBeNaN();

    const history = screen.getByRole('region', { name: 'Your attempts' });
    expect(history).toHaveTextContent('Recorded outcome: FailedNov 16, 20261 min 15 sFailed on “equal values”');
    expect(history).toHaveTextContent('Outcomes are client-reported and are not certified');
    expect(history).toHaveTextContent('Used the same index twice.');
    // A new attempt: the results and the note are gone.
    expect(screen.queryByRole('region', { name: 'Results' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Where did you get stuck?' })).toHaveValue('');
  });

  it('keeps the current problem visible when a previous problem save finishes late', async () => {
    let resolveSave!: (reply: { status: number; body: ProblemAttempt }) => void;
    const pending = new Promise<{ status: number; body: ProblemAttempt }>((resolve) => {
      resolveSave = resolve;
    });
    const other = { ...TWO_SUM, slug: 'other', title: 'Other problem' };
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
      'GET /api/arena/problems/other': { body: other },
      'GET /api/arena/problems': { body: [summary({ slug: 'other', title: 'Other problem' })] },
      'POST /api/arena/problems/two-sum/attempts': () => pending,
    });
    function Navigate() {
      const navigate = useNavigate();
      return <button onClick={() => void navigate('/arena/other')}>Navigate directly</button>;
    }
    render(
      <MemoryRouter initialEntries={['/arena/two-sum']}>
        <Navigate />
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await userEvent.click(screen.getByRole('button', { name: 'Navigate directly' }));
    await screen.findByRole('heading', { name: 'Other problem' });
    await act(async () => {
      resolveSave({ status: 201, body: SAVED });
      await pending;
    });
    expect(screen.getByRole('heading', { name: 'Other problem' })).toBeInTheDocument();
    expect(screen.queryByText(/Loading the problem/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Attempt saved/)).not.toBeInTheDocument();
  });

  it.each(['save', 'run'])(
    'does not expire the session when %s returns 401 after leaving the problem',
    async (action) => {
      let resolveSave!: (reply: { status: number; body: null }) => void;
      const pending = new Promise<{ status: number; body: null }>((resolve) => {
        resolveSave = resolve;
      });
      mockApi({
        'GET /api/me': SIGNED_IN,
        'GET /api/arena/problems/two-sum': { body: TWO_SUM },
        'GET /api/arena/problems/other': { body: { ...TWO_SUM, slug: 'other', title: 'Other problem' } },
        'POST /api/arena/problems/two-sum/attempts': () => pending,
        'POST /api/arena/problems/two-sum/run': () => pending,
      });
      function Navigate() {
        const navigate = useNavigate();
        return <button onClick={() => void navigate('/arena/other')}>Other</button>;
      }
      render(
        <MemoryRouter initialEntries={['/arena/two-sum']}>
          <Navigate />
          <App />
        </MemoryRouter>,
      );
      await screen.findByRole('heading', { name: 'Two Sum' });
      await screen.findByRole('textbox', { name: 'Your solution (Python)' });
      if (action === 'save') await chooseManualIfNeeded();
      await userEvent.click(screen.getByRole('button', { name: action === 'save' ? 'Save attempt' : 'Run' }));
      await userEvent.click(screen.getByRole('button', { name: 'Other' }));
      await screen.findByRole('heading', { name: 'Other problem' });
      await act(async () => {
        resolveSave({ status: 401, body: null });
        await pending;
      });
      expect(screen.getByRole('heading', { name: 'Other problem' })).toBeInTheDocument();
    },
  );

  it('preserves the draft when a save succeeds after leaving the problem', async () => {
    let resolveSave!: (reply: { status: number; body: ProblemAttempt }) => void;
    const pending = new Promise<{ status: number; body: ProblemAttempt }>((resolve) => {
      resolveSave = resolve;
    });
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
      'GET /api/arena/problems/other': { body: { ...TWO_SUM, slug: 'other', title: 'Other problem' } },
      'POST /api/arena/problems/two-sum/attempts': () => pending,
    });
    function Navigate() {
      const navigate = useNavigate();
      return <button onClick={() => void navigate('/arena/other')}>Other</button>;
    }
    render(
      <MemoryRouter initialEntries={['/arena/two-sum']}>
        <Navigate />
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await userEvent.click(screen.getByRole('button', { name: 'Other' }));
    await screen.findByRole('heading', { name: 'Other problem' });
    expect(localStorage.getItem(draftKey('user-1', 'two-sum'))).not.toBeNull();
    await act(async () => {
      resolveSave({ status: 201, body: SAVED });
      await pending;
    });
    expect(localStorage.getItem(draftKey('user-1', 'two-sum'))).not.toBeNull();
  });

  it('keeps another open practice after the first practice is saved', async () => {
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    const first = renderAt('/arena/two-sum');
    await within(first.container).findByRole('heading', { name: 'Two Sum' });
    await vi.waitFor(() => expect(first.container.querySelector('#solution')).not.toBeNull());
    const second = renderAt('/arena/two-sum');
    await within(second.container).findByRole('heading', { name: 'Two Sum' });
    await vi.waitFor(() => expect(second.container.querySelector('#solution')).not.toBeNull());
    const secondEditor = second.container.querySelector<HTMLTextAreaElement>('#solution')!;
    await userEvent.clear(secondEditor);
    await userEvent.type(secondEditor, 'other tab work');
    fireEvent.change(first.container.querySelector('#manual-outcome')!, { target: { value: 'failed' } });
    await userEvent.click(within(first.container).getByRole('button', { name: 'Save attempt' }));
    await within(first.container).findByText('Used the same index twice.');
    second.unmount();
    const reopened = renderAt('/arena/two-sum');
    await within(reopened.container).findByRole('heading', { name: 'Two Sum' });
    await vi.waitFor(() => expect(reopened.container.querySelector('#solution')).not.toBeNull());
    expect(reopened.container.querySelector('#solution')).toHaveValue('other tab work');
  });

  it('does not overwrite another open practice when an older timer ticks', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
    });
    const first = renderAt('/arena/two-sum');
    await within(first.container).findByRole('heading', { name: 'Two Sum' });
    await vi.waitFor(() => expect(first.container.querySelector('#solution')).not.toBeNull());
    const second = renderAt('/arena/two-sum');
    await within(second.container).findByRole('heading', { name: 'Two Sum' });
    await vi.waitFor(() => expect(second.container.querySelector('#solution')).not.toBeNull());
    const secondEditor = second.container.querySelector<HTMLTextAreaElement>('#solution')!;
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    await user.clear(secondEditor);
    await user.type(secondEditor, 'other practice work');
    second.unmount();
    await act(() => {
      vi.advanceTimersByTime(1_000);
      return Promise.resolve();
    });
    first.unmount();
    const reopened = renderAt('/arena/two-sum');
    await within(reopened.container).findByRole('heading', { name: 'Two Sum' });
    await vi.waitFor(() => expect(reopened.container.querySelector('#solution')).not.toBeNull());
    expect(reopened.container.querySelector('#solution')).toHaveValue('other practice work');
  });

  it('does not clear a reopened draft when an earlier save completes', async () => {
    let resolveSave!: (reply: { status: number; body: ProblemAttempt }) => void;
    const pending = new Promise<{ status: number; body: ProblemAttempt }>((resolve) => {
      resolveSave = resolve;
    });
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
      'GET /api/arena/problems/other': { body: { ...TWO_SUM, slug: 'other', title: 'Other problem' } },
      'POST /api/arena/problems/two-sum/attempts': () => pending,
    });
    function Navigate() {
      const navigate = useNavigate();
      return (
        <>
          <button onClick={() => void navigate('/arena/other')}>Other</button>
          <button onClick={() => void navigate('/arena/two-sum')}>Return</button>
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={['/arena/two-sum']}>
        <Navigate />
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await userEvent.click(screen.getByRole('button', { name: 'Other' }));
    await screen.findByRole('heading', { name: 'Other problem' });
    await userEvent.click(screen.getByRole('button', { name: 'Return' }));
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await userEvent.clear(editor());
    await userEvent.type(editor(), 'new work');
    await act(async () => {
      resolveSave({ status: 201, body: SAVED });
      await pending;
    });
    expect(editor()).toHaveValue('new work');
    expect(JSON.parse(localStorage.getItem(draftKey('user-1', 'two-sum'))!)).toMatchObject({ source: 'new work' });
  });

  it('protects the draft while saving and starts a new attempt only after success', async () => {
    let resolveSave!: (reply: { status: number; body: ProblemAttempt }) => void;
    const pending = new Promise<{ status: number; body: ProblemAttempt }>((resolve) => {
      resolveSave = resolve;
    });
    const spy = await openTwoSum(TWO_SUM, { 'POST /api/arena/problems/two-sum/attempts': () => pending });
    const user = userEvent.setup();
    await user.clear(editor());
    await user.type(editor(), 'original code');
    const note = screen.getByRole('textbox', { name: 'Where did you get stuck?' });
    await user.type(note, 'original note');
    await chooseManualIfNeeded();
    await user.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(editor()).toHaveAttribute('readonly');
    expect(note).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Reset code' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Run' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/saving/i);
    await user.click(editor());
    await user.keyboard('{End}{Tab}{Enter}changed');
    await user.click(note);
    await user.keyboard('changed');
    expect(editor()).toHaveValue('original code');
    expect(note).toHaveValue('original note');
    expect(JSON.parse(localStorage.getItem(draftKey('user-1', 'two-sum'))!)).toMatchObject({
      source: 'original code',
      stuckNote: 'original note',
    });
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({
      stuckNote: 'original note',
      source: 'original code',
    });
    await act(async () => {
      resolveSave({ status: 201, body: SAVED });
      await pending;
    });
    expect(await screen.findByText(/Attempt saved/)).toBeInTheDocument();
    expect(editor()).toHaveValue(STARTER);
    expect(editor()).not.toHaveAttribute('readonly');
  });

  it.each(['server error', 'network error'])('restores editing and the draft after a %s', async (failure) => {
    let rejectSave!: (error: Error) => void;
    let resolveSave!: (reply: { status: number; body: null }) => void;
    const pending = new Promise<{ status: number; body: null }>((resolve, reject) => {
      resolveSave = resolve;
      rejectSave = reject;
    });
    await openTwoSum(TWO_SUM, { 'POST /api/arena/problems/two-sum/attempts': () => pending });
    const user = userEvent.setup();
    await user.clear(editor());
    await user.type(editor(), 'my code');
    const note = screen.getByRole('textbox', { name: 'Where did you get stuck?' });
    await user.type(note, 'my note');
    await chooseManualIfNeeded();
    await user.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(editor()).toHaveAttribute('readonly');
    await act(async () => {
      if (failure === 'network error') rejectSave(new Error('offline'));
      else resolveSave({ status: 503, body: null });
      await pending.catch(() => undefined);
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('The attempt could not be saved. Try again.');
    expect(editor()).not.toHaveAttribute('readonly');
    expect(note).not.toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeEnabled();
    await user.type(editor(), '!');
    await user.type(note, '!');
    expect(JSON.parse(localStorage.getItem(draftKey('user-1', 'two-sum'))!)).toMatchObject({
      source: 'my code!',
      stuckNote: 'my note!',
    });
  });

  it('records a passed attempt when the last run passed every case', async () => {
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/run': { body: PASSED },
      'POST /api/arena/problems/two-sum/attempts': {
        status: 201,
        body: { ...SAVED, outcome: 'passed', failedTest: null },
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByText('Your last run passed every case.')).toBeInTheDocument();
    expect(screen.getByText('Current judge report (not a certified result).')).toBeInTheDocument();
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved/);
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({
      outcome: 'passed',
      failedTest: null,
    });
  });

  it('requires a manual assessment when code changed after a passing run', async () => {
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/run': { body: PASSED },
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByText('Your last run passed every case.');
    await userEvent.type(editor(), '# broken');
    expect(screen.getByText(/The code changed after the last run/)).toBeInTheDocument();
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved/);
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({
      outcome: 'failed',
      failedTest: null,
    });
  });

  it('does not claim the latest run passed or save a pass when a rerun could not execute', async () => {
    let runs = 0;
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/run': () =>
        ++runs === 1
          ? { body: PASSED }
          : { status: 503, body: { error: { code: 'service_unavailable', message: 'Judge unavailable.' } } },
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByText('Your last run passed every case.');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Judge unavailable.');
    expect(screen.queryByText('Your last run passed every case.')).not.toBeInTheDocument();
    expect(screen.getByText(/latest run could not be completed/i)).toBeInTheDocument();
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved/);
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({ outcome: 'failed' });
  });

  it('does not treat a judge-error report as a failed solution', async () => {
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/run': {
        body: { status: 'judge-error', totalMs: 0, error: 'Infrastructure failure', cases: [] },
      },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByText(/latest run could not be completed/i);
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeDisabled();
    expect(callsOf(spy).filter((c) => c.path.endsWith('/attempts'))).toHaveLength(0);
  });

  it('allows an explicit self-assessed pass without a run', async () => {
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/attempts': {
        status: 201,
        body: { ...SAVED, outcome: 'passed', failedTest: null },
      },
    });
    expect(screen.getByText(/history does not distinguish/i)).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Manual outcome' }), 'passed');
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved/);
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({
      outcome: 'passed',
      failedTest: null,
    });
  });

  it('clears a manual assessment when code changes even if the change is reverted', async () => {
    await openTwoSum();
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeDisabled();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Manual outcome' }), 'passed');
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeEnabled();
    fireEvent.change(editor(), { target: { value: 'changed' } });
    fireEvent.change(editor(), { target: { value: STARTER } });
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeDisabled();
  });

  it('requires an explicit manual result when the judge is unavailable', async () => {
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/run': {
        status: 503,
        body: { error: { code: 'service_unavailable', message: 'Judge unavailable.' } },
      },
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    await screen.findByText('Judge unavailable.');
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeDisabled();
    expect(callsOf(spy).filter((c) => c.path.endsWith('/attempts'))).toHaveLength(0);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Manual outcome' }), 'failed');
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved/);
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({
      outcome: 'failed',
      failedTest: null,
    });
  });

  it('keeps the code across a reload until the attempt is saved', async () => {
    await openTwoSum(TWO_SUM, { 'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED } });
    await userEvent.clear(editor());
    await userEvent.type(editor(), 'x = 1');
    expect(JSON.parse(localStorage.getItem(draftKey('user-1', 'two-sum'))!)).toMatchObject({ source: 'x = 1' });

    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved/);
    await vi.waitFor(() => expect(localStorage.getItem(draftKey('user-1', 'two-sum'))).not.toBeNull());
    expect(JSON.parse(localStorage.getItem(draftKey('user-1', 'two-sum'))!)).toMatchObject({
      source: STARTER,
      elapsedSeconds: 0,
      stuckNote: '',
    });
    expect(editor()).toHaveValue(STARTER);
  });

  it('opens on the saved code', async () => {
    const draft: Draft = { source: 'x = 2', startedAt: '2026-11-16T10:00:00.000Z', elapsedSeconds: 30 };
    localStorage.setItem(draftKey('user-1', 'two-sum'), JSON.stringify(draft));
    await openTwoSum();
    expect(editor()).toHaveValue('x = 2');
    await userEvent.click(screen.getByRole('button', { name: 'Reset code' }));
    expect(editor()).toHaveValue(STARTER);
  });

  it('keeps the start and the time spent across a reload', async () => {
    const draft: Draft = { source: 'x = 2', startedAt: '2026-11-16T10:00:00.000Z', elapsedSeconds: 600 };
    localStorage.setItem(draftKey('user-1', 'two-sum'), JSON.stringify(draft));
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await screen.findByText(/Attempt saved/);
    const body = callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body as Record<string, unknown>;
    expect(body.startedAt).toBe('2026-11-16T10:00:00.000Z');
    expect(body.durationSeconds).toBeGreaterThanOrEqual(600);
  });

  it('restores the timer and selected time box with untouched starter code after reload', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems/two-sum': { body: TWO_SUM } });
    const page = renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Time box' }), '60');
    act(() => {
      vi.advanceTimersByTime(12_000);
    });
    await vi.waitFor(() =>
      expect((JSON.parse(localStorage.getItem(draftKey('user-1', 'two-sum'))!) as Draft).elapsedSeconds).toBe(12),
    );
    page.unmount();
    renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    expect(editor()).toHaveValue(STARTER);
    expect(screen.getByTitle('Active time on this practice')).toHaveTextContent('00:12 / 60:00');
  });

  it('restores unsaved notes after reload, including with starter code', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems/two-sum': { body: TWO_SUM } });
    const page = renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await userEvent.type(screen.getByRole('textbox', { name: 'Where did you get stuck?' }), 'Need a hash map');
    page.unmount();
    renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    expect(screen.getByRole('textbox', { name: 'Where did you get stuck?' })).toHaveValue('Need a hash map');
  });

  it('isolates a draft from another account and restores it for its owner', async () => {
    let id = 'user-1';
    mockApi({
      'GET /api/me': () => ({ body: { user: { id, name: 'User' } } }),
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
    });
    const first = renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await userEvent.clear(editor());
    await userEvent.type(editor(), 'secret code');
    first.unmount();
    id = 'user-2';
    const second = renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    expect(editor()).toHaveValue(STARTER);
    second.unmount();
    id = 'user-1';
    renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    expect(editor()).toHaveValue('secret code');
  });

  it('keeps the original start and duration after reopening an untouched practice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-16T10:00:00.000Z'));
    const spy = mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems/two-sum': { body: TWO_SUM },
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    localStorage.setItem(
      draftKey('user-1', 'two-sum'),
      JSON.stringify({
        source: STARTER,
        startedAt: '2026-11-16T10:00:00.000Z',
        elapsedSeconds: 600,
      }),
    );
    const page = renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    page.unmount();
    vi.setSystemTime(new Date('2026-11-20T10:00:00.000Z'));
    renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    await screen.findByRole('textbox', { name: 'Your solution (Python)' });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(callsOf(spy).find((c) => c.path.endsWith('/attempts'))?.body).toMatchObject({
      startedAt: '2026-11-16T10:00:00.000Z',
      durationSeconds: 600,
    });
  });

  it('never exposes an unowned legacy draft to the signed-in user', async () => {
    localStorage.setItem(
      'devascent:arena:draft:two-sum',
      JSON.stringify({ source: 'private legacy', startedAt: '2026-11-16T10:00:00.000Z', elapsedSeconds: 30 }),
    );
    await openTwoSum();
    expect(editor()).toHaveValue(STARTER);
    expect(screen.getByRole('alert')).toHaveTextContent(/legacy draft/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/private.*device/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/confirm.*owner/i);
    expect(screen.getByRole('alert')).toHaveTextContent(/manually/i);
    expect(screen.queryByText('private legacy')).not.toBeInTheDocument();
    expect(localStorage.getItem('devascent:arena:draft:two-sum')).toContain('private legacy');
    expect(localStorage.getItem(draftKey('user-1', 'two-sum')) ?? '').not.toContain('private legacy');
  });

  it('detects a draft changed while acquisition was waiting for the lock', async () => {
    const key = draftKey('user-1', 'two-sum');
    const original: Draft = { source: 'old', startedAt: '2026-11-16T10:00:00.000Z', elapsedSeconds: 0 };
    localStorage.setItem(key, JSON.stringify(original));
    let release!: () => void;
    const held = navigator.locks.request(key, async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      localStorage.setItem(key, JSON.stringify({ ...original, source: 'new owner work' }));
    });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems/two-sum': { body: TWO_SUM } });
    renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    expect(screen.queryByRole('textbox', { name: 'Your solution (Python)' })).not.toBeInTheDocument();
    await act(async () => {
      release();
      await held;
    });
    expect(await screen.findByRole('textbox', { name: 'Your solution (Python)' })).toHaveValue('new owner work');
    expect(JSON.parse(localStorage.getItem(key)!) as Draft).toMatchObject({ source: 'new owner work' });
  });

  it('cancels a queued acquisition on unmount without claiming the draft', async () => {
    const key = draftKey('user-1', 'two-sum');
    const original = JSON.stringify({ source: 'protected', startedAt: '2026-11-16T10:00:00.000Z', elapsedSeconds: 0 });
    localStorage.setItem(key, original);
    let release!: () => void;
    const held = navigator.locks.request(
      key,
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/arena/problems/two-sum': { body: TWO_SUM } });
    const page = renderAt('/arena/two-sum');
    await screen.findByRole('heading', { name: 'Two Sum' });
    page.unmount();
    await act(async () => {
      release();
      await held;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(localStorage.getItem(key)).toBe(original);
  });

  it('does not post an attempt after leaving while its snapshot lock is pending', async () => {
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    let release!: () => void;
    const held = navigator.locks.request(
      draftKey('user-1', 'two-sum'),
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(screen.getByText(/Saving attempt/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'LeetCode Arena' }));
    await act(async () => {
      release();
      await held;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(callsOf(spy).filter((c) => c.path.endsWith('/attempts'))).toHaveLength(0);
  });

  it('shows a confirmed save in history and blocks retry without Web Locks', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    const key = draftKey('user-1', 'two-sum');
    const original = JSON.stringify({ source: 'protected', startedAt: '2026-11-16T10:00:00.000Z', elapsedSeconds: 0 });
    localStorage.setItem(key, original);
    const spy = await openTwoSum(TWO_SUM, {
      'POST /api/arena/problems/two-sum/attempts': { status: 201, body: SAVED },
    });
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    await within(screen.getByRole('region', { name: 'Your attempts' })).findByText(SAVED.stuckNote);
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeDisabled();
    expect(callsOf(spy).filter((c) => c.path.endsWith('/attempts'))).toHaveLength(1);
    expect(localStorage.getItem(key)).toBe(original);
    expect(editor()).toHaveValue('protected');
    expect(editor()).toHaveAttribute('readonly');
    expect(screen.getByRole('textbox', { name: 'Where did you get stuck?' })).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Run' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Reset code' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Time box' })).toBeDisabled();
    expect(screen.getByText(/read.only.*copy.*return/i)).toBeInTheDocument();
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    expect(callsOf(spy).filter((c) => c.path.endsWith('/attempts'))).toHaveLength(1);
  });

  it('preserves a newer revision with the same owner when an earlier save completes', async () => {
    let resolveSave!: (reply: { status: number; body: ProblemAttempt }) => void;
    const pending = new Promise<{ status: number; body: ProblemAttempt }>((resolve) => {
      resolveSave = resolve;
    });
    await openTwoSum(TWO_SUM, { 'POST /api/arena/problems/two-sum/attempts': () => pending });
    await userEvent.type(editor(), ' work');
    await chooseManualIfNeeded();
    await userEvent.click(screen.getByRole('button', { name: 'Save attempt' }));
    const key = draftKey('user-1', 'two-sum');
    const snapshot = JSON.parse(localStorage.getItem(key)!) as Draft & { owner: string; rev: string };
    localStorage.setItem(key, JSON.stringify({ ...snapshot, source: 'newer', rev: crypto.randomUUID() }));
    await act(async () => {
      resolveSave({ status: 201, body: SAVED });
      await pending;
    });
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ source: 'newer', owner: snapshot.owner });
    expect(await screen.findByText(/Draft conflict/)).toHaveTextContent(/preserved/i);
    expect(editor()).toHaveValue(`${STARTER} work`);
    expect(
      within(screen.getByRole('region', { name: 'Your attempts' })).getByText(SAVED.stuckNote),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save attempt' })).toBeDisabled();
    expect(editor()).toHaveAttribute('readonly');
    expect(screen.getByRole('textbox', { name: 'Where did you get stuck?' })).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Run' })).toBeDisabled();
    expect(screen.getByText(/read.only.*copy.*return/i)).toBeInTheDocument();
  });

  it('warns and preserves existing data when Web Locks are unavailable', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    const original = JSON.stringify({ source: 'protected', startedAt: '2026-11-16T10:00:00.000Z', elapsedSeconds: 30 });
    localStorage.setItem(draftKey('user-1', 'two-sum'), original);
    await openTwoSum();
    await userEvent.type(editor(), ' changed');
    expect(screen.getByRole('alert')).toHaveTextContent(/lock.*unavailable/i);
    expect(localStorage.getItem(draftKey('user-1', 'two-sum'))).toBe(original);
  });

  it('preserves drafts when a secure UUID cannot be generated', async () => {
    const uuid = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
      throw new Error('unavailable');
    });
    try {
      const key = draftKey('user-1', 'two-sum');
      const original = JSON.stringify({
        source: 'protected',
        startedAt: '2026-11-16T10:00:00.000Z',
        elapsedSeconds: 0,
      });
      localStorage.setItem(key, original);
      await openTwoSum();
      await userEvent.type(editor(), ' changed');
      expect(await screen.findByText(/Draft lock unavailable/)).toBeInTheDocument();
      expect(localStorage.getItem(key)).toBe(original);
    } finally {
      uuid.mockRestore();
    }
  });

  it('ignores a saved draft it cannot read', async () => {
    localStorage.setItem(draftKey('user-1', 'two-sum'), 'not json');
    await openTwoSum();
    expect(editor()).toHaveValue(STARTER);
  });
});
