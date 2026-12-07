import { z } from 'zod';
import { interviewEvaluationSchema, type Interview } from '@devascent/domain';

// Supertest exposes body as any. Parse it at the boundary rather than trusting a cast.
const interviewStateSchema = z.object({
  status: z.enum(['active', 'paused', 'completed']),
  rowVersion: z.number(),
  durationSeconds: z.number().nullable(),
  elapsedMs: z.number(),
  startedAt: z.string(),
  activeSince: z.string().nullable(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
  responses: z.array(z.object({ questionId: z.string(), answer: z.string(), evaluation: interviewEvaluationSchema })),
}) satisfies z.ZodType<Interview>;
const rowSchema = z.object({ id: z.string(), state: interviewStateSchema });
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export const interviewBody = (body: unknown) => rowSchema.parse(body);
export const interviewListBody = (body: unknown) => z.array(rowSchema).parse(body);
export const errorBody = (body: unknown) => errorSchema.parse(body);
