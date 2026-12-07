import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it } from 'vitest';
import { App } from '../App';
import { callsOf, mockApi, SIGNED_IN, SIGNED_OUT } from '../test/api';

const renderAt = (path: string) =>
  render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: [path] })} />);

it('shows unavailable without calling interview endpoints when disabled', async () => {
  const spy = mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/capabilities': { body: { interviews: false } } });
  renderAt('/interviews?track=backend');
  expect(await screen.findByText(/interviews are unavailable/i)).toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path.startsWith('/api/interviews'))).toHaveLength(0);
});

it('retries capability errors without enabling the feature', async () => {
  let count = 0;
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/capabilities': () => (++count === 1 ? { status: 503 } : { body: { interviews: false } }),
  });
  renderAt('/interviews');
  expect(await screen.findByRole('alert')).toHaveTextContent(/could not check/i);
  await userEvent.click(screen.getByRole('button', { name: /try again/i }));
  expect(await screen.findByText(/interviews are unavailable/i)).toBeInTheDocument();
});

it('mounts the interview page only after explicit true', async () => {
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/capabilities': { body: { interviews: true } },
    'GET /api/interviews/questions': { body: { version: 1, questions: [] } },
    'GET /api/interviews': { body: [] },
  });
  renderAt('/interviews');
  expect(await screen.findByRole('heading', { name: /interview/i })).toBeInTheDocument();
});

it('expires the session on capability 401', async () => {
  mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/capabilities': SIGNED_OUT });
  renderAt('/interviews?track=backend');
  expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute(
    'href',
    '/api/auth/github?next=%2Finterviews%3Ftrack%3Dbackend',
  );
});

it('shows the track-preserving home link only after capability resolves true', async () => {
  let resolve!: (value: { body: { interviews: boolean } }) => void;
  const pending = new Promise<{ body: { interviews: boolean } }>((done) => {
    resolve = done;
  });
  mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/capabilities': () => pending });
  renderAt('/?track=telnyx-ai-fde');
  await screen.findByText(/signed in as/i);
  expect(screen.queryByRole('link', { name: /guided interviews/i })).not.toBeInTheDocument();
  resolve({ body: { interviews: true } });
  expect(await screen.findByRole('link', { name: /guided interviews/i })).toHaveAttribute(
    'href',
    '/interviews?track=telnyx-ai-fde',
  );
});
