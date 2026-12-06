import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER, type ArenaProblem, type ProblemAttempt, type ProblemAttemptsPage } from '@devascent/domain';
import { UsersService } from '../auth/users.service';
import { problemAttempts, users } from '../db/schema';
import { createTestApp, http } from '../test/app';
import { openTestDb, type TestDb } from '../test/db';
import { testDatabaseUrl } from '../test/db-url';
import {
  PROBLEM_ATTEMPTS_STORE,
  type NewProblemAttempt,
  type ProblemAttemptsStore,
} from './problem-attempts.repository';

const attempt = (startedAt: string, change: Partial<NewProblemAttempt> = {}): NewProblemAttempt => ({
  startedAt: new Date(startedAt),
  durationSeconds: 1200,
  outcome: 'passed',
  failedTest: null,
  stuckNote: '',
  ...change,
});

describe('problem attempts in PostgreSQL (CI)', () => {
  let ctx: TestDb;
  let app: INestApplication;
  let store: ProblemAttemptsStore;

  beforeAll(async () => {
    ctx = await openTestDb(testDatabaseUrl());
    app = await createTestApp({ env: { DATABASE_URL: testDatabaseUrl(), AUTH_TEST_LOGIN: 'true' } });
    store = app.get<ProblemAttemptsStore>(PROBLEM_ATTEMPTS_STORE);
  });

  beforeEach(() => ctx.reset());

  afterAll(async () => {
    await app.close();
    await ctx.close();
  });

  async function signIn(githubId: string): Promise<{ cookie: string; userId: string }> {
    const res = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId, name: `User ${githubId}` });
    expect(res.status).toBe(204);
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    return { cookie, userId: (me.body as { user: { id: string } }).user.id };
  }

  const newUser = (id: string) =>
    app.get(UsersService).upsert({ provider: 'test', providerUserId: id, displayName: `User ${id}` });

  it('records an attempt through the API and keeps each user history apart', async () => {
    const alice = await signIn('1');
    const bob = await signIn('2');
    const recorded = await http(app)
      .post('/api/arena/problems/two-sum/attempts')
      .set(CSRF_HEADER, '1')
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', alice.userId)
      .send({
        startedAt: '2026-11-13T10:00:00.000Z',
        durationSeconds: 900,
        outcome: 'failed',
        failedTest: 'zeros',
        stuckNote: 'Mixed up the indices.',
        source: 'def two_sum(nums, target):\n    return [0, 1]',
      });
    expect(recorded.status).toBe(201);
    const recordedAttempt = recorded.body as ProblemAttempt;
    expect(recordedAttempt.source).toBe('def two_sum(nums, target):\n    return [0, 1]');

    const aliceView = (
      await http(app)
        .get('/api/arena/problems/two-sum')
        .set('Cookie', alice.cookie)
        .set('x-devascent-user', alice.userId)
    ).body as ArenaProblem;
    expect(aliceView.attempts).toMatchObject([
      { outcome: 'failed', failedTest: 'zeros', durationSeconds: 900, source: recordedAttempt.source },
    ]);
    const conflict = await http(app)
      .get('/api/arena/problems/two-sum')
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', bob.userId);
    expect(conflict.status).toBe(401);
    expect(conflict.text).not.toContain(recordedAttempt.source);
    expect(aliceView.progress.nextReviewAt).toBe('2026-11-14T10:00:00.000Z');

    const bobView = (
      await http(app).get('/api/arena/problems/two-sum').set('Cookie', bob.cookie).set('x-devascent-user', bob.userId)
    ).body as ArenaProblem;
    expect(bobView.attempts).toEqual([]);
  });

  it('rejects invalid persisted text without creating attempts', async () => {
    const alice = await signIn('1');
    const valid = {
      startedAt: '2026-11-13T10:00:00.000Z',
      durationSeconds: 1,
      outcome: 'failed',
      failedTest: null,
      stuckNote: '',
    };
    for (const field of ['stuckNote', 'failedTest', 'source']) {
      for (const value of ['x\0y', 'x\ud800y', 'x\udc00y']) {
        const result = await http(app)
          .post('/api/arena/problems/two-sum/attempts')
          .set(CSRF_HEADER, '1')
          .set('Cookie', alice.cookie)
          .set('x-devascent-user', alice.userId)
          .send({ ...valid, [field]: value });
        expect(result.status, `${field} ${JSON.stringify(value)}`).toBe(400);
      }
    }
    expect(await store.listByUser(alice.userId)).toEqual([]);
    const result = await http(app)
      .post('/api/arena/problems/two-sum/attempts')
      .set(CSRF_HEADER, '1')
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', alice.userId)
      .send({ ...valid, stuckNote: 'café 😀', failedTest: 'zeros', source: '# olá 😀' });
    expect(result.status).toBe(201);
    expect((await store.listByProblem(alice.userId, 'two-sum'))[0]).toMatchObject({
      stuckNote: 'café 😀',
      failedTest: 'zeros',
      source: '# olá 😀',
    });
  });

  it('returns null for legacy attempts without source', async () => {
    const alice = await signIn('1');
    await ctx.db
      .execute(sql`insert into problem_attempts (user_id, problem_slug, started_at, duration_seconds, outcome, stuck_note)
      values (${alice.userId}, 'two-sum', '2026-11-13T10:00:00Z', 1, 'failed', '')`);
    const result = await http(app)
      .get('/api/arena/problems/two-sum')
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', alice.userId);
    expect(result.status).toBe(200);
    expect((result.body as ArenaProblem).attempts[0]?.source).toBeNull();
  });

  it('limits stored source in the detail response without losing progress or mixing users', async () => {
    const alice = await signIn('1');
    const bob = await signIn('2');
    await ctx.db.execute(sql`insert into problem_attempts
      (user_id, problem_slug, started_at, duration_seconds, outcome, stuck_note, source)
      select ${alice.userId}, 'two-sum', '2026-11-01T00:00:00Z'::timestamptz + n * interval '1 minute',
             1, 'passed', '', 'source ' || n from generate_series(1, 51) n`);
    await store.insert(bob.userId, 'two-sum', attempt('2026-11-13T10:00:00.000Z', { source: 'bob secret' }));
    const response = await http(app)
      .get('/api/arena/problems/two-sum')
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', alice.userId);
    expect(response.status).toBe(200);
    const body = response.body as ArenaProblem;
    expect(body.attempts).toHaveLength(50);
    expect(body.attempts[0]?.source).toBe('source 51');
    expect(body.attempts[49]?.source).toBe('source 2');
    expect(body.progress.attemptCount).toBe(51);
    expect(body.attemptsLimit).toBe(50);
    expect(body.attemptsTruncated).toBe(true);
    expect(response.text).not.toContain('bob secret');
  });

  it('paginates tied timestamps and microseconds without cross-account access', async () => {
    const alice = await signIn('1');
    const bob = await signIn('2');
    await ctx.db.execute(sql`insert into problem_attempts
      (user_id, problem_slug, started_at, created_at, duration_seconds, outcome, stuck_note, source)
      select ${alice.userId}, 'two-sum', '2026-11-01T00:00:00Z'::timestamptz,
        '2026-11-02T00:00:00Z'::timestamptz + (n % 3) * interval '1 microsecond',
        1, 'failed', '', 'code ' || n from generate_series(1, 103) n`);
    const foreign = await store.insert(
      bob.userId,
      'two-sum',
      attempt('2026-11-01T00:00:00.000Z', { source: 'bob secret' }),
    );
    const get = (path: string) => http(app).get(path).set('Cookie', alice.cookie).set('x-devascent-user', alice.userId);
    const first = await get('/api/arena/problems/two-sum');
    const all = [...(first.body as ArenaProblem).attempts];
    expect(all).toHaveLength(50);
    let cursor: string | null = all.at(-1)?.id ?? null;
    for (let i = 0; cursor && i < 10; i++) {
      const page = await get(`/api/arena/problems/two-sum/attempts?limit=17&cursor=${cursor}`);
      expect(page.status).toBe(200);
      expect(page.headers['cache-control']).toBe('private, no-store');
      expect(page.text).not.toContain('bob secret');
      const body = page.body as ProblemAttemptsPage;
      all.push(...body.attempts);
      cursor = body.nextCursor;
    }
    expect(cursor).toBeNull();
    expect(all).toHaveLength(103);
    expect(new Set(all.map((row) => row.id)).size).toBe(103);
    expect((await get(`/api/arena/problems/two-sum/attempts?cursor=${foreign.id}`)).status).toBe(400);
    expect((await get(`/api/arena/problems/lru-cache/attempts?cursor=${all[0]!.id}`)).status).toBe(400);
  });

  it('lists attempts by start time, not by insertion', async () => {
    const user = await newUser('1');
    await store.insert(user.id, 'two-sum', attempt('2026-11-13T10:00:00.000Z'));
    await store.insert(user.id, 'two-sum', attempt('2026-11-12T10:00:00.000Z', { outcome: 'failed' }));
    await store.insert(user.id, 'lru-cache', attempt('2026-11-11T10:00:00.000Z'));
    const starts = (await store.listByProblem(user.id, 'two-sum')).map((r) => r.startedAt.toISOString());
    expect(starts).toEqual(['2026-11-12T10:00:00.000Z', '2026-11-13T10:00:00.000Z']);
    expect((await store.listByUser(user.id)).map((r) => r.problemSlug)).toEqual(['lru-cache', 'two-sum', 'two-sum']);
  });

  it.each([
    ['an unknown outcome', { outcome: 'gave-up' }],
    ['a negative duration', { durationSeconds: -1 }],
    ['a passed attempt with a failed test', { failedTest: 'zeros' }],
  ])('refuses %s in the table itself', async (_, change) => {
    const user = await newUser('1');
    await expect(
      store.insert(user.id, 'two-sum', attempt('2026-11-13T10:00:00.000Z', change as Partial<NewProblemAttempt>)),
    ).rejects.toThrow();
    expect(await store.listByUser(user.id)).toEqual([]);
  });

  it('removes the attempts with the user', async () => {
    const user = await newUser('1');
    await store.insert(user.id, 'two-sum', attempt('2026-11-13T10:00:00.000Z'));
    await ctx.db.delete(users).where(eq(users.id, user.id));
    const [{ count }] = (await ctx.db.select({ count: sql<number>`count(*)::int` }).from(problemAttempts)) as [
      { count: number },
    ];
    expect(count).toBe(0);
  });
});
