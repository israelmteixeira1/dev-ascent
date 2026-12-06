import { randomUUID } from 'node:crypto';
import type { NewProblemAttempt, ProblemAttemptRow, ProblemAttemptsStore } from '../arena/problem-attempts.repository';

/** In-memory ProblemAttemptsStore, ordered like the SQL one: by start time, then insertion. */
export class FakeProblemAttemptsStore implements ProblemAttemptsStore {
  readonly rows: ProblemAttemptRow[] = [];

  insert(userId: string, problemSlug: string, attempt: NewProblemAttempt): Promise<ProblemAttemptRow> {
    const row: ProblemAttemptRow = {
      id: randomUUID(),
      userId,
      problemSlug,
      ...attempt,
      source: attempt.source ?? null,
      createdAt: new Date(),
    };
    this.rows.push(row);
    return Promise.resolve({ ...row });
  }

  listByUser(userId: string): Promise<Pick<ProblemAttemptRow, 'problemSlug' | 'startedAt' | 'outcome'>[]> {
    return Promise.resolve(
      this.sorted(this.rows.filter((r) => r.userId === userId)).map(({ problemSlug, startedAt, outcome }) => ({
        problemSlug,
        startedAt,
        outcome,
      })),
    );
  }

  listByProblem(userId: string, problemSlug: string): Promise<ProblemAttemptRow[]> {
    return Promise.resolve(this.sorted(this.rows.filter((r) => r.userId === userId && r.problemSlug === problemSlug)));
  }

  listRecentByProblem(userId: string, problemSlug: string, limit: number): Promise<ProblemAttemptRow[]> {
    return Promise.resolve(
      this.sorted(this.rows.filter((r) => r.userId === userId && r.problemSlug === problemSlug))
        .reverse()
        .slice(0, limit),
    );
  }

  async pageByProblem(
    userId: string,
    problemSlug: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<ProblemAttemptRow[] | null> {
    const rows = await this.listRecentByProblem(userId, problemSlug, this.rows.length);
    const index = cursor ? rows.findIndex((row) => row.id === cursor) : -1;
    if (cursor && index === -1) return null;
    return rows.slice(index + 1, index + 1 + limit);
  }

  private sorted(rows: ProblemAttemptRow[]): ProblemAttemptRow[] {
    return rows
      .map((r) => ({ ...r }))
      .sort(
        (a, b) =>
          a.startedAt.getTime() - b.startedAt.getTime() ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          a.id.localeCompare(b.id),
      );
  }
}
