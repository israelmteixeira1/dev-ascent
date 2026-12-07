import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from '../test/interview-router';
import { callsOf, mockApi } from '../test/api';
import { InterviewPage } from './InterviewPage';

const session = vi.hoisted(() => ({ user: { id: 'one' }, expire: vi.fn() }));
vi.mock('../auth/session', () => ({ useSession: () => session }));
const questions = { version: 1, questions: [{ id: 'q', prompt: 'Question' }] };
const item = {
  id: 'i',
  state: {
    status: 'active',
    rowVersion: 1,
    durationSeconds: null,
    elapsedMs: 0,
    startedAt: '2026-01-01',
    activeSince: null,
    responses: [],
  },
};
const page = () => (
  <MemoryRouter>
    <InterviewPage />
  </MemoryRouter>
);
beforeEach(() => {
  sessionStorage.clear();
  session.user = { id: 'one' };
  session.expire.mockReset();
});

describe('expired interview session', () => {
  it.each(['/api/interviews/questions', '/api/interviews'])('explains a 401 loading %s', async (path) => {
    mockApi({
      'GET /api/interviews/questions': path.endsWith('questions') ? { status: 401 } : { body: questions },
      'GET /api/interviews': { status: 401 },
    });
    render(page());
    expect(await screen.findByRole('alert')).toHaveTextContent(/session expired/i);
    expect(screen.getByRole('button', { name: /retry loading/i })).toBeInTheDocument();
    expect(session.expire).not.toHaveBeenCalled();
  });
  it('keeps the creation key and tells the user to sign in and retry the same request', async () => {
    const spy = mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': { status: 401 },
    });
    render(page());
    await userEvent.click(await screen.findByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/session expired.*sign in.*same request/i);
    expect(sessionStorage.length).toBe(1);
    await userEvent.click(screen.getByRole('button', { name: 'Retry request' }));
    const posts = callsOf(spy).filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.headers.get('idempotency-key')).toBe(posts[0]!.headers.get('idempotency-key'));
    expect(session.expire).not.toHaveBeenCalled();
  });
  it.each(['open', 'delete'])('explains a 401 on %s without dropping the list', async (operation) => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [item] },
      'GET /api/interviews/i': { status: 401 },
      'DELETE /api/interviews/i': { status: 401 },
    });
    render(page());
    await userEvent.click(await screen.findByRole('button', { name: operation === 'open' ? 'Open' : 'Delete' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/session expired/i);
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
    expect(session.expire).not.toHaveBeenCalled();
  });
  it('preserves the draft when reloading a conflict receives 401', async () => {
    let loads = 0;
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [item] },
      'GET /api/interviews/i': () => (++loads === 1 ? { body: item } : { status: 401 }),
      'POST /api/interviews/i/responses': { status: 409 },
    });
    render(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(screen.getByLabelText('Answer'), 'draft');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reload server version' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/session expired/i);
    expect(screen.getByLabelText('Answer')).toHaveValue('draft');
    expect(session.expire).not.toHaveBeenCalled();
  });
  it('does not expire a new account when an old request returns 401', async () => {
    let resolve!: (value: { status: number }) => void;
    let loads = 0;
    mockApi({
      'GET /api/interviews/questions': () =>
        ++loads === 1
          ? new Promise((r) => {
              resolve = r;
            })
          : { body: questions },
      'GET /api/interviews': { body: [] },
    });
    const view = render(page());
    session.user = { id: 'two' };
    view.rerender(page());
    await screen.findByLabelText(/store.*recovery/i);
    await act(async () => {
      resolve({ status: 401 });
      await Promise.resolve();
    });
    expect(session.expire).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
