import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  CSRF_HEADER,
  emptyGraph,
  resumeDraftResponseSchema,
  type ArchitectureGraph,
  type Attempt,
  type AttemptSummary,
} from '@devascent/domain';
import { UsersService } from '../auth/users.service';
import { createTestApp, http } from '../test/app';
import { openTestDb, type TestDb } from '../test/db';
import { testDatabaseUrl } from '../test/db-url';
import { ATTEMPTS_STORE, type AttemptsStore } from './attempts.repository';

describe('attempts in PostgreSQL (CI)', () => {
  let ctx: TestDb;
  let app: INestApplication;
  let store: AttemptsStore;

  beforeAll(async () => {
    ctx = await openTestDb(testDatabaseUrl());
    app = await createTestApp({ env: { DATABASE_URL: testDatabaseUrl(), AUTH_TEST_LOGIN: 'true' } });
    store = app.get<AttemptsStore>(ATTEMPTS_STORE);
  });

  beforeEach(() => ctx.reset());

  afterAll(async () => {
    await app.close();
    await ctx.close();
  });

  /** Signs a test user in and returns the session cookie and bootstrapped user ID. */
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

  const saveDraft = (cookie: { cookie: string; userId: string }, id: string, body: object) =>
    http(app)
      .put(`/api/attempts/${id}/draft`)
      .set(CSRF_HEADER, '1')
      .set('Cookie', cookie.cookie)
      .set('x-devascent-user', cookie.userId)
      .send(body);

  it('isolates attempts by user', async () => {
    const alice = await signIn('1');
    const bob = await signIn('2');
    const created = await http(app)
      .post('/api/attempts')
      .set(CSRF_HEADER, '1')
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', alice.userId)
      .send({ challengeSlug: 'payment-gateway' });
    const attempt = created.body as Attempt;

    expect(
      (await http(app).get(`/api/attempts/${attempt.id}`).set('Cookie', bob.cookie).set('x-devascent-user', bob.userId))
        .status,
    ).toBe(404);
    const write = await saveDraft(bob, attempt.id, {
      graph: emptyGraph(),
      explanation: 'hijack',
      elapsedSeconds: 1,
      rowVersion: 1,
    });
    expect(write.status).toBe(404);
    const stillAlice = await http(app)
      .get(`/api/attempts/${attempt.id}`)
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', alice.userId);
    expect((stillAlice.body as Attempt).draft.explanation).toBe('');
    expect(
      (await http(app).get('/api/attempts').set('Cookie', bob.cookie).set('x-devascent-user', bob.userId)).body,
    ).toEqual([]);
  });

  it('resumes only the latest eligible owned draft with deterministic ties', async () => {
    const alice = await signIn('1');
    const bob = await signIn('2');
    const a = await store.insert(alice.userId, 'payment-gateway');
    const b = await store.insert(alice.userId, 'payment-gateway');
    const older = await store.insert(alice.userId, 'payment-gateway');
    const removed = await store.insert(alice.userId, 'removed-challenge');
    const submitted = await store.insert(alice.userId, 'payment-gateway');
    const other = await store.insert(bob.userId, 'payment-gateway');
    const [maxId, tie1, tie2] = [a.id, b.id, older.id].sort().reverse();
    await ctx.db.execute(sql`update attempts set updated_at = '2026-01-01' where id = ${maxId}`);
    await ctx.db.execute(sql`update attempts set updated_at = '2026-01-02' where id in (${tie1}, ${tie2})`);
    await ctx.db.execute(
      sql`update attempts set updated_at = '2026-01-03', status = 'submitted' where id = ${submitted.id}`,
    );
    await ctx.db.execute(sql`update attempts set updated_at = '2026-01-04' where id in (${removed.id}, ${other.id})`);
    const get = (u: typeof alice) =>
      http(app).get('/api/attempts/resume').set('Cookie', u.cookie).set('x-devascent-user', u.userId);
    const before = await ctx.db.execute(sql`select * from attempts order by id`);
    const response = await get(alice);
    expect(resumeDraftResponseSchema.safeParse(response.body).success).toBe(true);
    expect((await ctx.db.execute(sql`select * from attempts order by id`)).rows).toEqual(before.rows);
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    const responseAttempt = (response.body as { attempt: AttemptSummary }).attempt;
    expect(responseAttempt.id).toBe(tie1);
    expect(Object.keys(responseAttempt).sort()).toEqual(['challengeSlug', 'createdAt', 'id', 'status', 'updatedAt']);
    expect(((await get(bob)).body as { attempt: AttemptSummary }).attempt.id).toBe(other.id);
    await ctx.db.execute(sql`delete from attempts where user_id = ${bob.userId}`);
    expect((await get(bob)).body).toEqual({ attempt: null });
    const anonymous = await http(app).get('/api/attempts/resume');
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers['cache-control']).toBe('private, no-store');
  });

  it('rejects invalid draft text without changing saved data', async () => {
    const alice = await signIn('1');
    const row = await store.insert(alice.userId, 'payment-gateway');
    const graph = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'a',
          kind: 'service',
          label: 'café 😀',
          position: { x: 0, y: 0 },
          props: { replicas: 1, notes: 'nota 😀' },
        },
      ],
      edges: [],
    };
    const body = { graph, explanation: 'original 😀', elapsedSeconds: 1, rowVersion: 1 };
    expect((await saveDraft(alice, row.id, body)).status).toBe(200);
    for (const value of ['x\0y', 'x\ud800y', 'x\udc00y']) {
      for (const change of [
        { ...body, rowVersion: 2, explanation: value },
        {
          ...body,
          rowVersion: 2,
          graph: { ...graph, nodes: [{ ...graph.nodes[0], props: { replicas: 1, notes: value } }] },
        },
      ])
        expect((await saveDraft(alice, row.id, change)).status).toBe(400);
    }
    const result = await http(app)
      .get(`/api/attempts/${row.id}`)
      .set('Cookie', alice.cookie)
      .set('x-devascent-user', alice.userId);
    expect((result.body as Attempt).draft).toEqual({ graph, explanation: body.explanation, elapsedSeconds: 1 });
    expect((result.body as Attempt).rowVersion).toBe(2);
  });

  it('detects a concurrent save', async () => {
    const user = await app.get(UsersService).upsert({ provider: 'test', providerUserId: '1', displayName: 'Ada' });
    const row = await store.insert(user.id, 'payment-gateway');
    const content = { graph: emptyGraph(), explanation: 'x', elapsedSeconds: 1 };
    const first = await store.updateDraft(user.id, row.id, content, 1);
    const second = await store.updateDraft(user.id, row.id, content, 1);
    expect(first?.rowVersion).toBe(2);
    expect(second).toBeNull();
  });

  it('round-trips the graph exactly', async () => {
    const cookie = await signIn('1');
    const attempt = (
      await http(app)
        .post('/api/attempts')
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie.cookie)
        .set('x-devascent-user', cookie.userId)
        .send({ challengeSlug: 'payment-gateway' })
    ).body as Attempt;
    const graph: ArchitectureGraph = {
      schemaVersion: 1,
      nodes: [
        {
          id: 'z',
          kind: 'zone',
          label: 'PCI zone',
          position: { x: 0, y: 0 },
          size: { width: 200, height: 120 },
          props: { replicas: 1 },
        },
        {
          id: 'v',
          kind: 'token_vault',
          label: 'Vault',
          parentId: 'z',
          position: { x: 20.5, y: 30 },
          props: { replicas: 3, notes: 'Swaps card numbers for tokens.' },
        },
        { id: 's', kind: 'service', label: 'Payments', position: { x: -100, y: 40 }, props: { replicas: 4 } },
        { id: 'q', kind: 'queue', label: 'Events', position: { x: 0, y: 300 }, props: { replicas: 1 } },
      ],
      edges: [
        { id: 'e1', source: 's', target: 'v', kind: 'sync', intent: 'write' },
        { id: 'e2', source: 's', target: 'q', kind: 'async', intent: 'write', label: 'payment events' },
      ],
    };
    expect(
      (await saveDraft(cookie, attempt.id, { graph, explanation: 'Why', elapsedSeconds: 125, rowVersion: 1 })).status,
    ).toBe(200);
    const reloaded = (
      await http(app)
        .get(`/api/attempts/${attempt.id}`)
        .set('Cookie', cookie.cookie)
        .set('x-devascent-user', cookie.userId)
    ).body as Attempt;
    expect(reloaded.draft).toEqual({ graph, explanation: 'Why', elapsedSeconds: 125 });
  });

  it('lists the most recently updated first', async () => {
    const cookie = await signIn('1');
    const create = async () =>
      (
        await http(app)
          .post('/api/attempts')
          .set(CSRF_HEADER, '1')
          .set('Cookie', cookie.cookie)
          .set('x-devascent-user', cookie.userId)
          .send({ challengeSlug: 'payment-gateway' })
      ).body as Attempt;
    const older = await create();
    const newer = await create();
    await saveDraft(cookie, older.id, {
      graph: emptyGraph(),
      explanation: 'touched',
      elapsedSeconds: 1,
      rowVersion: 1,
    });
    const list = (
      await http(app).get('/api/attempts').set('Cookie', cookie.cookie).set('x-devascent-user', cookie.userId)
    ).body as AttemptSummary[];
    expect(list.map((a) => a.id)).toEqual([older.id, newer.id]);
  });
});
