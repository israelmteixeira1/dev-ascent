import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from '../test/interview-router';
import { expect, it } from 'vitest';
import { App } from '../App';
import { mockApi, SIGNED_IN } from '../test/api';

it('loads and saves a structured focus with its server version', async () => {
  let body: unknown;
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': { body: { focus: null, version: 0 } },
    'PUT /api/focus': (call) => {
      body = call.body;
      return { body: { focus: 'arena', version: 1 } };
    },
  });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  await screen.findByText(/Current focus: None/);
  const select = screen.getByRole('combobox', { name: /focus/i });
  await userEvent.selectOptions(select, 'arena');
  await userEvent.click(screen.getByRole('button', { name: /save focus/i }));
  expect(await screen.findByText(/focus saved/i)).toBeInTheDocument();
  expect(body).toEqual({ focus: 'arena', expectedVersion: 0 });
});

it.each([409, 503])(
  'reconciles an unconfirmed save (%s) without silently resending or losing the choice',
  async (status) => {
    let gets = 0;
    let puts = 0;
    mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/focus': () => ({
        body: ++gets === 1 ? { focus: null, version: 0 } : { focus: 'flashcards', version: 2 },
      }),
      'PUT /api/focus': () => {
        puts++;
        return { status };
      },
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText(/Current focus: None/);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /focus/i }), 'arena');
    await userEvent.click(screen.getByRole('button', { name: /save focus/i }));
    if (status === 503) {
      expect(await screen.findByRole('button', { name: /retry save/i })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: /focus/i })).toHaveValue('arena');
      expect(screen.getByRole('combobox', { name: /focus/i })).toBeDisabled();
      expect(gets).toBe(1);
      expect(puts).toBe(1);
      await userEvent.click(screen.getByRole('button', { name: /retry save/i }));
      expect(puts).toBe(2);
      expect(gets).toBe(1);
    } else {
      expect(await screen.findByText(/Current focus: Flashcards/)).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: /focus/i })).toHaveValue('arena');
      expect(screen.getByText(/explicitly save your choice/i)).toBeInTheDocument();
      expect(puts).toBe(1);
    }
  },
);

it('expires the current session on a focus 401', async () => {
  mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/focus': { status: 401 } });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toBeInTheDocument();
});

it.each([200, 401])('ignores a stale focus %s after A to B to A', async (status) => {
  const pending: Array<(value: { status?: number; body?: unknown }) => void> = [];
  mockApi({
    'GET /api/me': SIGNED_IN,
    'GET /api/focus': () => new Promise((resolve) => pending.push(resolve)),
  });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  await waitFor(() => expect(pending).toHaveLength(1));
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Track' }), 'telnyx-ai-fde');
  await waitFor(() => expect(pending).toHaveLength(2));
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Track' }), 'general');
  await waitFor(() => expect(pending).toHaveLength(3));
  await act(async () => {
    pending[2]!({ body: { focus: 'arena', version: 3 } });
    await Promise.resolve();
  });
  expect(await screen.findByText(/Current focus: Arena/)).toBeInTheDocument();
  await act(async () => {
    pending[0]!({ status, body: { focus: 'flashcards', version: 1 } });
    await Promise.resolve();
  });
  expect(screen.getByText(/Current focus: Arena/)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
});
