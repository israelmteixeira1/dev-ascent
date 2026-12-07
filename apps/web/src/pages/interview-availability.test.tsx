import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { App } from '../App';
import { callsOf, mockApi, SIGNED_IN } from '../test/api';

it('keeps the disabled interview feature inaccessible by direct URL', async () => {
  const spy = mockApi({ 'GET /api/me': SIGNED_IN, 'GET /api/capabilities': { body: { interviews: false } } });
  render(
    <MemoryRouter initialEntries={['/interviews']}>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByText(/interviews are unavailable/i)).toBeInTheDocument();
  expect(callsOf(spy).filter((call) => call.path.startsWith('/api/interviews'))).toHaveLength(0);
});
