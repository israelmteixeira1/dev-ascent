import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Link, RouterProvider, useSearchParams } from 'react-router';
import { expect, it } from 'vitest';
import { SessionProvider, useSession } from '../auth/session';
import { callsOf, mockApi, SIGNED_IN } from '../test/api';
import { FocusPanel } from './Focus';

const onFocus = () => {};
it('preserves a confirmed draft when delayed logout fails', async () => {
  let finish!: (reply: { status: number }) => void;
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'POST /api/auth/logout': () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  function Account() {
    const { user, signOut } = useSession();
    return (
      user && (
        <>
          <button onClick={() => void signOut()}>Sign out</button>
          <FocusPanel track="general" onFocus={onFocus} />
        </>
      )
    );
  }
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: '*',
          element: (
            <SessionProvider>
              <Account />
            </SessionProvider>
          ),
        },
      ])}
    />,
  );
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await userEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByRole('combobox', { name: /focus/i })).toBeDisabled();
  act(() => finish({ status: 503 }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: /focus/i })).toBeEnabled());
  expect(screen.getByRole('combobox', { name: /focus/i })).toHaveValue('arena');
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByRole('button', { name: 'Stay signed in' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
});
it('locks focus during delayed logout and restores it after failure', async () => {
  let finish!: (reply: { status: number }) => void;
  const spy = mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'POST /api/auth/logout': () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  function Account() {
    const { user, signOut } = useSession();
    return (
      user && (
        <>
          <button onClick={() => void signOut()}>Sign out</button>
          <FocusPanel track="general" onFocus={onFocus} />
        </>
      )
    );
  }
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: '*',
          element: (
            <SessionProvider>
              <Account />
            </SessionProvider>
          ),
        },
      ])}
    />,
  );
  await screen.findByText(/Current focus: None/);
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await waitFor(() => expect(finish).toBeDefined());
  expect(screen.getByRole('combobox', { name: /focus/i })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save focus' })).toBeDisabled();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(1);
  expect(callsOf(spy).filter((call) => call.method === 'PUT')).toHaveLength(0);
  act(() => finish({ status: 503 }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: /focus/i })).toBeEnabled());
  expect(screen.getByRole('combobox', { name: /focus/i })).toHaveValue('none');
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  expect(screen.getByRole('combobox', { name: /focus/i })).toHaveValue('arena');
});
it('warns before signing out with an unconfirmed focus choice', async () => {
  const spy = mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'POST /api/auth/logout': { status: 204 },
  });
  function Account() {
    const { user, signOut } = useSession();
    return user ? (
      <>
        <button onClick={() => void signOut()}>Sign out</button>
        <FocusPanel track="general" onFocus={onFocus} />
      </>
    ) : (
      <p>Signed out</p>
    );
  }
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <SessionProvider>
          <Account />
        </SessionProvider>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/focus choices have not been confirmed/i);
  expect(screen.getByRole('combobox', { name: /focus/i })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Save focus' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Use current focus' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.queryByText('Signed out')).not.toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
  expect(screen.getByRole('combobox', { name: /focus/i })).toHaveValue('arena');
  expect(screen.getByRole('combobox', { name: /focus/i })).toBeEnabled();
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await userEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
  expect(await screen.findByText('Signed out')).toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(1);
});
it('warns on sign out after an uncertain focus save', async () => {
  const spy = mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'PUT /api/focus': { status: 503 },
    'POST /api/auth/logout': { status: 204 },
  });
  function Account() {
    const { user, signOut } = useSession();
    return user ? (
      <>
        <button onClick={() => void signOut()}>Sign out</button>
        <FocusPanel track="general" onFocus={onFocus} />
      </>
    ) : (
      <p>Signed out</p>
    );
  }
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <SessionProvider>
          <Account />
        </SessionProvider>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  await screen.findByRole('button', { name: 'Retry save' });
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByRole('alert')).toHaveTextContent(/pending save may still take effect/i);
  await userEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
  expect(screen.getByRole('button', { name: 'Retry save' })).toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(0);
});
it('expires immediately on a save 401 and warns that local work may be lost', async () => {
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'PUT /api/focus': { status: 401 },
  });
  function Account() {
    const { user, expired } = useSession();
    return user ? (
      <FocusPanel track="general" onFocus={onFocus} />
    ) : (
      <p>{expired ? 'Session expired; local work may be lost.' : 'Signed out'}</p>
    );
  }
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <SessionProvider>
          <Account />
        </SessionProvider>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  expect(await screen.findByText('Session expired; local work may be lost.')).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: /focus/i })).not.toBeInTheDocument();
});
function Subject() {
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  return (
    user && (
      <>
        <button onClick={() => setParams({ track: 'B' })}>Track B</button>
        <Link to="/elsewhere">Leave</Link>
        <FocusPanel track={params.get('track') ?? 'A'} onFocus={onFocus} />
      </>
    )
  );
}
function setup() {
  const router = createMemoryRouter([
    {
      path: '/',
      element: (
        <SessionProvider>
          <Subject />
        </SessionProvider>
      ),
    },
    { path: '/elsewhere', element: <p>Elsewhere</p> },
  ]);
  render(<RouterProvider router={router} />);
  return router;
}

it('protects drafts across track changes from SPA navigation and beforeunload', async () => {
  mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/focus': { body: { focus: null, version: 0 } } });
  const router = setup();
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  await userEvent.click(screen.getByRole('button', { name: 'Track B' }));
  await screen.findByText(/Current focus: None/);
  await userEvent.click(screen.getByRole('link', { name: 'Leave' }));
  expect(router.state.location.pathname).toBe('/');
  await userEvent.click(screen.getByRole('button', { name: /stay/i }));
  expect(router.state.location.pathname).toBe('/');
  await userEvent.click(screen.getByRole('link', { name: 'Leave' }));
  await userEvent.click(screen.getByRole('button', { name: /leave/i }));
  expect(await screen.findByText('Elsewhere')).toBeInTheDocument();
  act(() => router.dispose());
});

it('keeps keyboard focus on retry through a successful load without stealing it', async () => {
  let gets = 0;
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': () => (++gets === 1 ? { status: 503 } : { body: { focus: null, version: 0 } }),
  });
  setup();
  const retry = await screen.findByRole('button', { name: 'Retry focus' });
  retry.focus();
  await userEvent.keyboard('{Enter}');
  await screen.findByText(/Current focus: None/);
  expect(retry).toHaveFocus();
  await userEvent.tab();
  expect(retry).not.toHaveFocus();
});

it('blocks browser history navigation away while a save is uncertain', async () => {
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'PUT /api/focus': { status: 503 },
  });
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <SessionProvider>
            <Subject />
          </SessionProvider>
        ),
      },
      { path: '/elsewhere', element: <p>Elsewhere</p> },
    ],
    { initialEntries: ['/elsewhere', '/'], initialIndex: 1 },
  );
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  await screen.findByRole('button', { name: 'Retry save' });
  await act(async () => {
    await router.navigate(-1);
  });
  expect(router.state.location.pathname).toBe('/');
  await userEvent.click(screen.getByRole('button', { name: 'Stay' }));
  await act(async () => {
    await router.navigate(-1);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Leave' }));
  expect(await screen.findByText('Elsewhere')).toBeInTheDocument();
});

// A completed in-flight save cancels the pending decision; it must not authorize logout.
it('cancels the sign-out confirmation when an in-flight save succeeds', async () => {
  let finish!: (reply: { body: { focus: string; version: number } }) => void;
  const spy = mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'PUT /api/focus': () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    'POST /api/auth/logout': { status: 204 },
  });
  function Account() {
    const { user, signOut } = useSession();
    return user ? (
      <>
        <button onClick={() => void signOut()}>Sign out</button>
        <FocusPanel track="general" onFocus={onFocus} />
      </>
    ) : (
      <p>Signed out</p>
    );
  }
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: '*',
          element: (
            <SessionProvider>
              <Account />
            </SessionProvider>
          ),
        },
      ])}
    />,
  );
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  await waitFor(() => expect(finish).toBeDefined());
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(screen.getByRole('button', { name: 'Sign out anyway' })).toBeInTheDocument();
  act(() => finish({ body: { focus: 'arena', version: 1 } }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Sign out anyway' })).not.toBeInTheDocument());
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  expect(await screen.findByText('Signed out')).toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(1);
});

// A failed save keeps the guard active, so an explicit decision remains necessary.
it('keeps the confirmation functional when an in-flight save fails', async () => {
  let finish!: (reply: { status: number }) => void;
  const spy = mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'PUT /api/focus': () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    'POST /api/auth/logout': { status: 204 },
  });
  function Account() {
    const { user, signOut } = useSession();
    return user ? (
      <>
        <button onClick={() => void signOut()}>Sign out</button>
        <FocusPanel track="general" onFocus={onFocus} />
      </>
    ) : (
      <p>Signed out</p>
    );
  }
  render(
    <RouterProvider
      router={createMemoryRouter([
        {
          path: '*',
          element: (
            <SessionProvider>
              <Account />
            </SessionProvider>
          ),
        },
      ])}
    />,
  );
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  await waitFor(() => expect(finish).toBeDefined());
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  act(() => finish({ status: 503 }));
  expect(await screen.findByRole('button', { name: 'Retry save' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(0);
  await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  await userEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
  expect(await screen.findByText('Signed out')).toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path === '/api/auth/logout')).toHaveLength(1);
});
