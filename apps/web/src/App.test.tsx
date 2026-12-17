import { render, screen } from '@testing-library/react';
import { MemoryRouter } from './test/interview-router';
import { expect, it, vi } from 'vitest';
import { App } from './App';

const workspace = vi.hoisted(() => ({ loaded: false }));

vi.mock('./pages/WorkspacePage', () => {
  workspace.loaded = true;
  return { WorkspacePage: () => <h1>Workspace ready</h1> };
});

it('does not load the workspace when opening the home page', async () => {
  render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: /System Design Lab/ })).toBeInTheDocument();
  expect(workspace.loaded).toBe(false);
});
