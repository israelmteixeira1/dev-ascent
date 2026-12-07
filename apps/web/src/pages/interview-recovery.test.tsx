import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from '../test/interview-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InterviewPage } from './InterviewPage';
import { callsOf, mockApi } from '../test/api';

const session = vi.hoisted(() => ({ user: { id: 'recovery-user' } }));
vi.mock('../auth/session', () => ({ useSession: () => session }));
const questions = { version: 1, questions: [{ id: 'q', prompt: 'Question' }] };
const item = {
  id: 'one',
  state: {
    status: 'active',
    rowVersion: 1,
    durationSeconds: 30,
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
  session.user = { id: 'recovery-user' };
});

describe('creation recovery', () => {
  it('requires consent and does not send when storage writes fail', async () => {
    const spy = mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': { body: item },
    });
    render(page());
    const consent = await screen.findByLabelText(/store.*recovery/i);
    expect(screen.getByRole('button', { name: 'Start interview' })).toBeDisabled();
    expect(sessionStorage.length).toBe(0);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await userEvent.click(consent);
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/storage.*unavailable/i);
    expect(callsOf(spy).filter((c) => c.method === 'POST')).toHaveLength(0);
    set.mockRestore();
  });
  it('refuses to create when storage cannot be read', async () => {
    const spy = mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': { body: item },
    });
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(page());
    await userEvent.click(await screen.findByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/storage.*unavailable/i);
    expect(callsOf(spy).filter((c) => c.method === 'POST')).toHaveLength(0);
    get.mockRestore();
  });
  it('warns and blocks navigation when recovery storage cannot be read on mount', async () => {
    mockApi({ 'GET /api/interviews/questions': { body: questions }, 'GET /api/interviews': { body: [] } });
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(page());
    expect(await screen.findByRole('alert')).toHaveTextContent(/storage.*unavailable/i);
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    get.mockRestore();
  });
  it('isolates pending creation across accounts and restores it on return', async () => {
    sessionStorage.setItem(
      'devascent:pending-interview-creation:v1:recovery-user',
      JSON.stringify({ idempotencyKey: '123e4567-e89b-42d3-a456-426614174000', durationSeconds: 30 }),
    );
    mockApi({ 'GET /api/interviews/questions': { body: questions }, 'GET /api/interviews': { body: [] } });
    const view = render(page());
    expect(await screen.findByRole('button', { name: /retry request/i })).toBeInTheDocument();
    session.user = { id: 'other' };
    view.rerender(page());
    await screen.findByLabelText(/store.*recovery/i);
    expect(screen.queryByRole('button', { name: /retry request/i })).not.toBeInTheDocument();
    session.user = { id: 'recovery-user' };
    view.rerender(page());
    expect(await screen.findByRole('button', { name: /retry request/i })).toBeInTheDocument();
  });
  it.each([400])('retains the request after an ambiguous %s rejection', async (status) => {
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': { status },
    });
    render(page());
    await userEvent.click(await screen.findByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(sessionStorage.length).toBe(1);
    expect(screen.getByRole('button', { name: 'Start interview' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /retry request/i })).toBeInTheDocument();
  });
  it.each([409, 410])('releases a definitively rejected creation on %s', async (status) => {
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': { status },
    });
    render(page());
    await userEvent.click(await screen.findByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/rejected/i);
    expect(screen.queryByRole('button', { name: /retry request/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start interview' })).toBeEnabled();
    expect(sessionStorage.length).toBe(0);
  });
  it('prevents completion while any answer or rubric is unsaved', async () => {
    const spy = mockApi({
      'GET /api/interviews/questions': {
        body: {
          version: 1,
          questions: [
            { id: 'q', prompt: 'Question' },
            { id: 'q2', prompt: 'Other' },
          ],
        },
      },
      'GET /api/interviews': { body: [item] },
      'GET /api/interviews/one': { body: item },
      'POST /api/interviews/one/transition': { body: item },
    });
    render(page());
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Answer'), 'unsaved text');
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'q2');
    await userEvent.selectOptions(screen.getByLabelText('Communication'), '3');
    expect(screen.getByRole('button', { name: 'Complete' })).toBeDisabled();
    expect(screen.getByText(/save.*before completing/i)).toBeInTheDocument();
    expect(callsOf(spy).filter((c) => c.method === 'POST')).toHaveLength(0);
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'q');
    expect(screen.getByLabelText('Answer')).toHaveValue('unsaved text');
  });
  it('keeps recovery pending if storage cannot be read after a successful creation', async () => {
    let resolve!: (value: { body: typeof item }) => void;
    const spy = mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    render(page());
    await userEvent.click(await screen.findByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await act(async () => {
      resolve({ body: item });
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: 'Start interview' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/storage/i);
    expect(callsOf(spy).filter((c) => c.method === 'POST')).toHaveLength(1);
    get.mockRestore();
  });
  it.each([200, 409, 410])('retries only storage cleanup after a resolved %s creation', async (status) => {
    let resolve!: (value: { status?: number; body?: typeof item }) => void;
    const spy = mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    render(page());
    await userEvent.click(await screen.findByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    await act(async () => {
      resolve(status === 200 ? { body: item } : { status });
      await Promise.resolve();
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/storage/i);
    expect(screen.getByRole('button', { name: 'Start interview' })).toBeDisabled();
    remove.mockRestore();
    await userEvent.click(screen.getByRole('button', { name: 'Retry storage cleanup' }));
    expect(callsOf(spy).filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(sessionStorage.length).toBe(0);
    if (status === 200) expect(screen.getByLabelText('Answer')).toBeInTheDocument();
    else expect(screen.getByRole('button', { name: 'Start interview' })).toBeEnabled();
  });
  it('persists before the deferred POST and replays exactly after a lost response and reload', async () => {
    let reject!: (e: Error) => void;
    let count = 0;
    const spy = mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': () =>
        ++count === 1
          ? new Promise((_, r) => {
              reject = r;
            })
          : { body: item },
    });
    const view = render(page());
    await userEvent.type(await screen.findByLabelText(/Timer in seconds/), '30');
    expect(sessionStorage.length).toBe(0);
    await userEvent.click(screen.getByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    const stored: unknown = JSON.parse(
      sessionStorage.getItem('devascent:pending-interview-creation:v1:recovery-user')!,
    );
    expect(stored).toMatchObject({ durationSeconds: 30 });
    expect(typeof (stored as { idempotencyKey: unknown }).idempotencyKey).toBe('string');
    expect(screen.getByRole('button', { name: 'Start interview' })).toBeDisabled();
    await act(async () => {
      reject(new Error('lost'));
      await Promise.resolve();
    });
    view.unmount();
    render(page());
    await userEvent.click(await screen.findByRole('button', { name: /retry request/i }));
    expect(await screen.findByLabelText('Answer')).toBeInTheDocument();
    const posts = callsOf(spy).filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[1]!.body).toEqual(posts[0]!.body);
    expect(posts[1]!.headers.get('idempotency-key')).toBe(posts[0]!.headers.get('idempotency-key'));
    expect(sessionStorage.length).toBe(0);
  });
});
