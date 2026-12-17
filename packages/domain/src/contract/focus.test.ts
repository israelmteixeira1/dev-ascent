import { describe, expect, it } from 'vitest';
import { focusUpdateSchema } from './focus';

describe('focus update contract', () => {
  it('accepts only a structured focus and a nonnegative integer version', () => {
    for (const focus of ['flashcards', 'arena', null]) {
      expect(focusUpdateSchema.safeParse({ focus, expectedVersion: 0 }).success).toBe(true);
    }
    for (const input of [
      { focus: 'anything', expectedVersion: 0 },
      { focus: null, expectedVersion: -1 },
      { focus: null, expectedVersion: 1.5 },
      { focus: null, expectedVersion: 0, note: 'free text' },
    ])
      expect(focusUpdateSchema.safeParse(input).success).toBe(false);
  });
});
