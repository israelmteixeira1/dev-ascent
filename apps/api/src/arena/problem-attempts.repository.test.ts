import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/database.module';
import { problemAttempts } from '../db/schema';
import { ProblemAttemptsRepository } from './problem-attempts.repository';

describe('catalog attempt projection', () => {
  it('selects only the columns needed to compute progress, excluding saved code', async () => {
    const orderBy = vi.fn().mockResolvedValue([]);
    const where = vi.fn().mockReturnValue({ orderBy });
    const from = vi.fn().mockReturnValue({ where });
    const select = vi.fn().mockReturnValue({ from });
    const repo = new ProblemAttemptsRepository({ select } as unknown as Db);
    await repo.listByUser('user-a');
    expect(select).toHaveBeenCalledWith({
      problemSlug: problemAttempts.problemSlug,
      startedAt: problemAttempts.startedAt,
      outcome: problemAttempts.outcome,
    });
  });
});
