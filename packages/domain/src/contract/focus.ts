import { z } from 'zod';

export const focusSchema = z.enum(['flashcards', 'arena']).nullable();
export const focusUpdateSchema = z.strictObject({
  focus: focusSchema,
  expectedVersion: z.number().int().min(0).max(2147483646),
});
export const focusStateSchema = z.strictObject({
  focus: focusSchema,
  version: z.number().int().min(0).max(2147483647),
});
export type Focus = z.infer<typeof focusSchema>;
export type FocusState = z.infer<typeof focusStateSchema>;
