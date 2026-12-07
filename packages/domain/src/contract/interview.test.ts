import { describe, expect, it } from 'vitest';
import { interviewAnswerSchema } from './interview';

describe('interviewAnswerSchema', () => {
  it('accepts a bounded textual answer including Unicode', () => {
    expect(interviewAnswerSchema.safeParse('Resposta 😀').success).toBe(true);
  });

  it('rejects overlong or PostgreSQL-incompatible text', () => {
    for (const text of ['a'.repeat(20_001), 'a\0b', 'a\ud800b', 'a\udc00b']) {
      expect(interviewAnswerSchema.safeParse(text).success).toBe(false);
    }
  });
});
