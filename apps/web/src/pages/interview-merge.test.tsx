import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { MemoryRouter } from '../test/interview-router';
import { InterviewPage } from './InterviewPage';
import { callsOf, mockApi } from '../test/api';
vi.mock('../auth/session', () => ({ useSession: () => ({ user: { id: 'u' } }) }));
const evaluation = {
  rubricVersion: 1,
  communication: null,
  problemSolving: null,
  technicalKnowledge: null,
  collaboration: null,
};
const state = {
  status: 'active',
  rowVersion: 1,
  durationSeconds: null,
  elapsedMs: 0,
  startedAt: '2026-01-01',
  activeSince: null,
  responses: [{ questionId: 'q', answer: 'Original', evaluation }],
};
it('reproduces unsavable local answer after another tab completes', async () => {
  let loads = 0;
  mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state }] },
    'GET /api/interviews/one': () => ({
      body: { id: 'one', state: ++loads === 1 ? state : { ...state, status: 'completed', rowVersion: 2 } },
    }),
    'POST /api/interviews/one/responses': { status: 409 },
  });
  render(
    <MemoryRouter>
      <InterviewPage />
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await userEvent.clear(await screen.findByLabelText('Answer'));
  await userEvent.type(screen.getByLabelText('Answer'), 'Local unsaved');
  await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Reload server version' }));
  expect(await screen.findByText('Interview: completed')).toBeInTheDocument();
  expect(screen.getByLabelText('Answer')).toHaveValue('Local unsaved');
  expect(screen.getByLabelText('Answer')).toHaveAttribute('readonly');
  expect(screen.getByRole('button', { name: 'Save answer' })).toBeDisabled();
  expect(screen.getByText(/copy.*cannot be saved/i)).toBeInTheDocument();
});
it('reproduces unnecessary whole-answer conflict for independent edits', async () => {
  let loads = 0;
  mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state }] },
    'GET /api/interviews/one': () => ({
      body: {
        id: 'one',
        state:
          ++loads === 1
            ? state
            : {
                ...state,
                rowVersion: 2,
                responses: [{ questionId: 'q', answer: 'Original', evaluation: { ...evaluation, communication: 3 } }],
              },
      },
    }),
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
  expect(screen.queryByRole('region', { name: 'Conflicting versions' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Communication')).toHaveValue('3');
  expect(screen.getByLabelText('Answer')).toHaveValue('Local edit');
  expect(screen.getByLabelText('Communication')).toHaveValue('3');
});

it('resolves conflicting fields separately without overwriting independent changes', async () => {
  let loads = 0;
  let saves = 0;
  const original = {
    ...state,
    responses: [{ questionId: 'q', answer: 'Original', evaluation: { ...evaluation, communication: 1 } }],
  };
  const remote = {
    ...state,
    rowVersion: 2,
    responses: [
      { questionId: 'q', answer: 'Remote', evaluation: { ...evaluation, communication: 3, collaboration: 5 } },
    ],
  };
  const spy = mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state: original }] },
    'GET /api/interviews/one': () => ({ body: { id: 'one', state: ++loads === 1 ? original : remote } }),
    'POST /api/interviews/one/responses': () =>
      ++saves === 1 ? { status: 409 } : { body: { id: 'one', state: remote } },
  });
  render(
    <MemoryRouter>
      <InterviewPage />
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await userEvent.clear(await screen.findByLabelText('Answer'));
  await userEvent.type(screen.getByLabelText('Answer'), 'Local');
  await userEvent.selectOptions(screen.getByLabelText('Communication'), '4');
  await userEvent.selectOptions(screen.getByLabelText('Problem solving'), '2');
  await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Reload server version' }));
  expect(screen.getByLabelText('Collaboration')).toHaveValue('5');
  expect(screen.getByLabelText('Problem solving')).toHaveValue('2');
  await userEvent.click(screen.getByRole('button', { name: 'Keep local Answer' }));
  expect(screen.getByRole('button', { name: 'Save answer' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Use server Communication' }));
  expect(screen.getByLabelText('Answer')).toHaveValue('Local');
  expect(screen.getByLabelText('Communication')).toHaveValue('3');
  expect(screen.getByLabelText('Problem solving')).toHaveValue('2');
  expect(screen.getByLabelText('Collaboration')).toHaveValue('5');
  expect(screen.getByRole('button', { name: 'Save answer' })).toBeEnabled();
  await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
  expect(callsOf(spy).filter((call) => call.path.endsWith('/responses'))[1]!.body).toMatchObject({
    rowVersion: 2,
    answer: 'Local',
    evaluation: { communication: 3, problemSolving: 2, collaboration: 5 },
  });
});

it('merges replayed save with a later independent remote rating', async () => {
  let attempts = 0;
  const remote = {
    ...state,
    rowVersion: 3,
    responses: [{ questionId: 'q', answer: 'Local', evaluation: { ...evaluation, communication: 3 } }],
  };
  mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state }] },
    'GET /api/interviews/one': { body: { id: 'one', state } },
    'POST /api/interviews/one/responses': () =>
      ++attempts === 1 ? { status: 503 } : { body: { id: 'one', state: remote } },
  });
  render(
    <MemoryRouter>
      <InterviewPage />
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await userEvent.clear(await screen.findByLabelText('Answer'));
  await userEvent.type(screen.getByLabelText('Answer'), 'Local');
  await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Retry request' }));
  expect(screen.getByLabelText('Answer')).toHaveValue('Local');
  expect(screen.getByLabelText('Communication')).toHaveValue('3');
  expect(screen.queryByRole('region', { name: 'Conflicting versions' })).not.toBeInTheDocument();
});

it.each(['local', 'server'] as const)(
  'requires a choice after an uncertain save receipt expires: %s',
  async (choice) => {
    let loads = 0;
    let attempts = 0;
    const original = { ...state, responses: [...state.responses, { questionId: 'q2', answer: 'Other', evaluation }] };
    const remote = {
      ...original,
      rowVersion: 103,
      responses: [
        { questionId: 'q', answer: 'Original', evaluation: { ...evaluation, collaboration: 5 } },
        { questionId: 'q2', answer: 'Other', evaluation },
      ],
    };
    const spy = mockApi({
      'GET /api/interviews/questions': {
        body: {
          version: 1,
          questions: [
            { id: 'q', prompt: 'Question' },
            { id: 'q2', prompt: 'Other question' },
          ],
        },
      },
      'GET /api/interviews': { body: [{ id: 'one', state: original }] },
      'GET /api/interviews/one': () => ({ body: { id: 'one', state: ++loads === 1 ? original : remote } }),
      'POST /api/interviews/one/responses': () =>
        ++attempts === 1 ? { status: 503 } : attempts === 2 ? { status: 409 } : { body: { id: 'one', state: remote } },
    });
    render(
      <MemoryRouter>
        <InterviewPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'q2');
    await userEvent.clear(screen.getByLabelText('Answer'));
    await userEvent.type(screen.getByLabelText('Answer'), 'Other draft');
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'q');
    await userEvent.clear(screen.getByLabelText('Answer'));
    await userEvent.type(screen.getByLabelText('Answer'), 'Local');
    await userEvent.selectOptions(screen.getByLabelText('Problem solving'), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Retry request' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Reload server version' }));
    expect(await screen.findByText('Conflict: Answer')).toBeInTheDocument();
    expect(screen.getByText('Conflict: Problem solving')).toBeInTheDocument();
    expect(screen.getByLabelText('Collaboration')).toHaveValue('5');
    expect(screen.getByRole('button', { name: 'Save answer' })).toBeDisabled();
    await userEvent.click(
      screen.getByRole('button', { name: choice === 'local' ? 'Keep local Answer' : 'Use server Answer' }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep local Problem solving' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
    expect(callsOf(spy).filter((call) => call.path.endsWith('/responses'))[2]!.body).toMatchObject({
      rowVersion: 103,
      questionId: 'q',
      answer: choice === 'local' ? 'Local' : 'Original',
      evaluation: { problemSolving: 2, collaboration: 5 },
    });
    await userEvent.selectOptions(screen.getByLabelText('Question'), 'q2');
    expect(screen.getByLabelText('Answer')).toHaveValue('Other draft');
  },
);

it('preserves unsaved draft and explains completed status on transition replay', async () => {
  let attempts = 0;
  mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state }] },
    'GET /api/interviews/one': { body: { id: 'one', state } },
    'POST /api/interviews/one/transition': () =>
      ++attempts === 1
        ? { status: 503 }
        : { body: { id: 'one', state: { ...state, rowVersion: 3, status: 'completed' } } },
  });
  render(
    <MemoryRouter>
      <InterviewPage />
    </MemoryRouter>,
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await userEvent.clear(await screen.findByLabelText('Answer'));
  await userEvent.type(screen.getByLabelText('Answer'), 'Local draft');
  await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Retry request' }));
  expect(screen.getByLabelText('Answer')).toHaveValue('Local draft');
  expect(screen.getByText(/copy.*cannot be saved/i)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save answer' })).toBeDisabled();
});
