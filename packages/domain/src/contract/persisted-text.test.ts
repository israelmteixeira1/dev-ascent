import { describe, expect, it } from 'vitest';
import { recordAttemptRequestSchema } from './arena';
import { saveDraftRequestSchema } from './attempts';
import { reportCardIssueRequestSchema, saveCardNotesRequestSchema } from './flashcards';

const attempt = {
  startedAt: '2026-11-13T09:30:00.000Z',
  durationSeconds: 1,
  outcome: 'failed',
  failedTest: null,
  stuckNote: '',
};
const graph = {
  schemaVersion: 1,
  nodes: [
    { id: 'a', kind: 'service', label: 'A', position: { x: 0, y: 0 }, props: { replicas: 1 } },
    { id: 'b', kind: 'service', label: 'B', position: { x: 1, y: 1 }, props: { replicas: 1 } },
  ],
  edges: [{ id: 'e', source: 'a', target: 'b', kind: 'sync', intent: 'all', label: 'edge' }],
};
const draft = { graph, explanation: '', elapsedSeconds: 1, rowVersion: 1 };

describe('persisted user text', () => {
  const cases: [string, (value: string) => boolean][] = [
    ['stuckNote', (v) => recordAttemptRequestSchema.safeParse({ ...attempt, stuckNote: v }).success],
    ['failedTest', (v) => recordAttemptRequestSchema.safeParse({ ...attempt, failedTest: v }).success],
    ['source', (v) => recordAttemptRequestSchema.safeParse({ ...attempt, source: v }).success],
    ['card notes', (v) => saveCardNotesRequestSchema.safeParse({ notes: v }).success],
    ['issue note', (v) => reportCardIssueRequestSchema.safeParse({ note: v }).success],
    ['explanation', (v) => saveDraftRequestSchema.safeParse({ ...draft, explanation: v }).success],
    [
      'node label',
      (v) =>
        saveDraftRequestSchema.safeParse({
          ...draft,
          graph: { ...graph, nodes: [{ ...graph.nodes[0], label: v }, graph.nodes[1]] },
        }).success,
    ],
    [
      'node notes',
      (v) =>
        saveDraftRequestSchema.safeParse({
          ...draft,
          graph: { ...graph, nodes: [{ ...graph.nodes[0], props: { replicas: 1, notes: v } }, graph.nodes[1]] },
        }).success,
    ],
    [
      'node id',
      (v) =>
        saveDraftRequestSchema.safeParse({
          ...draft,
          graph: { ...graph, nodes: [{ ...graph.nodes[0], id: v }, graph.nodes[1]], edges: [] },
        }).success,
    ],
    [
      'edge label',
      (v) =>
        saveDraftRequestSchema.safeParse({ ...draft, graph: { ...graph, edges: [{ ...graph.edges[0], label: v }] } })
          .success,
    ],
    [
      'edge id',
      (v) =>
        saveDraftRequestSchema.safeParse({ ...draft, graph: { ...graph, edges: [{ ...graph.edges[0], id: v }] } })
          .success,
    ],
  ];
  it.each(cases)('%s rejects NUL and unpaired surrogates, while preserving valid Unicode', (_, accepts) => {
    for (const value of ['x\0y', 'x\ud800y', 'x\udc00y']) expect(accepts(value)).toBe(false);
    expect(accepts('café 😀\n')).toBe(true);
  });
});
