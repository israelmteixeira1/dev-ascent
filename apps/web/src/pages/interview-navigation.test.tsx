import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it, vi } from 'vitest';
import { InterviewPage } from './InterviewPage';
import { mockApi } from '../test/api';

vi.mock('../auth/session', () => ({ useSession: () => ({ user: { id: 'user-1' } }) }));

it('blocks browser back with a draft and retains it when staying', async () => {
  const state = {
    status: 'active',
    rowVersion: 1,
    durationSeconds: null,
    elapsedMs: 0,
    startedAt: '2026-01-01',
    activeSince: null,
    responses: [],
  };
  mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state }] },
    'GET /api/interviews/one': { body: { id: 'one', state } },
  });
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>Home</p> },
      { path: '/interviews', element: <InterviewPage /> },
    ],
    { initialEntries: ['/', '/interviews'], initialIndex: 1 },
  );
  render(<RouterProvider router={router} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await userEvent.type(await screen.findByLabelText('Answer'), 'Draft');
  await act(async () => {
    await router.navigate(-1);
  });
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toHaveTextContent(/unsaved/i);
  await userEvent.click(screen.getByRole('button', { name: /stay/i }));
  expect(screen.getByLabelText('Answer')).toHaveValue('Draft');
  expect(router.state.location.pathname).toBe('/interviews');
  await act(async () => {
    await router.navigate(-1);
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Leave' }));
  expect(await screen.findByText('Home')).toBeInTheDocument();
});

it('allows navigation after saving the draft', async () => {
  const state = {
    status: 'active',
    rowVersion: 1,
    durationSeconds: null,
    elapsedMs: 0,
    startedAt: '2026-01-01',
    activeSince: null,
    responses: [],
  };
  const evaluation = {
    rubricVersion: 1,
    communication: null,
    problemSolving: null,
    technicalKnowledge: null,
    collaboration: null,
  };
  mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state }] },
    'GET /api/interviews/one': { body: { id: 'one', state } },
    'POST /api/interviews/one/responses': {
      body: {
        id: 'one',
        state: { ...state, rowVersion: 2, responses: [{ questionId: 'q', answer: 'Draft', evaluation }] },
      },
    },
  });
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>Home</p> },
      { path: '/interviews', element: <InterviewPage /> },
    ],
    { initialEntries: ['/', '/interviews'], initialIndex: 1 },
  );
  render(<RouterProvider router={router} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await userEvent.type(await screen.findByLabelText('Answer'), 'Draft');
  await userEvent.click(screen.getByRole('button', { name: 'Save answer' }));
  await screen.findByRole('button', { name: 'Save answer', busy: false });
  await act(async () => {
    await router.navigate(-1);
  });
  expect(await screen.findByText('Home')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('blocks forward navigation and preserves the answer when cancelled', async () => {
  const state = {
    status: 'active',
    rowVersion: 1,
    durationSeconds: null,
    elapsedMs: 0,
    startedAt: '2026-01-01',
    activeSince: null,
    responses: [],
  };
  mockApi({
    'GET /api/interviews/questions': { body: { version: 1, questions: [{ id: 'q', prompt: 'Question' }] } },
    'GET /api/interviews': { body: [{ id: 'one', state }] },
    'GET /api/interviews/one': { body: { id: 'one', state } },
  });
  const router = createMemoryRouter(
    [
      { path: '/', element: <p>Home</p> },
      { path: '/interviews', element: <InterviewPage /> },
    ],
    { initialEntries: ['/interviews', '/'], initialIndex: 0 },
  );
  render(<RouterProvider router={router} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
  await userEvent.type(await screen.findByLabelText('Answer'), 'Draft');
  await act(async () => {
    await router.navigate(1);
  });
  await userEvent.click(await screen.findByRole('button', { name: 'Stay' }));
  expect(screen.getByLabelText('Answer')).toHaveValue('Draft');
  expect(router.state.location.pathname).toBe('/interviews');
});
