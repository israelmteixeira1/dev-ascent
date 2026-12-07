import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearPendingInterviewCreation,
  restorePendingInterviewCreation,
  savePendingInterviewCreation,
} from './pending-interview-creation';

describe('pending interview creation', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  const pending = { idempotencyKey: 'b3f292c9-28e4-49e3-8248-b0945c4d4d74', durationSeconds: 30 };

  it('isolates users, including encoded identifiers', () => {
    expect(savePendingInterviewCreation('a:b', pending)).toBe(true);
    expect(savePendingInterviewCreation('a%3Ab', { ...pending, durationSeconds: null })).toBe(true);
    expect(clearPendingInterviewCreation('a:b')).toBe(true);
    expect(restorePendingInterviewCreation('a:b')).toBeNull();
    expect(restorePendingInterviewCreation('a%3Ab')).toEqual({ ...pending, durationSeconds: null });
  });

  it('models a cloned tab as an independent copy, not an empty or uniquely identified tab', () => {
    savePendingInterviewCreation('user-a', pending);
    const clone = new Map(
      Array.from({ length: sessionStorage.length }, (_, i) => {
        const key = sessionStorage.key(i)!;
        return [key, sessionStorage.getItem(key)!] as const;
      }),
    );
    clearPendingInterviewCreation('user-a');
    expect(restorePendingInterviewCreation('user-a')).toBeNull();
    for (const [key, value] of clone) sessionStorage.setItem(key, value);
    expect(restorePendingInterviewCreation('user-a')).toEqual(pending);
  });

  it.each([
    '{',
    'null',
    '[]',
    '{}',
    JSON.stringify({ ...pending, answer: 'private' }),
    JSON.stringify({ ...pending, durationSeconds: 0 }),
    JSON.stringify({ ...pending, idempotencyKey: 'bad' }),
  ])('rejects malformed stored data %s', (raw) => {
    savePendingInterviewCreation('user-a', pending);
    const key = sessionStorage.key(0)!;
    sessionStorage.setItem(key, raw);
    expect(restorePendingInterviewCreation('user-a')).toBeNull();
  });

  it('rejects extraneous fields including answer text rather than storing them', () => {
    expect(savePendingInterviewCreation('user-a', { ...pending, answer: 'secret answer' } as typeof pending)).toBe(
      false,
    );
    expect(sessionStorage.length).toBe(0);
  });

  it.each([0, -1, 86401, 1.5, NaN, Infinity])('rejects invalid duration %s', (durationSeconds) => {
    expect(savePendingInterviewCreation('user-a', { ...pending, durationSeconds })).toBe(false);
  });

  it('rejects non-enumerable extra fields too', () => {
    const value = { ...pending };
    Object.defineProperty(value, 'answer', { value: 'secret' });
    expect(savePendingInterviewCreation('user-a', value)).toBe(false);
  });

  it('handles quota, disabled storage and unavailable storage without logging', () => {
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    expect(savePendingInterviewCreation('user-a', pending)).toBe(false);
    set.mockRestore();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('disabled', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('disabled', 'SecurityError');
    });
    expect(restorePendingInterviewCreation('user-a')).toBeNull();
    expect(clearPendingInterviewCreation('user-a')).toBe(false);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('handles a throwing sessionStorage getter', () => {
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('disabled', 'SecurityError');
    });
    expect(savePendingInterviewCreation('user-a', pending)).toBe(false);
    expect(restorePendingInterviewCreation('user-a')).toBeNull();
    expect(clearPendingInterviewCreation('user-a')).toBe(false);
  });

  it('explicitly saves, restores and clears a pending creation', () => {
    const pending = { idempotencyKey: 'b3f292c9-28e4-49e3-8248-b0945c4d4d74', durationSeconds: 30 };
    expect(savePendingInterviewCreation('user-a', pending)).toBe(true);
    expect(restorePendingInterviewCreation('user-a')).toEqual(pending);
    expect(clearPendingInterviewCreation('user-a')).toBe(true);
    expect(restorePendingInterviewCreation('user-a')).toBeNull();
  });
});
