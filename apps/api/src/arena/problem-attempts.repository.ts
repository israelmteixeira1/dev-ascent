import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { RecordAttemptRequest } from '@devascent/domain';
import { DB, type Db } from '../db/database.module';
import { problemAttempts } from '../db/schema';

export type ProblemAttemptRow = typeof problemAttempts.$inferSelect;
export type ProblemProgressRow = Pick<ProblemAttemptRow, 'problemSlug' | 'startedAt' | 'outcome'>;
export type NewProblemAttempt = Omit<RecordAttemptRequest, 'startedAt'> & { startedAt: Date };

/** Every query is scoped to the user of the session. Attempts are only ever added. */
export interface ProblemAttemptsStore {
  insert(userId: string, problemSlug: string, attempt: NewProblemAttempt): Promise<ProblemAttemptRow>;
  /** Oldest first, across every problem. */
  listByUser(userId: string): Promise<ProblemProgressRow[]>;
  /** Oldest first. */
  listByProblem(userId: string, problemSlug: string): Promise<ProblemAttemptRow[]>;
  pageByProblem(
    userId: string,
    problemSlug: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<ProblemAttemptRow[] | null>;
  /** Newest first; bounded before loading source and notes. */
  listRecentByProblem(userId: string, problemSlug: string, limit: number): Promise<ProblemAttemptRow[]>;
}

export const PROBLEM_ATTEMPTS_STORE = Symbol('PROBLEM_ATTEMPTS_STORE');

@Injectable()
export class ProblemAttemptsRepository implements ProblemAttemptsStore {
  constructor(@Inject(DB) private readonly db: Db) {}

  async insert(userId: string, problemSlug: string, attempt: NewProblemAttempt): Promise<ProblemAttemptRow> {
    const [row] = await this.db
      .insert(problemAttempts)
      .values({ userId, problemSlug, ...attempt })
      .returning();
    return row!;
  }

  listByUser(userId: string): Promise<ProblemProgressRow[]> {
    return this.db
      .select({
        problemSlug: problemAttempts.problemSlug,
        startedAt: problemAttempts.startedAt,
        outcome: problemAttempts.outcome,
      })
      .from(problemAttempts)
      .where(eq(problemAttempts.userId, userId))
      .orderBy(asc(problemAttempts.startedAt), asc(problemAttempts.createdAt), asc(problemAttempts.id));
  }

  listByProblem(userId: string, problemSlug: string): Promise<ProblemAttemptRow[]> {
    return this.db
      .select()
      .from(problemAttempts)
      .where(and(eq(problemAttempts.userId, userId), eq(problemAttempts.problemSlug, problemSlug)))
      .orderBy(asc(problemAttempts.startedAt), asc(problemAttempts.createdAt));
  }

  async pageByProblem(
    userId: string,
    problemSlug: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<ProblemAttemptRow[] | null> {
    if (cursor) {
      const anchor = await this.db
        .select({ id: problemAttempts.id })
        .from(problemAttempts)
        .where(
          and(
            eq(problemAttempts.userId, userId),
            eq(problemAttempts.problemSlug, problemSlug),
            eq(problemAttempts.id, cursor),
          ),
        )
        .limit(1);
      if (!anchor.length) return null;
    }
    const before = cursor
      ? sql`(${problemAttempts.startedAt}, ${problemAttempts.createdAt}, ${problemAttempts.id}) < (
      select started_at, created_at, id from problem_attempts
      where user_id = ${userId} and problem_slug = ${problemSlug} and id = ${cursor}::uuid
    )`
      : undefined;
    return this.db
      .select()
      .from(problemAttempts)
      .where(and(eq(problemAttempts.userId, userId), eq(problemAttempts.problemSlug, problemSlug), before))
      .orderBy(desc(problemAttempts.startedAt), desc(problemAttempts.createdAt), desc(problemAttempts.id))
      .limit(limit);
  }

  listRecentByProblem(userId: string, problemSlug: string, limit: number): Promise<ProblemAttemptRow[]> {
    return this.db
      .select()
      .from(problemAttempts)
      .where(and(eq(problemAttempts.userId, userId), eq(problemAttempts.problemSlug, problemSlug)))
      .orderBy(desc(problemAttempts.startedAt), desc(problemAttempts.createdAt), desc(problemAttempts.id))
      .limit(limit);
  }
}
