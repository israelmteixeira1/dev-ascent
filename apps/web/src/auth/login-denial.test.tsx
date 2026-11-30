import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { LoginPage } from '../pages/LoginPage';

vi.mock('./session', () => ({ useSession: () => ({ status: 'signed-out' }) }));

describe('OAuth denial', () => {
  it('explains the denial and retains the destination for retry', () => {
    render(
      <MemoryRouter initialEntries={['/login?error=access_denied&next=%2Fsystem-design']}>
        <LoginPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('GitHub sign-in was cancelled.');
    expect(screen.getByRole('link', { name: 'Sign in with GitHub' })).toHaveAttribute(
      'href',
      '/api/auth/github?next=%2Fsystem-design',
    );
  });
});
