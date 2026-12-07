import { interviewBody, interviewListBody, errorBody } from './interview-test-helpers';
import { InterviewModule } from './interview.module';
import type { INestApplication } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER } from '@devascent/domain';
import { interviewDigestIdentity, interviewReceipts, interviews } from '../db/schema';
import { createTestApp, http } from '../test/app';
import { openTestDb, type TestDb } from '../test/db';
import { testDatabaseUrl } from '../test/db-url';

describe('interviews in PostgreSQL', () => {
  let ctx: TestDb;
  let app: INestApplication;
  beforeAll(async () => {
    ctx = await openTestDb(testDatabaseUrl());
    app = await createTestApp({
      imports: [InterviewModule],
      env: { DATABASE_URL: testDatabaseUrl(), AUTH_TEST_LOGIN: 'true' },
    });
  });
  beforeEach(() => ctx.reset());
  afterAll(async () => {
    await app.close();
    await ctx.close();
  });
  it('allows independent reads and account writes while another transaction holds the identity', async () => {
    async function login(githubId: string) {
      const response = await http(app)
        .post('/api/auth/test-login')
        .set(CSRF_HEADER, '1')
        .send({ githubId, name: githubId });
      const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
      const me = await http(app).get('/api/me').set('Cookie', cookie);
      return { cookie, id: (me.body as { user: { id: string } }).user.id };
    }
    const a = await login('1');
    const b = await login('2');
    const list = (user: typeof a) =>
      http(app).get('/api/interviews').set('Cookie', user.cookie).set('x-devascent-user', user.id);
    expect((await list(a)).status).toBe(200); // Bind the identity before taking a shared lock.
    let release!: () => void;
    let locked!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select id from interview_digest_identity where id = 1 for share`);
      locked();
      await gate;
    });
    await ready;
    const create = (user: typeof a) =>
      http(app)
        .post('/api/interviews')
        .set(CSRF_HEADER, '1')
        .set('Cookie', user.cookie)
        .set('x-devascent-user', user.id)
        .set('Idempotency-Key', 'parallel')
        .send({});
    const requests = Promise.all([list(a), list(b), create(a), create(b)]);
    try {
      const result = await Promise.race([
        requests,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
      expect(result?.map((r) => r.status)).toEqual([200, 200, 201, 201]);
    } finally {
      release();
      await holder;
      await requests;
    }
  });
  it('rejects a different digest key before a deleted creation can be retried', async () => {
    const other = await createTestApp({
      imports: [InterviewModule],
      env: {
        DATABASE_URL: testDatabaseUrl(),
        AUTH_TEST_LOGIN: 'true',
        INTERVIEW_DIGEST_KEY: 'ab'.repeat(32),
      },
    });
    try {
      const login = await http(app)
        .post('/api/auth/test-login')
        .set(CSRF_HEADER, '1')
        .send({ githubId: '1', name: 'Ada' });
      const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
      const me = await http(app).get('/api/me').set('Cookie', cookie);
      const id = (me.body as { user: { id: string } }).user.id;
      const create = (instance: INestApplication) =>
        http(instance)
          .post('/api/interviews')
          .set(CSRF_HEADER, '1')
          .set('Cookie', cookie)
          .set('x-devascent-user', id)
          .set('Idempotency-Key', 'create')
          .send({});
      const created = await create(app);
      expect(created.status).toBe(201);
      const path = `/api/interviews/${interviewBody(created.body).id}`;
      expect((await http(other).get(path).set('Cookie', cookie).set('x-devascent-user', id)).status).toBe(503);
      expect((await http(other).get('/api/interviews').set('Cookie', cookie).set('x-devascent-user', id)).status).toBe(
        503,
      );
      expect(
        (await http(other).delete(path).set(CSRF_HEADER, '1').set('Cookie', cookie).set('x-devascent-user', id)).status,
      ).toBe(503);
      expect(
        (
          await http(other)
            .post(`${path}/transition`)
            .set(CSRF_HEADER, '1')
            .set('Cookie', cookie)
            .set('x-devascent-user', id)
            .set('Idempotency-Key', 'pause')
            .send({ action: 'pause', rowVersion: 1 })
        ).status,
      ).toBe(503);
      expect(
        (
          await http(app)
            .delete(`/api/interviews/${interviewBody(created.body).id}`)
            .set(CSRF_HEADER, '1')
            .set('Cookie', cookie)
            .set('x-devascent-user', id)
        ).status,
      ).toBe(204);
      expect((await create(other)).status).toBe(503);
      expect((await create(app)).status).toBe(410);
      const [identity] = await ctx.db.select().from(interviewDigestIdentity);
      try {
        await ctx.db.update(interviewDigestIdentity).set({ fingerprint: null });
        expect((await create(app)).status).toBe(503);
        expect((await create(other)).status).toBe(503);
      } finally {
        await ctx.db.update(interviewDigestIdentity).set({ fingerprint: identity!.fingerprint });
      }
    } finally {
      await other.close();
    }
  });
  it('serializes competing keys on initialization and rejects a missing identity', async () => {
    const [saved] = await ctx.db.select().from(interviewDigestIdentity);
    const other = await createTestApp({
      imports: [InterviewModule],
      env: {
        DATABASE_URL: testDatabaseUrl(),
        AUTH_TEST_LOGIN: 'true',
        INTERVIEW_DIGEST_KEY: 'ab'.repeat(32),
      },
    });
    try {
      await ctx.db.update(interviewDigestIdentity).set({ fingerprint: null });
      const login = await http(app)
        .post('/api/auth/test-login')
        .set(CSRF_HEADER, '1')
        .send({ githubId: '1', name: 'Ada' });
      const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
      const me = await http(app).get('/api/me').set('Cookie', cookie);
      const id = (me.body as { user: { id: string } }).user.id;
      const create = (instance: INestApplication) =>
        http(instance)
          .post('/api/interviews')
          .set(CSRF_HEADER, '1')
          .set('Cookie', cookie)
          .set('x-devascent-user', id)
          .set('Idempotency-Key', 'race')
          .send({});
      const results = await Promise.all([create(app), create(other)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 503]);
      await ctx.db.delete(interviewDigestIdentity);
      expect((await create(app)).status).toBe(503);
      expect((await create(other)).status).toBe(503);
    } finally {
      await ctx.db.delete(interviewDigestIdentity);
      await ctx.db.insert(interviewDigestIdentity).values({ id: 1, fingerprint: saved!.fingerprint });
      await other.close();
    }
  });
  it('returns only the authenticated owner’s interviews and hides another owner’s id', async () => {
    async function login(githubId: string) {
      const response = await http(app)
        .post('/api/auth/test-login')
        .set(CSRF_HEADER, '1')
        .send({ githubId, name: githubId });
      const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
      const me = await http(app).get('/api/me').set('Cookie', cookie);
      return { cookie, id: (me.body as { user: { id: string } }).user.id };
    }
    const a = await login('1');
    const b = await login('2');
    const created = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set(CSRF_HEADER, '1')
      .set('Cookie', a.cookie)
      .set('x-devascent-user', a.id)
      .send({});
    expect(created.status).toBe(201);
    const get = (user: typeof a, path: string) =>
      http(app).get(path).set('Cookie', user.cookie).set('x-devascent-user', user.id);
    const own = await get(a, `/api/interviews/${interviewBody(created.body).id}`);
    expect(own.status).toBe(200);
    expect(own.body).toEqual(created.body);
    expect(own.headers['cache-control']).toContain('no-store');
    expect((await get(b, `/api/interviews/${interviewBody(created.body).id}`)).status).toBe(404);
    const listA = await get(a, '/api/interviews');
    const listB = await get(b, '/api/interviews');
    expect(listA.status).toBe(200);
    expect(listA.body).toEqual([created.body]);
    expect(listB.body).toEqual([]);
    expect(listA.headers['cache-control']).toContain('no-store');
    expect((await http(app).get('/api/interviews')).status).toBe(401);
  });

  it('deletes only the owner interview and cascades its receipts', async () => {
    async function login(githubId: string) {
      const response = await http(app)
        .post('/api/auth/test-login')
        .set(CSRF_HEADER, '1')
        .send({ githubId, name: githubId });
      const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
      const me = await http(app).get('/api/me').set('Cookie', cookie);
      return { cookie, id: (me.body as { user: { id: string } }).user.id };
    }
    const a = await login('1');
    const b = await login('2');
    const create = (user: typeof a) =>
      http(app)
        .post('/api/interviews')
        .set(CSRF_HEADER, '1')
        .set('Cookie', user.cookie)
        .set('x-devascent-user', user.id)
        .set('Idempotency-Key', 'create')
        .send({});
    const one = await create(a);
    const two = await create(b);
    const path = `/api/interviews/${interviewBody(one.body).id}`;
    const otherPath = `/api/interviews/${interviewBody(two.body).id}`;
    const pause = (user: typeof a, p: string) =>
      http(app)
        .post(`${p}/transition`)
        .set(CSRF_HEADER, '1')
        .set('Cookie', user.cookie)
        .set('x-devascent-user', user.id)
        .set('Idempotency-Key', 'pause')
        .send({ action: 'pause', rowVersion: 1 });
    expect((await pause(a, path)).status).toBe(200);
    expect((await pause(b, otherPath)).status).toBe(200);
    const del = (user: typeof a) =>
      http(app).delete(path).set(CSRF_HEADER, '1').set('Cookie', user.cookie).set('x-devascent-user', user.id);
    expect((await http(app).delete(path).set(CSRF_HEADER, '1')).status).toBe(401);
    expect((await del(b)).status).toBe(404);
    expect((await del(a)).status).toBe(204);
    expect((await del(a)).status).toBe(404);
    expect((await http(app).get(otherPath).set('Cookie', b.cookie).set('x-devascent-user', b.id)).status).toBe(200);
    const receipts = await ctx.db.select().from(interviewReceipts);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]!.interviewId).toBe(interviewBody(two.body).id);
    expect((await create(a)).status).toBe(410);
  });

  it('paginates history without dropping rows', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const userId = (me.body as { user: { id: string } }).user.id;
    const created = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', userId)
      .send({});
    await ctx.db
      .insert(interviews)
      .values(Array.from({ length: 51 }, () => ({ userId, state: interviewBody(created.body).state })));
    const get = (url: string) => http(app).get(url).set('Cookie', cookie).set('x-devascent-user', userId);
    const first = await get('/api/interviews');
    expect(first.body).toHaveLength(50);
    const lastId = interviewListBody(first.body).at(-1)!.id;
    const second = await get(`/api/interviews?after=${lastId}`);
    expect(second.body).toHaveLength(2);
    expect(
      new Set([...interviewListBody(first.body), ...interviewListBody(second.body)].map((r: { id: string }) => r.id))
        .size,
    ).toBe(52);
    expect((await get('/api/interviews?after=bad')).status).toBe(400);
  });

  it('returns a conflict if the stored clock is ahead of the server', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const id = (me.body as { user: { id: string } }).user.id;
    const created = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', id)
      .send({});
    await ctx.db
      .update(interviews)
      .set({ state: { ...interviewBody(created.body).state, updatedAt: '2999-01-01T00:00:00.000Z' } })
      .where(eq(interviews.id, interviewBody(created.body).id));
    const response = await http(app)
      .post(`/api/interviews/${interviewBody(created.body).id}/transition`)
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', id)
      .set('Idempotency-Key', 'clock')
      .send({ action: 'pause', rowVersion: 1 });
    expect(response.status).toBe(409);
    expect(errorBody(response.body).error.message).toBe('The interview clock is ahead of the server. Try again later.');
  });

  it('deduplicates concurrent retries of a transition', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const userId = (me.body as { user: { id: string } }).user.id;
    const created = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', userId)
      .send({});
    const command = () =>
      http(app)
        .post(`/api/interviews/${interviewBody(created.body).id}/transition`)
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', userId)
        .set('Idempotency-Key', 'pause-1')
        .send({ action: 'pause', rowVersion: 1 });
    const [a, b] = await Promise.all([command(), command()]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body).toEqual(b.body);
    expect(interviewBody(a.body).state).toMatchObject({ status: 'paused', rowVersion: 2 });
    const reused = await http(app)
      .post(`/api/interviews/${interviewBody(created.body).id}/transition`)
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', userId)
      .set('Idempotency-Key', 'pause-1')
      .send({ action: 'complete', rowVersion: 1 });
    expect(reused.status).toBe(409);
    expect(errorBody(reused.body).error.message).toBe('Idempotency key already used for a different request.');
    const stale = await http(app)
      .post(`/api/interviews/${interviewBody(created.body).id}/transition`)
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', userId)
      .set('Idempotency-Key', 'stale')
      .send({ action: 'complete', rowVersion: 1 });
    expect(stale.status).toBe(409);
    expect(errorBody(stale.body).error.message).toBe('Interview version conflict.');
  });

  it('persists creation with a server timestamp for the authenticated owner', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    expect(login.status).toBe(204);
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const userId = (me.body as { user: { id: string } }).user.id;
    const before = Date.now();
    const response = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', userId)
      .send({ durationSeconds: 30 });
    expect(response.status).toBe(201);
    const [row] = await ctx.db
      .select()
      .from(interviews)
      .where(eq(interviews.id, interviewBody(response.body).id));
    expect(row?.userId).toBe(userId);
    expect(row?.state).toEqual(interviewBody(response.body).state);
    expect(Date.parse(row!.state.startedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(row!.state.startedAt)).toBeLessThanOrEqual(Date.now());
  });
});
