import { createHmac } from 'node:crypto';
import { interviewBody, errorBody } from './interview-test-helpers';
import { sql } from 'drizzle-orm';
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER } from '@devascent/domain';
import { interviewCreationTombstones, interviewReceipts, interviews } from '../db/schema';
import { createTestApp, http } from '../test/app';
import { openTestDb, type TestDb } from '../test/db';
import { testDatabaseUrl } from '../test/db-url';
import { InterviewModule } from './interview.module';

describe('interview creation idempotency', () => {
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
  it('never recreates a deleted interview on a lost-response retry', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const id = (me.body as { user: { id: string } }).user.id;
    const post = () =>
      http(app)
        .post('/api/interviews')
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', id)
        .set('Idempotency-Key', 'lost')
        .send({});
    const created = await post();
    expect(created.status).toBe(201);
    const deleted = await http(app)
      .delete(`/api/interviews/${interviewBody(created.body).id}`)
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie)
      .set('x-devascent-user', id);
    expect(deleted.status).toBe(204);
    expect((await post()).status).toBe(410);
    expect(await ctx.db.select().from(interviews)).toHaveLength(0);
  });
  it('isolates keys across accounts and serializes delete with retries', async () => {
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
    const post = (who: typeof a) =>
      http(app)
        .post('/api/interviews')
        .set(CSRF_HEADER, '1')
        .set('Cookie', who.cookie)
        .set('x-devascent-user', who.id)
        .set('Idempotency-Key', 'same')
        .send({});
    const first = await post(a);
    const second = await post(b);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const del = () =>
      http(app)
        .delete(`/api/interviews/${interviewBody(first.body).id}`)
        .set(CSRF_HEADER, '1')
        .set('Cookie', a.cookie)
        .set('x-devascent-user', a.id);
    const [deleted, retry] = await Promise.all([del(), post(a)]);
    expect(deleted.status).toBe(204);
    expect([201, 410]).toContain(retry.status);
    if (retry.status === 201) expect(interviewBody(retry.body).id).toBe(interviewBody(first.body).id);
    expect((await post(a)).status).toBe(410);
    expect(interviewBody((await post(b)).body).id).toBe(interviewBody(second.body).id);
    expect(await ctx.db.select().from(interviews)).toHaveLength(1);
  });
  it('retains reservations at the cap and rejects only new keys', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const id = (me.body as { user: { id: string } }).user.id;
    const post = (key: string) =>
      http(app)
        .post('/api/interviews')
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', id)
        .set('Idempotency-Key', key)
        .send({});
    const active = await post('active');
    await ctx.db.insert(interviewCreationTombstones).values(
      Array.from({ length: 999 }, (_, i) => ({
        userId: id,
        key: createHmac('sha256', Buffer.from('0123456789abcdef'.repeat(4), 'hex'))
          .update(JSON.stringify(['interview-creation', id, `deleted${i}`]))
          .digest('hex'),
      })),
    );
    expect((await post('new')).status).toBe(409);
    expect((await post('deleted0')).status).toBe(410);
    expect(interviewBody((await post('active')).body).id).toBe(interviewBody(active.body).id);
    expect(await ctx.db.select().from(interviewCreationTombstones)).toHaveLength(999);
    expect(
      (
        await http(app)
          .delete(`/api/interviews/${interviewBody(active.body).id}`)
          .set(CSRF_HEADER, '1')
          .set('Cookie', cookie)
          .set('x-devascent-user', id)
      ).status,
    ).toBe(204);
    expect((await post('active')).status).toBe(410);
    expect(await ctx.db.select().from(interviewCreationTombstones)).toHaveLength(1000);
  });
  it('saves only catalog answers for the owning account with versioned replay', async () => {
    async function login(githubId: string) {
      const login = await http(app)
        .post('/api/auth/test-login')
        .set(CSRF_HEADER, '1')
        .send({ githubId, name: githubId });
      const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
      const me = await http(app).get('/api/me').set('Cookie', cookie);
      return { cookie, id: (me.body as { user: { id: string } }).user.id };
    }
    const a = await login('1');
    const b = await login('2');
    const post = (who: typeof a, path: string, key: string, body: object) =>
      http(app)
        .post(path)
        .set(CSRF_HEADER, '1')
        .set('Cookie', who.cookie)
        .set('x-devascent-user', who.id)
        .set('Idempotency-Key', key)
        .send(body);
    const created = await post(a, '/api/interviews', 'create', {});
    const path = `/api/interviews/${interviewBody(created.body).id}/responses`;
    const evaluation = {
      rubricVersion: 1,
      communication: null,
      problemSolving: null,
      technicalKnowledge: null,
      collaboration: null,
    };
    const body = { rowVersion: 1, questionId: 'introduction', answer: 'private', evaluation };
    expect((await post(b, path, 'save', body)).status).toBe(404);
    expect((await post(a, path, 'unknown', { ...body, questionId: 'invented' })).status).toBe(400);
    const [one, two] = await Promise.all([post(a, path, 'save', body), post(a, path, 'save', body)]);
    expect(one.status).toBe(200);
    expect(two.body).toEqual(one.body);
    expect(interviewBody(one.body).state).toMatchObject({
      rowVersion: 2,
      responses: [{ questionId: 'introduction', answer: 'private' }],
    });
    expect((await post(a, path, 'save', { ...body, answer: 'different' })).status).toBe(409);
    expect((await post(a, path, 'stale', body)).status).toBe(409);
    const later = await post(a, path, 'second', { ...body, rowVersion: 2, answer: 'new answer' });
    expect(later.status).toBe(200);
    const reordered = {
      evaluation: {
        collaboration: null,
        technicalKnowledge: null,
        problemSolving: null,
        communication: null,
        rubricVersion: 1,
      },
      answer: 'private',
      questionId: 'introduction',
      rowVersion: 1,
    };
    const [replay, createReplay] = await Promise.all([
      post(a, path, 'save', reordered),
      post(a, '/api/interviews', 'create', {}),
    ]);
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(later.body);
    expect(createReplay.body).toEqual(later.body);
    expect((await post(b, path, 'save', reordered)).status).toBe(404);

    const getB = await http(app)
      .get(`/api/interviews/${interviewBody(created.body).id}`)
      .set('Cookie', b.cookie)
      .set('x-devascent-user', b.id);
    expect(getB.status).toBe(404);
  });
  it('keeps transitions usable at receipt capacity and bounds the retry window', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const id = (me.body as { user: { id: string } }).user.id;
    const post = (path: string, key: string, body: object) =>
      http(app)
        .post(path)
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', id)
        .set('Idempotency-Key', key)
        .send(body);
    const created = await post('/api/interviews', 'create', {});
    const path = `/api/interviews/${interviewBody(created.body).id}/transition`;
    const first = await post(path, 'first', { action: 'pause', rowVersion: 1 });
    expect(first.status).toBe(200);
    await ctx.db.insert(interviewReceipts).values(
      Array.from({ length: 99 }, (_, n) => ({
        interviewId: interviewBody(created.body).id,
        key: `seed-${n}`,
        digest: '0'.repeat(64),
      })),
    );
    const [resumed, retry] = await Promise.all([
      post(path, 'new', { action: 'resume', rowVersion: 2 }),
      post(path, 'new', { action: 'resume', rowVersion: 2 }),
    ]);
    expect(resumed.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(resumed.body);
    expect((await post(path, 'first', { action: 'pause', rowVersion: 1 })).status).toBe(409);
    const reused = await post(path, 'first', { action: 'pause', rowVersion: 3 });
    expect(reused.status).toBe(200);
    const completed = await post(path, 'done', { action: 'complete', rowVersion: 4 });
    expect(completed.status).toBe(200);
    expect(interviewBody(completed.body).state.status).toBe('completed');
    expect(await ctx.db.select().from(interviewReceipts)).toHaveLength(100);
  });
  it('accepts all five maximum answers and can pause and complete without losing them', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const id = (me.body as { user: { id: string } }).user.id;
    const post = (path: string, key: string, body: object) =>
      http(app)
        .post(path)
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', id)
        .set('Idempotency-Key', key)
        .send(body);
    const created = await post('/api/interviews', 'create', {});
    const base = `/api/interviews/${interviewBody(created.body).id}`;
    const answer = '\u0001'.repeat(20_000);
    const evaluation = {
      rubricVersion: 1,
      communication: null,
      problemSolving: null,
      technicalKnowledge: null,
      collaboration: null,
    };
    for (const [i, questionId] of [
      'introduction',
      'challenge',
      'collaboration',
      'technical-decision',
      'learning',
    ].entries()) {
      const saved = await post(`${base}/responses`, `save-${i}`, { rowVersion: i + 1, questionId, answer, evaluation });
      expect(saved.status).toBe(200);
    }
    expect((await post(`${base}/transition`, 'pause', { action: 'pause', rowVersion: 6 })).status).toBe(200);
    expect((await post(`${base}/transition`, 'resume', { action: 'resume', rowVersion: 7 })).status).toBe(200);
    const completed = await post(`${base}/transition`, 'complete', { action: 'complete', rowVersion: 8 });
    expect(completed.status).toBe(200);
    expect(interviewBody(completed.body).state.responses.map((r) => r.answer)).toEqual(Array(5).fill(answer));
  });
  it('rolls back the state update if receipt insertion fails', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const id = (me.body as { user: { id: string } }).user.id;
    const post = (path: string, key: string, body: object) =>
      http(app)
        .post(path)
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', id)
        .set('Idempotency-Key', key)
        .send(body);
    const created = await post('/api/interviews', 'create', {});
    await ctx.db.insert(interviewReceipts).values(
      Array.from({ length: 100 }, (_, n) => ({
        interviewId: interviewBody(created.body).id,
        key: `seed-${n}`,
        digest: '0'.repeat(64),
      })),
    );
    await ctx.db.execute(
      sql`alter table interview_receipts add constraint test_reject_receipt check (key <> 'forced-failure')`,
    );
    try {
      const failed = await post(`/api/interviews/${interviewBody(created.body).id}/transition`, 'forced-failure', {
        action: 'pause',
        rowVersion: 1,
      });
      expect(failed.status).toBe(500);
      const current = await http(app)
        .get(`/api/interviews/${interviewBody(created.body).id}`)
        .set('Cookie', cookie)
        .set('x-devascent-user', id);
      expect(current.body).toEqual(created.body);
      const retained = await ctx.db.select().from(interviewReceipts);
      expect(retained).toHaveLength(100);
      expect(retained.some((receipt) => receipt.key === 'seed-0')).toBe(true);
    } finally {
      await ctx.db.execute(sql`alter table interview_receipts drop constraint test_reject_receipt`);
    }
  });
  it('serializes competing creations at the owner quota and permits replay', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const userId = (me.body as { user: { id: string } }).user.id;
    const create = (key: string) =>
      http(app)
        .post('/api/interviews')
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', userId)
        .set('Idempotency-Key', key)
        .send({});
    const initial = await create('initial');
    await ctx.db
      .insert(interviews)
      .values(Array.from({ length: 98 }, () => ({ userId, state: interviewBody(initial.body).state })));
    const [a, b] = await Promise.all([create('last-a'), create('last-b')]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(errorBody((a.status === 409 ? a : b).body).error.code).toBe('interview_limit_reached');
    expect((await create('initial')).body).toEqual(initial.body);
  });
  it('deduplicates concurrent retries by account and key', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const id = (me.body as { user: { id: string } }).user.id;
    const create = (durationSeconds: number) =>
      http(app)
        .post('/api/interviews')
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', id)
        .set('Idempotency-Key', 'create-1')
        .send({ durationSeconds });
    const [a, b] = await Promise.all([create(30), create(30)]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body).toEqual(b.body);
    expect((await create(31)).status).toBe(409);
  });
});
