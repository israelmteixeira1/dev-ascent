import { render, screen } from '@testing-library/react';
import { MemoryRouter } from '../test/interview-router';
import { expect, it } from 'vitest';
import { App } from '../App';
import { mockApi, SIGNED_IN } from '../test/api';

it('enables safely reconciled focus editing', async () => {
  mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/focus': { body: { focus: null, version: 0 } } });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/Current focus: None/i)).toBeInTheDocument();
  expect(screen.queryByText(/focus editing is temporarily unavailable/i)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /save focus/i })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: /^focus$/i })).toBeEnabled();
});
