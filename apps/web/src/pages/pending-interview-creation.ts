export type PendingInterviewCreation = {
  idempotencyKey: string;
  durationSeconds: number | null;
};

const prefix = 'devascent:pending-interview-creation:v1:';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function storageKey(userId: string): string {
  if (typeof userId !== 'string' || userId.length === 0) throw new Error('Invalid user');
  return prefix + encodeURIComponent(userId);
}

function validate(value: unknown): value is PendingInterviewCreation {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Reflect.ownKeys(record);
  return (
    keys.length === 2 &&
    keys.includes('idempotencyKey') &&
    keys.includes('durationSeconds') &&
    typeof record.idempotencyKey === 'string' &&
    uuid.test(record.idempotencyKey) &&
    (record.durationSeconds === null ||
      (typeof record.durationSeconds === 'number' &&
        Number.isInteger(record.durationSeconds) &&
        record.durationSeconds >= 1 &&
        record.durationSeconds <= 86_400))
  );
}

/** Call only after consent. Never persist answers. Returns false on invalid input or storage failure. */
export function savePendingInterviewCreation(userId: string, value: PendingInterviewCreation): boolean {
  try {
    if (!validate(value)) return false;
    const key = storageKey(userId);
    if (sessionStorage.getItem(key) !== null) return false;
    const data = { idempotencyKey: value.idempotencyKey, durationSeconds: value.durationSeconds };
    const serialized = JSON.stringify(data);
    sessionStorage.setItem(key, serialized);
    return sessionStorage.getItem(key) === serialized;
  } catch {
    return false;
  }
}

export function readPendingInterviewCreation(userId: string): {
  available: boolean;
  value: PendingInterviewCreation | null;
} {
  try {
    const raw = sessionStorage.getItem(storageKey(userId));
    if (raw === null) return { available: true, value: null };
    const data: unknown = JSON.parse(raw);
    if (!validate(data)) return { available: false, value: null };
    return { available: true, value: { idempotencyKey: data.idempotencyKey, durationSeconds: data.durationSeconds } };
  } catch {
    return { available: false, value: null };
  }
}

/** A newly opened tab can inherit a copy of its opener's sessionStorage; it is not a unique tab identity. */
export function restorePendingInterviewCreation(userId: string): PendingInterviewCreation | null {
  try {
    const raw = sessionStorage.getItem(storageKey(userId));
    if (raw === null) return null;
    const data: unknown = JSON.parse(raw);
    if (!validate(data)) return null;
    return { idempotencyKey: data.idempotencyKey, durationSeconds: data.durationSeconds };
  } catch {
    return null;
  }
}

export function clearPendingInterviewCreation(userId: string, expectedKey?: string): boolean {
  try {
    const raw = sessionStorage.getItem(storageKey(userId));
    if (expectedKey && raw !== null) {
      const stored: unknown = JSON.parse(raw);
      if (!validate(stored) || stored.idempotencyKey !== expectedKey) return false;
    }
    sessionStorage.removeItem(storageKey(userId));
    return sessionStorage.getItem(storageKey(userId)) === null;
  } catch {
    return false;
  }
}
