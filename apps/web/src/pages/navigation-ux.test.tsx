import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from '../App';
import { callsOf, mockApi, SIGNED_IN } from '../test/api';

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe('navigation recovery', () => {
  it('offers an explicit Arena alternative without switching tracks until clicked', async () => {
    const spy = mockApi({
      'GET /api/me': SIGNED_IN,
      'GET /api/arena/problems': { body: [] },
    });
    renderAt('/arena');
    expect(await screen.findByText(/This track has no problems yet/)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Track' })).toHaveValue('general');
    const alternative = screen.getByRole('link', { name: /Explore Telnyx/ });
    expect(alternative).toHaveAttribute('href', '/arena?track=telnyx-ai-fde');
    expect(callsOf(spy).filter((c) => c.path.includes('/arena/problems'))).toHaveLength(1);
    await userEvent.click(alternative);
    expect(await screen.findByRole('combobox', { name: 'Track' })).toHaveValue('telnyx-ai-fde');
  });

  it('offers navigation to all main areas for an unknown route', async () => {
    mockApi({ 'GET /api/me': SIGNED_IN });
    renderAt('/unknown/route');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'LeetCode Arena' })).toHaveAttribute('href', '/arena');
    expect(screen.getByRole('link', { name: 'Flashcards' })).toHaveAttribute('href', '/flashcards');
    expect(screen.getByRole('link', { name: 'System Design Lab' })).toHaveAttribute('href', '/system-design');
  });
});
