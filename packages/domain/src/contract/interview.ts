import { z } from 'zod';
import { isPersistableText } from '../persisted-text';

/** Text is bounded and compatible with PostgreSQL's UTF-8 text type. */
export const interviewAnswerSchema = z.string().max(20_000).refine(isPersistableText);

/** Duration is a suggested target, not a deadline: expiration must not discard work. */
export const createInterviewRequestSchema = z
  .object({ durationSeconds: z.number().int().min(1).max(86_400).nullable().optional() })
  .strict();
export type CreateInterviewRequest = z.infer<typeof createInterviewRequestSchema>;

/** Self-assessed scores; null means not assessed, not zero. */
const scoreSchema = z.number().int().min(1).max(5).nullable();
export const interviewEvaluationSchema = z
  .object({
    rubricVersion: z.literal(1),
    communication: scoreSchema,
    problemSolving: scoreSchema,
    technicalKnowledge: scoreSchema,
    collaboration: scoreSchema,
  })
  .strict();
export type InterviewEvaluation = z.infer<typeof interviewEvaluationSchema>;
export const saveInterviewResponseRequestSchema = z
  .object({
    rowVersion: z
      .number()
      .int()
      .min(1)
      .max(Number.MAX_SAFE_INTEGER - 1),
    questionId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
    answer: interviewAnswerSchema,
    evaluation: interviewEvaluationSchema,
  })
  .strict();
export type SaveInterviewResponseRequest = z.infer<typeof saveInterviewResponseRequestSchema>;
export type InterviewResponse = Omit<SaveInterviewResponseRequest, 'rowVersion'>;

export type InterviewStatus = 'active' | 'paused' | 'completed';
export type Interview = {
  status: InterviewStatus;
  rowVersion: number;
  durationSeconds: number | null;
  elapsedMs: number;
  startedAt: string;
  activeSince: string | null;
  updatedAt: string;
  completedAt: string | null;
  responses: InterviewResponse[];
};

export const interviewTransitionRequestSchema = z
  .object({
    action: z.enum(['pause', 'resume', 'complete']),
    rowVersion: z
      .number()
      .int()
      .min(1)
      .max(Number.MAX_SAFE_INTEGER - 1),
  })
  .strict();
export type InterviewTransitionRequest = z.infer<typeof interviewTransitionRequestSchema>;

/** `now` comes from the server, never the request body. */
export function createInterview(input: CreateInterviewRequest, now: string): Interview {
  const request = createInterviewRequestSchema.parse(input);
  const time = z.iso.datetime({ offset: true }).parse(now);
  return {
    status: 'active' as const,
    rowVersion: 1,
    durationSeconds: request.durationSeconds ?? null,
    elapsedMs: 0,
    startedAt: time,
    activeSince: time,
    updatedAt: time,
    completedAt: null,
    responses: [],
  };
}

export function interviewElapsedMs(current: Interview, now: string): number {
  z.iso.datetime({ offset: true }).parse(now);
  if (Date.parse(now) < Date.parse(current.updatedAt)) throw new Error('interview_clock_regression');
  const elapsed =
    current.elapsedMs + (current.status === 'active' ? Date.parse(now) - Date.parse(current.activeSince!) : 0);
  if (!Number.isSafeInteger(elapsed) || elapsed < 0) throw new Error('invalid_interview_elapsed');
  return elapsed;
}

/** Transitions are not idempotent by themselves; retries require durable request deduplication. */
export function transitionInterview(current: Interview, input: InterviewTransitionRequest, now: string): Interview {
  const request = interviewTransitionRequestSchema.parse(input);
  z.iso.datetime({ offset: true }).parse(now);
  if (request.rowVersion !== current.rowVersion) throw new Error('interview_version_conflict');
  if (Date.parse(now) < Date.parse(current.updatedAt)) throw new Error('interview_clock_regression');
  if (
    current.status === 'completed' ||
    (request.action === 'pause' && current.status !== 'active') ||
    (request.action === 'resume' && current.status !== 'paused')
  )
    throw new Error('invalid_interview_transition');
  const elapsedMs = interviewElapsedMs(current, now);
  return {
    ...current,
    status: request.action === 'pause' ? 'paused' : request.action === 'resume' ? 'active' : 'completed',
    rowVersion: current.rowVersion + 1,
    elapsedMs,
    activeSince: request.action === 'resume' ? now : null,
    updatedAt: now,
    completedAt: request.action === 'complete' ? now : null,
  };
}

export function saveInterviewResponse(current: Interview, input: SaveInterviewResponseRequest, now: string): Interview {
  const { rowVersion, ...response } = saveInterviewResponseRequestSchema.parse(input);
  z.iso.datetime({ offset: true }).parse(now);
  if (rowVersion !== current.rowVersion) throw new Error('interview_version_conflict');
  if (Date.parse(now) < Date.parse(current.updatedAt)) throw new Error('interview_clock_regression');
  if (current.status === 'completed') throw new Error('invalid_interview_transition');
  return {
    ...current,
    rowVersion: current.rowVersion + 1,
    updatedAt: now,
    responses: [...current.responses.filter((item) => item.questionId !== response.questionId), response],
  };
}

/** Store atomically with the mutation, scoped to owner and interview. Lookup before checking rowVersion.
 * Request is the exact validated, canonical JSON payload (including operation and version).
 * Missing receipts are handled by the caller; a reused key with a different payload is rejected.
 */
export type InterviewCommandReceipt = { key: string; request: unknown; result: Interview };
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
    .join(',')}}`;
}
export function replayInterviewCommand(receipt: InterviewCommandReceipt, key: string, request: unknown): Interview {
  if (receipt.key !== key || canonical(receipt.request) !== canonical(request))
    throw new Error('idempotency_key_reused');
  return receipt.result;
}
