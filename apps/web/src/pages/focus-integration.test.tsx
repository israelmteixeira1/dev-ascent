import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { App } from '../App';
import { callsOf, mockApi, SIGNED_IN } from '../test/api';
import { MemoryRouter } from '../test/interview-router';

it('uses saved focus for equal priority recommendations and after an explicit save', async () => {
  let focus: 'arena' | 'flashcards' = 'arena';
  let version = 1;
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': () => ({ body: { focus, version } }),
    'PUT /api/focus': (call) => {
      expect(call.body).toEqual({ focus: 'flashcards', expectedVersion: 1 });
      focus = 'flashcards';
      return { body: { focus, version: ++version } };
    },
    'GET /api/due': {
      body: { track: 'general', flashcards: { due: 1, new: 1 }, arena: { reviews: [], unattempted: 1 } },
    },
  });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: 'Explore Arena problems' })).toBeInTheDocument();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Focus' }), 'flashcards');
  expect(screen.getByRole('link', { name: 'Explore Arena problems' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  expect(await screen.findByRole('link', { name: 'Study flashcards' })).toBeInTheDocument();
});

it('cancels and confirms sign out from Journey without losing a choice on cancel', async () => {
  const spy = mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'POST /api/auth/logout': { status: 204 },
  });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Focus' }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await userEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
  expect(screen.getByRole('combobox', { name: 'Focus' })).toHaveValue('arena');
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await userEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
  expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(1);
});

it('ignores a previous account focus 401 after another account starts', async () => {
  let account = 0;
  let calls = 0;
  let resolve!: (reply: { status: number }) => void;
  mockApi({
    'GET /api/me': () => (account++ === 0 ? SIGNED_IN : { body: { user: { id: 'user-2', name: 'Bob' } } }),
    'GET /api/focus': () =>
      ++calls === 1
        ? new Promise((r) => {
            resolve = r;
          })
        : { body: { focus: 'arena', version: 2 } },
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
  await screen.findByText(/Current focus: Arena/);
  await act(async () => {
    resolve({ status: 401 });
    await Promise.resolve();
  });
  expect(screen.getByText('Signed in as Bob')).toBeInTheDocument();
  expect(screen.getByText(/Current focus: Arena/)).toBeInTheDocument();
});

it.each(['200', '401'] as const)(
  'preserves a newer draft after same-track navigation, CAS reconciliation and a late %s',
  async (lateStatus) => {
    let server = { focus: null as 'arena' | 'flashcards' | null, version: 0 };
    let finishOriginal!: (reply: { body?: unknown; status?: number }) => void;
    const puts: unknown[] = [];
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/focus': () => ({ body: { ...server } }),
      'PUT /api/focus': (call) => {
        puts.push(call.body);
        const tuple = call.body as { focus: 'arena' | 'flashcards'; expectedVersion: number };
        if (tuple.expectedVersion !== server.version) return { status: 409 };
        server = { focus: tuple.focus, version: server.version + 1 };
        const committed = { ...server };
        if (puts.length === 1)
          return new Promise((resolve) => {
            finishOriginal = resolve;
          });
        return { body: committed };
      },
    });
    const router = createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: ['/'] });
    render(<RouterProvider router={router} />);
    await screen.findByText(/Current focus: None/);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Focus' }), 'arena');
    await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
    await waitFor(() => expect(finishOriginal).toBeTypeOf('function'));
    await act(async () => {
      await router.navigate('/?track=general');
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
    await screen.findByText(/Focus changed elsewhere/);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Focus' }), 'flashcards');
    await act(async () => {
      finishOriginal(lateStatus === '401' ? { status: 401 } : { body: { focus: 'arena', version: 1 } });
      await Promise.resolve();
    });
    expect(screen.getByRole('combobox', { name: 'Focus' })).toHaveValue('flashcards');
    await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
    await screen.findByText(/Current focus: Flashcards \(version 2\)/);
    expect(puts).toEqual([
      { focus: 'arena', expectedVersion: 0 },
      { focus: 'arena', expectedVersion: 0 },
      { focus: 'flashcards', expectedVersion: 1 },
    ]);
  },
);

it.each(['200', '401'] as const)(
  'ignores a previous account save returning %s after another account starts',
  async (lateStatus) => {
    let account = 0;
    let resolve!: (reply: { status?: number; body?: unknown }) => void;
    mockApi({
      'GET /api/me': () => (account++ === 0 ? SIGNED_IN : { body: { user: { id: 'user-2', name: 'Bob' } } }),
      'GET /api/focus': () => ({ body: account === 1 ? { focus: null, version: 0 } : { focus: 'arena', version: 2 } }),
      'PUT /api/focus': () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    const first = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText(/Current focus: None/);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Focus' }), 'flashcards');
    await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
    await waitFor(() => expect(resolve).toBeTypeOf('function'));
    first.unmount();
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText(/Current focus: Arena/);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Focus' }), 'flashcards');
    await act(async () => {
      resolve(lateStatus === '401' ? { status: 401 } : { body: { focus: 'flashcards', version: 1 } });
      await Promise.resolve();
    });
    expect(screen.getByText('Signed in as Bob')).toBeInTheDocument();
    expect(screen.getByText(/Current focus: Arena \(version 2\)/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Focus' })).toHaveValue('flashcards');
  },
);
