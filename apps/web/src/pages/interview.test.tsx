import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { MemoryRouter } from '../test/interview-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InterviewPage } from './InterviewPage';
import { callsOf, mockApi, SIGNED_IN } from '../test/api';

const session = vi.hoisted(() => ({ user: { id: 'user-1' }, expire: vi.fn() }));
vi.mock('../auth/session', () => ({ useSession: () => session }));

const state = {
  status: 'active',
  rowVersion: 1,
  durationSeconds: null,
  elapsedMs: 0,
  startedAt: '2026-01-01T00:00:00Z',
  activeSince: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  completedAt: null,
  responses: [],
};
const questions = { version: 1, questions: [{ id: 'real-question', prompt: 'Tell me about a challenge' }] };

describe('guided interview', () => {
  beforeEach(() => sessionStorage.clear());
  it('warns before unloading an unsaved answer', async () => {
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': { body: { id: 'one', state } },
    });
    render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Answer'), 'Unsaved');
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
  it('asks before following the home link with an unsaved answer', async () => {
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': { body: { id: 'one', state } },
    });

    render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Answer'), 'Unsaved');
    await userEvent.click(screen.getByRole('link', { name: 'DevAscent' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.getByLabelText('Answer')).toHaveValue('Unsaved');
  });
  it('does not display an old account response after an account switch', async () => {
    let resolveOld!: (value: { body: unknown }) => void;
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    });
    const view = render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    session.user = { id: 'user-2' };
    view.rerender(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await act(async () => {
      resolveOld({ body: { id: 'one', state } });
      await Promise.resolve();
    });
    expect(screen.queryByText('Interview: active')).not.toBeInTheDocument();
    session.user = { id: 'user-1' };
  });
  it('removes a draft from the DOM when the account changes', async () => {
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': { body: { id: 'one', state } },
    });
    let rerenderSession!: () => void;
    function SessionHarness() {
      const [, setVersion] = useState(0);
      rerenderSession = () => setVersion((version) => version + 1);
      return <InterviewPage />;
    }
    const router = createMemoryRouter([{ path: '*', element: <SessionHarness /> }]);
    render(<RouterProvider router={router} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Answer'), 'Private draft');
    session.user = { id: 'user-2' };
    act(() => rerenderSession());
    await screen.findByRole('button', { name: 'Open' });
    expect(screen.queryByDisplayValue('Private draft')).not.toBeInTheDocument();
    session.user = { id: 'user-1' };
  });
  it.each(['account switch', 'unmount'] as const)(
    'does not expire a new session on late 401 after %s',
    async (change) => {
      let resolveOld!: (value: { status: number }) => void;
      mockApi({
        'GET /api/interviews/questions': { body: questions },
        'GET /api/interviews': { body: [{ id: 'one', state }] },
        'GET /api/interviews/one': () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      });
      session.expire.mockClear();
      const view = render(
        <MemoryRouter>
          <InterviewPage />
        </MemoryRouter>,
      );
      await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
      if (change === 'unmount') view.unmount();
      else {
        session.user = { id: 'user-2' };
        view.rerender(
          <MemoryRouter>
            <InterviewPage />
          </MemoryRouter>,
        );
      }
      await act(async () => {
        resolveOld({ status: 401 });
        await Promise.resolve();
      });
      expect(session.expire).not.toHaveBeenCalled();
      expect(screen.queryByText('Could not open this interview. Try again.')).not.toBeInTheDocument();
      session.user = { id: 'user-1' };
    },
  );
  it('prevents deleting an interview while creation remains unresolved', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const spy = mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'POST /api/interviews': {
        status: 500,
        body: { error: { code: 'internal_error', message: 'Unavailable.' } },
      },
      'DELETE /api/interviews/one': { status: 204 },
    });
    render(
      <MemoryRouter initialEntries={['/interviews']}>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByLabelText(/store.*recovery/i));
    await userEvent.click(await screen.findByRole('button', { name: 'Start interview' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('remains unresolved');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(callsOf(spy).filter((call) => call.method === 'DELETE')).toHaveLength(0);
  });
  it('lets the user correct a rejected answer after a definitive 400', async () => {
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': { body: { id: 'one', state } },
      'POST /api/interviews/one/responses': { status: 400 },
    });
    render(
      <MemoryRouter initialEntries={['/interviews']}>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Answer'), 'Keep this text');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByLabelText('Answer')).toHaveValue('Keep this text');
    expect(screen.getByLabelText('Answer')).not.toHaveAttribute('readonly');
  });
  it('loads real questions and creates an untimed session with a unique idempotency key', async () => {
    const spy = mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [] },
      'POST /api/interviews': { body: { id: 'one', state } },
    });
    render(
      <MemoryRouter initialEntries={['/interviews']}>
        <InterviewPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Tell me about a challenge')).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/store.*recovery/i));
    await userEvent.click(screen.getByRole('button', { name: 'Start interview' }));
    expect(await screen.findByLabelText('Answer')).toBeInTheDocument();
    const call = callsOf(spy).find((c) => c.method === 'POST')!;
    expect(call.body).toEqual({ durationSeconds: null });
    expect(call.headers.get('idempotency-key')).toBeTruthy();
    expect(call.headers.get('x-devascent-csrf')).toBe('1');
  });
  it('retains the local answer on conflict and reloads the server version before saving it', async () => {
    let saves = 0;
    const spy = mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': () => ({ body: { id: 'one', state: { ...state, rowVersion: saves ? 2 : 1 } } }),
      'POST /api/interviews/one/responses': () =>
        ++saves === 1
          ? { status: 409, body: { error: { code: 'invalid_request', message: 'Interview version conflict.' } } }
          : { body: { id: 'one', state: { ...state, rowVersion: 3 } } },
    });
    render(
      <MemoryRouter initialEntries={['/interviews']}>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Answer'), 'My local answer');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('version conflict');
    expect(screen.getByLabelText('Answer')).toHaveValue('My local answer');
    await userEvent.click(screen.getByRole('button', { name: 'Reload server version' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    const requests = callsOf(spy).filter((c) => c.path.endsWith('/responses'));
    expect(requests[1]!.body).toMatchObject({ rowVersion: 2, answer: 'My local answer' });
    expect(requests[0]!.headers.get('idempotency-key')).not.toBe(requests[1]!.headers.get('idempotency-key'));
  });
  it('reconciles untouched questions and requires an explicit choice for divergent edits', async () => {
    const evaluation = {
      rubricVersion: 1,
      communication: null,
      problemSolving: null,
      technicalKnowledge: null,
      collaboration: null,
    };
    const response = (questionId: string, answer: string) => ({ questionId, answer, evaluation });
    const original = { ...state, responses: [response('real-question', 'Original'), response('second', 'Old second')] };
    const remote = {
      ...state,
      rowVersion: 2,
      responses: [response('real-question', 'Server edit'), response('second', 'Server second')],
    };
    let loads = 0;
    const spy = mockApi({
      'GET /api/interviews/questions': {
        body: { version: 1, questions: [...questions.questions, { id: 'second', prompt: 'Second question' }] },
      },
      'GET /api/interviews': { body: [{ id: 'one', state: original }] },
      'GET /api/interviews/one': () => ({ body: { id: 'one', state: ++loads === 1 ? original : remote } }),
      'POST /api/interviews/one/responses': { status: 409 },
    });
    render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.clear(await screen.findByLabelText('Answer'));
    await userEvent.type(screen.getByLabelText('Answer'), 'Local edit');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reload server version' }));
    expect(await screen.findByText('Server edit')).toBeInTheDocument();
    expect(screen.getByLabelText('Answer')).toHaveValue('Local edit');
    expect(screen.getByRole('button', { name: 'Save answer' })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'second');
    expect(screen.getByLabelText('Answer')).toHaveValue('Server second');
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'real-question');
    await userEvent.click(screen.getByRole('button', { name: 'Keep local version' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    expect(callsOf(spy).filter((call) => call.path.endsWith('/responses'))[1]!.body).toMatchObject({
      rowVersion: 2,
      answer: 'Local edit',
    });
  });
  it('shows conflicting ratings and applies the server version only on explicit choice', async () => {
    const evaluation = {
      rubricVersion: 1,
      communication: null,
      problemSolving: null,
      technicalKnowledge: null,
      collaboration: null,
    };
    const response = (communication: number) => ({
      questionId: 'real-question',
      answer: 'Same answer',
      evaluation: { ...evaluation, communication },
    });
    const original = { ...state, responses: [response(1)] };
    const remote = { ...state, rowVersion: 2, responses: [response(3)] };
    let loads = 0;
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state: original }] },
      'GET /api/interviews/one': () => ({ body: { id: 'one', state: ++loads === 1 ? original : remote } }),
      'POST /api/interviews/one/responses': { status: 409 },
    });
    render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.selectOptions(await screen.findByLabelText('Communication'), '4');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reload server version' }));
    expect(await screen.findByText('Communication: 3')).toBeInTheDocument();
    expect(screen.getByLabelText('Communication')).toHaveValue('4');
    await userEvent.click(screen.getByRole('button', { name: 'Use server version' }));
    expect(screen.getByLabelText('Communication')).toHaveValue('3');
    expect(screen.getByRole('button', { name: 'Save answer' })).toBeEnabled();
  });
  it('reconciles a replay returning newer server answers without losing local drafts', async () => {
    const evaluation = {
      rubricVersion: 1,
      communication: 1,
      problemSolving: null,
      technicalKnowledge: null,
      collaboration: null,
    };
    const response = (questionId: string, answer: string, communication: number) => ({
      questionId,
      answer,
      evaluation: { ...evaluation, communication },
    });
    const original = {
      ...state,
      responses: [response('real-question', 'Original', 1), response('second', 'Old second', 1)],
    };
    const remote = {
      ...state,
      rowVersion: 3,
      responses: [response('real-question', 'Remote edit', 3), response('second', 'Remote second', 2)],
    };
    let saves = 0;
    const spy = mockApi({
      'GET /api/interviews/questions': {
        body: { version: 1, questions: [...questions.questions, { id: 'second', prompt: 'Second question' }] },
      },
      'GET /api/interviews': { body: [{ id: 'one', state: original }] },
      'GET /api/interviews/one': { body: { id: 'one', state: original } },
      'POST /api/interviews/one/responses': () =>
        ++saves === 1 ? { status: 503 } : { body: { id: 'one', state: remote } },
    });
    render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.clear(await screen.findByLabelText('Answer'));
    await userEvent.type(screen.getByLabelText('Answer'), 'Local edit');
    await userEvent.selectOptions(screen.getByLabelText('Communication'), '4');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Retry request' }));
    expect(await screen.findByText('Remote edit')).toBeInTheDocument();
    expect(screen.getByText('Communication: 3')).toBeInTheDocument();
    expect(screen.getByLabelText('Answer')).toHaveValue('Local edit');
    expect(screen.getByLabelText('Communication')).toHaveValue('4');
    expect(screen.getByRole('button', { name: 'Save answer' })).toBeDisabled();
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'second');
    expect(screen.getByLabelText('Answer')).toHaveValue('Remote second');
    expect(screen.getByLabelText('Communication')).toHaveValue('2');
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'real-question');
    await userEvent.click(screen.getByRole('button', { name: 'Keep local version' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    const requests = callsOf(spy).filter((call) => call.path.endsWith('/responses'));
    expect(requests[0]!.body).toEqual(requests[1]!.body);
    expect(requests[0]!.headers.get('idempotency-key')).toBe(requests[1]!.headers.get('idempotency-key'));
    expect(requests[2]!.body).toMatchObject({ rowVersion: 3, answer: 'Local edit', evaluation: { communication: 4 } });
  });
  it('preserves a divergent unsaved draft when a transition retry returns newer state', async () => {
    const evaluation = {
      rubricVersion: 1,
      communication: 1,
      problemSolving: null,
      technicalKnowledge: null,
      collaboration: null,
    };
    const response = (answer: string, communication: number) => ({
      questionId: 'real-question',
      answer,
      evaluation: { ...evaluation, communication },
    });
    const original = { ...state, responses: [response('Original', 1)] };
    const remote = { ...state, rowVersion: 3, status: 'paused', responses: [response('Remote edit', 3)] };
    let attempts = 0;
    mockApi({
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state: original }] },
      'GET /api/interviews/one': { body: { id: 'one', state: original } },
      'POST /api/interviews/one/transition': () =>
        ++attempts === 1 ? { status: 503 } : { body: { id: 'one', state: remote } },
    });
    render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.clear(await screen.findByLabelText('Answer'));
    await userEvent.type(screen.getByLabelText('Answer'), 'Local draft');
    await userEvent.selectOptions(screen.getByLabelText('Communication'), '4');
    await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Retry request' }));
    expect(await screen.findByText('Remote edit')).toBeInTheDocument();
    expect(screen.getByLabelText('Answer')).toHaveValue('Local draft');
    expect(screen.getByLabelText('Communication')).toHaveValue('4');
    await userEvent.click(screen.getByRole('button', { name: 'Use server version' }));
    expect(screen.getByLabelText('Answer')).toHaveValue('Remote edit');
    expect(screen.getByLabelText('Communication')).toHaveValue('3');
  });
  it('retries an uncertain save with the same payload and idempotency key', async () => {
    let saves = 0;
    const spy = mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': { body: { id: 'one', state } },
      'POST /api/interviews/one/responses': () =>
        ++saves === 1 ? { status: 503 } : { body: { id: 'one', state: { ...state, rowVersion: 2 } } },
    });
    render(
      <MemoryRouter initialEntries={['/interviews']}>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.type(await screen.findByLabelText('Answer'), 'Answer');
    await userEvent.selectOptions(screen.getByLabelText('Communication'), '4');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Retry request' }));
    const requests = callsOf(spy).filter((c) => c.path.endsWith('/responses'));
    expect(requests).toHaveLength(2);
    expect(requests[0]!.body).toEqual(requests[1]!.body);
    expect(requests[0]!.body).toMatchObject({ evaluation: { communication: 4, collaboration: null } });
    expect(requests[0]!.headers.get('idempotency-key')).toBe(requests[1]!.headers.get('idempotency-key'));
  });
  it('pauses, continues and completes using successive versions', async () => {
    let version = 1;
    const spy = mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/interviews/questions': { body: questions },
      'GET /api/interviews': { body: [{ id: 'one', state }] },
      'GET /api/interviews/one': { body: { id: 'one', state } },
      'POST /api/interviews/one/transition': (call) => {
        const { action } = call.body as { action: string };
        return {
          body: {
            id: 'one',
            state: {
              ...state,
              rowVersion: ++version,
              status: action === 'pause' ? 'paused' : action === 'resume' ? 'active' : 'completed',
            },
          },
        };
      },
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(
      <MemoryRouter initialEntries={['/interviews']}>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    expect(await screen.findByText('Interview: completed')).toBeInTheDocument();
    const requests = callsOf(spy).filter((c) => c.path.endsWith('/transition'));
    expect(requests.map((c) => c.body)).toEqual([
      { action: 'pause', rowVersion: 1 },
      { action: 'resume', rowVersion: 2 },
      { action: 'complete', rowVersion: 3 },
    ]);
    expect(new Set(requests.map((c) => c.headers.get('idempotency-key'))).size).toBe(3);
  });
});
