import { describe, expect, it } from 'vitest';
import { createInterview } from '@devascent/domain';
import { interviewBody, interviewListBody, errorBody } from './interview-test-helpers';

describe('interview response test helpers', () => {
  const row = { id: 'one', state: createInterview({}, '2025-01-01T00:00:00.000Z') };
  it('accepts valid interview responses and rejects malformed state', () => {
    expect(interviewBody(row)).toEqual(row);
    expect(() => interviewBody({ ...row, state: { ...row.state, startedAt: 123 } })).toThrow();
  });
  it('validates each list entry and error response', () => {
    expect(interviewListBody([row])).toEqual([row]);
    expect(() => interviewListBody([row, { id: 1 }])).toThrow();
    expect(errorBody({ error: { code: 'bad', message: 'oops' } }).error.code).toBe('bad');
    expect(() => errorBody({ error: { code: 1 } })).toThrow();
  });
});
