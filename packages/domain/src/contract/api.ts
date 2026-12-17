/**
 * The HTTP contract shared by the API and the web. Every error answers with `ApiErrorBody`.
 */
export const API_ERROR_CODES = [
  'invalid_request',
  'interview_limit_reached',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'draft_conflict',
  'attempt_submitted',
  'judge_busy',
  'payload_too_large',
  'rate_limited',
  'service_unavailable',
  'internal_error',
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

export type ApiErrorBody = { error: { code: ApiErrorCode; message: string; details?: unknown } };

/** Every request that changes data carries this header with the value "1": a cross-site form cannot set it. */
export const CSRF_HEADER = 'x-devascent-csrf';

/** Who is signed in, as `GET /api/me` answers it. No e-mail is ever stored (spec §12). */
export type SessionUser = { id: string; name: string };

/** Expected identity of the UI making an authenticated request (not an authentication credential). */
export const SESSION_USER_HEADER = 'x-devascent-user';
