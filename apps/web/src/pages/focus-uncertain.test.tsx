import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it } from 'vitest';
import { SessionProvider, useSession } from '../auth/session';
import { mockApi, SIGNED_IN } from '../test/api';
import { FocusPanel } from './Focus';

const onFocus = () => {};
function Subject() {
  const { user } = useSession();
  return user ? <FocusPanel track="general" onFocus={onFocus} /> : null;
}

it('keeps an uncertain save locked until explicitly retrying the same CAS tuple', async () => {
  let gets = 0;
  const puts: unknown[] = [];
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': () => {
      gets++;
      return { body: { focus: null, version: 0 } };
    },
    'PUT /api/focus': (call) => {
      puts.push(call.body);
      return { status: 503 };
    },
  });
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <SessionProvider>
          <Subject />
        </SessionProvider>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: /save focus/i }));
  const retry = await screen.findByRole('button', { name: /retry.*save/i });
  expect(gets).toBe(1);
  expect(screen.getByRole('combobox', { name: /focus/i })).toBeDisabled();
  expect(screen.getByRole('button', { name: /save focus/i })).toBeDisabled();
  await userEvent.click(retry);
  expect(puts).toEqual([
    { focus: 'arena', expectedVersion: 0 },
    { focus: 'arena', expectedVersion: 0 },
  ]);
});

it('retains the original tuple across A to B to A while the PUT is delayed', async () => {
  let finishPut!: (reply: { body: unknown }) => void;
  const puts: unknown[] = [];
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'PUT /api/focus': (call) => {
      puts.push(call.body);
      if (puts.length === 1)
        return new Promise((resolve) => {
          finishPut = resolve;
        });
      return { status: 409 };
    },
  });
  function Switcher() {
    const { user } = useSession();
    const [track, setTrack] = useState('A');
    return (
      user && (
        <>
          <button onClick={() => setTrack(track === 'A' ? 'B' : 'A')}>Switch</button>
          <FocusPanel track={track} onFocus={onFocus} />
        </>
      )
    );
  }
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <SessionProvider>
          <Switcher />
        </SessionProvider>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: /save focus/i }));
  await userEvent.click(screen.getByRole('button', { name: 'Switch' }));
  await screen.findByText(/Current focus: None/);
  await userEvent.click(screen.getByRole('button', { name: 'Switch' }));
  const retry = await screen.findByRole('button', { name: /retry.*save/i });
  await act(async () => {
    await Promise.resolve();
    finishPut({ body: { focus: 'arena', version: 1 } });
  });
  expect(screen.getByRole('combobox', { name: /focus/i })).toBeDisabled();
  await userEvent.click(retry);
  await waitFor(() => expect(puts).toHaveLength(2));
  expect(puts).toEqual([
    { focus: 'arena', expectedVersion: 0 },
    { focus: 'arena', expectedVersion: 0 },
  ]);
  await screen.findByText(/Focus changed elsewhere/);
});

it('keeps the choice locked until the delayed reconciliation GET completes', async () => {
  let finishGet!: (reply: { body: unknown }) => void;
  let gets = 0;
  let puts = 0;
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': () =>
      ++gets === 1
        ? { body: { focus: null, version: 0 } }
        : new Promise((resolve) => {
            finishGet = resolve;
          }),
    'PUT /api/focus': () => (++puts === 1 ? { status: 503 } : { body: { focus: 'arena', version: 1 } }),
  });
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <SessionProvider>
          <Subject />
        </SessionProvider>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: /save focus/i }));
  await userEvent.click(await screen.findByRole('button', { name: /retry.*save/i }));
  await waitFor(() => expect(gets).toBe(2));
  expect(screen.getByRole('combobox', { name: /focus/i })).toBeDisabled();
  expect(screen.getByRole('button', { name: /save focus/i })).toBeDisabled();
  await act(async () => {
    await Promise.resolve();
    finishGet({ body: { focus: 'arena', version: 1 } });
  });
  await waitFor(() => expect(screen.getByRole('combobox', { name: /focus/i })).toBeEnabled());
});

it('reconciles a timed-out committed save through the original CAS tuple', async () => {
  let server = { focus: null as 'arena' | null, version: 0 };
  const puts: unknown[] = [];
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': () => ({ body: { ...server } }),
    'PUT /api/focus': (call) => {
      puts.push(call.body);
      if (puts.length === 1) {
        server = { focus: 'arena', version: 1 };
        return Promise.reject(new TypeError('network timeout'));
      }
      return { status: 409 };
    },
  });
  const router = createMemoryRouter([
    {
      path: '*',
      element: (
        <SessionProvider>
          <Subject />
        </SessionProvider>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await screen.findByText(/Current focus: None/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
  await userEvent.click(screen.getByRole('button', { name: 'Save focus' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Retry save' }));
  await screen.findByText(/Focus changed elsewhere/);
  expect(screen.getByText(/Current focus: Arena \(version 1\)/)).toBeInTheDocument();
  expect(puts).toEqual([
    { focus: 'arena', expectedVersion: 0 },
    { focus: 'arena', expectedVersion: 0 },
  ]);
});
