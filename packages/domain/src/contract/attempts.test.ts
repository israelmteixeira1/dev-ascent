import { describe, expect, it } from 'vitest';
import { emptyGraph } from '../graph/schema';
import { resumeDraftResponseSchema, saveDraftRequestSchema } from './attempts';

const valid = { graph: emptyGraph(), explanation: '', elapsedSeconds: 0, rowVersion: 1 };

describe('saveDraftRequestSchema', () => {
  it('accepts an empty draft', () => {
    expect(saveDraftRequestSchema.safeParse(valid).success).toBe(true);
  });

  it('rejects an explanation over the limit', () => {
    expect(saveDraftRequestSchema.safeParse({ ...valid, explanation: 'a'.repeat(20_001) }).success).toBe(false);
  });

  it('rejects a negative elapsed time', () => {
    expect(saveDraftRequestSchema.safeParse({ ...valid, elapsedSeconds: -1 }).success).toBe(false);
  });

  it('rejects a graph with duplicate node ids, pointing at the graph', () => {
    const node = { id: 'a', kind: 'service', label: '', position: { x: 0, y: 0 }, props: { replicas: 1 } };
    const result = saveDraftRequestSchema.safeParse({
      ...valid,
      graph: { schemaVersion: 1, nodes: [node, node], edges: [] },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.some((issue) => issue.path[0] === 'graph')).toBe(true);
  });
});

describe('resumeDraftResponseSchema', () => {
  const draft = {
    id: '1c92b6bb-cf16-4f4b-8357-2525c6e5ae0a',
    challengeSlug: 'payment-gateway',
    status: 'draft',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
  };
  it('accepts empty and actual serialized draft metadata', () => {
    expect(resumeDraftResponseSchema.safeParse({ attempt: null }).success).toBe(true);
    expect(resumeDraftResponseSchema.safeParse({ attempt: draft }).success).toBe(true);
  });
  it.each([
    { id: 'abc' },
    { challengeSlug: '../unsafe' },
    { status: 'submitted' },
    { createdAt: 'January 1, 2026' },
    { updatedAt: '2026-02-31T00:00:00Z' },
  ])('rejects invalid metadata %o', (change) => {
    expect(resumeDraftResponseSchema.safeParse({ attempt: { ...draft, ...change } }).success).toBe(false);
  });
});
