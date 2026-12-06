import { describe, expect, it } from 'vitest';
import { ArenaCatalog } from './arena.catalog';
import { ArenaService } from './arena.service';
import { FakeProblemAttemptsStore } from '../test/fake-problem-attempts.store';
import type { JudgeService } from './judge/judge.service';

describe('Arena editorial', () => {
  it('returns original content in detail without hidden test cases', async () => {
    const editorial = {
      statement: 'Find a pair.',
      constraints: ['At least two values.'],
      examples: [{ input: '[2, 7], 9', output: '[0, 1]', explanation: '2 + 7 = 9.' }],
      hints: ['Use a map.'],
      approach: 'Store seen values.',
      complexity: 'O(n).',
    };
    const catalog = new ArenaCatalog();
    const entry = catalog.find('two-sum')!;
    const originalFind = catalog.find.bind(catalog);
    catalog.find = (slug) =>
      slug === 'two-sum' ? { ...entry, problem: { ...entry.problem, ...editorial } } : originalFind(slug);
    const service = new ArenaService(new FakeProblemAttemptsStore(), () => new Date(), catalog, {} as JudgeService);
    const detail = await service.problem('user-a', 'two-sum');
    expect(detail).toMatchObject(editorial);
    expect(detail).not.toHaveProperty('tests');
    for (const hidden of entry.tests.hidden) expect(JSON.stringify(detail)).not.toContain(hidden.name);
  });
});
