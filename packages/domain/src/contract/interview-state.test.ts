import { describe, expect, it } from 'vitest';
import {
  createInterviewRequestSchema,
  createInterview,
  transitionInterview,
  saveInterviewResponse,
  interviewEvaluationSchema,
  replayInterviewCommand,
  interviewElapsedMs,
} from '../index';

const t = (second: number) => `2026-01-01T10:00:${String(second).padStart(2, '0')}.000Z`;

describe('guided interview', () => {
  it('starts on server time with optional duration and version one', () => {
    expect(createInterview({ durationSeconds: 1800 }, '2026-01-01T10:00:00.000Z')).toMatchObject({
      status: 'active',
      rowVersion: 1,
      durationSeconds: 1800,
      elapsedMs: 0,
      startedAt: '2026-01-01T10:00:00.000Z',
      activeSince: '2026-01-01T10:00:00.000Z',
    });
  });
  it('validates pre-start duration and rejects client-supplied server fields', () => {
    expect(createInterviewRequestSchema.parse({}).durationSeconds).toBeUndefined();
    for (const durationSeconds of [0, -1, 1.5, 86401]) {
      expect(createInterviewRequestSchema.safeParse({ durationSeconds }).success).toBe(false);
    }
    expect(createInterviewRequestSchema.safeParse({ durationSeconds: null, startedAt: t(0) }).success).toBe(false);
    expect(createInterview({}, t(0)).durationSeconds).toBeNull();
  });
  it('saves a bounded manual response with four nullable versioned scores', () => {
    const started = createInterview({}, t(0));
    const evaluation = {
      rubricVersion: 1 as const,
      communication: 3,
      problemSolving: null,
      technicalKnowledge: 5,
      collaboration: 1,
    };
    expect(interviewEvaluationSchema.safeParse({ ...evaluation, communication: 6 }).success).toBe(false);
    const saved = saveInterviewResponse(
      started,
      { rowVersion: 1, questionId: 'q1', answer: 'hello', evaluation },
      t(2),
    );
    expect(saved).toMatchObject({ rowVersion: 2, responses: [{ questionId: 'q1', answer: 'hello', evaluation }] });
    expect(() =>
      saveInterviewResponse(saved, { rowVersion: 2, questionId: 'q1', answer: 'x'.repeat(20001), evaluation }, t(3)),
    ).toThrow();
  });
  it('replays a matching durable receipt and rejects reuse for another payload', () => {
    const result = createInterview({}, t(0));
    const receipt = { key: 'key-1', request: { action: 'pause', rowVersion: 1 }, result };
    expect(replayInterviewCommand(receipt, 'key-1', { action: 'pause', rowVersion: 1 })).toEqual(result);
    expect(() => replayInterviewCommand(receipt, 'key-1', { action: 'resume', rowVersion: 1 })).toThrow(
      'idempotency_key_reused',
    );
  });
  it('projects elapsed time without counting pauses', () => {
    const active = createInterview({}, t(0));
    expect(interviewElapsedMs(active, t(7))).toBe(7000);
    const paused = transitionInterview(active, { action: 'pause', rowVersion: 1 }, t(10));
    expect(interviewElapsedMs(paused, t(20))).toBe(10000);
  });
  it('rejects invalid transitions, stale versions and regressing server clocks', () => {
    const active = createInterview({}, t(1));
    expect(() => transitionInterview(active, { action: 'resume', rowVersion: 1 }, t(2))).toThrow(
      'invalid_interview_transition',
    );
    const paused = transitionInterview(active, { action: 'pause', rowVersion: 1 }, t(3));
    expect(() => transitionInterview(paused, { action: 'pause', rowVersion: 2 }, t(4))).toThrow(
      'invalid_interview_transition',
    );
    expect(() => transitionInterview(paused, { action: 'resume', rowVersion: 1 }, t(4))).toThrow(
      'interview_version_conflict',
    );
    expect(() => transitionInterview(paused, { action: 'resume', rowVersion: 2 }, t(2))).toThrow(
      'interview_clock_regression',
    );
    const done = transitionInterview(paused, { action: 'complete', rowVersion: 2 }, t(4));
    expect(done.elapsedMs).toBe(2000);
    expect(() => transitionInterview(done, { action: 'complete', rowVersion: 3 }, t(5))).toThrow(
      'invalid_interview_transition',
    );
  });
  it('counts only active server time through pause, resume and completion', () => {
    const started = createInterview({}, t(0));
    const paused = transitionInterview(started, { action: 'pause', rowVersion: 1 }, t(10));
    expect(paused).toMatchObject({ status: 'paused', rowVersion: 2, elapsedMs: 10_000, activeSince: null });
    const resumed = transitionInterview(paused, { action: 'resume', rowVersion: 2 }, t(20));
    const completed = transitionInterview(resumed, { action: 'complete', rowVersion: 3 }, t(25));
    expect(completed).toMatchObject({
      status: 'completed',
      rowVersion: 4,
      elapsedMs: 15_000,
      completedAt: t(25),
      activeSince: null,
    });
  });
});
