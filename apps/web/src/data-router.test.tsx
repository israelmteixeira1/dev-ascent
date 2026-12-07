import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { expect, it } from 'vitest';
import { App } from './App';
import { mockApi, SIGNED_IN, SIGNED_OUT } from './test/api';

const renderAt = (path: string) =>
  render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <App /> }], { initialEntries: [path] })} />);

it('preserves authenticated nested routes under the catch-all data route', async () => {
  mockApi({ 'GET /api/me': SIGNED_IN });
  renderAt('/system-design');
  expect(await screen.findByText('Payment gateway')).toBeInTheDocument();
});

it('preserves authentication redirects under the catch-all data route', async () => {
  mockApi({ 'GET /api/me': SIGNED_OUT });
  renderAt('/system-design');
  expect(await screen.findByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute(
    'href',
    '/api/auth/github?next=%2Fsystem-design',
  );
});

it('preserves session errors under the catch-all data route', async () => {
  mockApi({ 'GET /api/me': { status: 503 } });
  renderAt('/system-design');
  expect(await screen.findByRole('alert')).toHaveTextContent('Session could not be checked');
});

it('shows unavailable for disabled interview routes', async () => {
  mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/capabilities': { body: { interviews: false } } });
  renderAt('/interviews');
  expect(await screen.findByText(/interviews are unavailable/i)).toBeInTheDocument();
});
