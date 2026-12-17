import type { INestApplication } from '@nestjs/common';
import { CSRF_HEADER, type DueSummary, type FocusState } from '@devascent/domain';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestApp, http } from '../test/app';
import { openTestDb, type TestDb } from '../test/db';
import { testDatabaseUrl } from '../test/db-url';

let app: INestApplication;
let ctx: TestDb;
beforeAll(async () => {
  ctx = await openTestDb(testDatabaseUrl());
  app = await createTestApp({ env: { DATABASE_URL: testDatabaseUrl(), AUTH_TEST_LOGIN: 'true' } });
});
beforeEach(async () => ctx.reset());
afterAll(async () => {
  await app?.close();
  await ctx?.close();
});

async function login(id: string) {
  const login = await http(app).post('/api/auth/test-login').set(CSRF_HEADER, '1').send({ githubId: id, name: id });
  expect(login.status).toBe(204);
  const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
  const me = await http(app).get('/api/me').set('Cookie', cookie);
  return { cookie, id: (me.body as { user: { id: string } }).user.id };
}

it('isolates users and tracks and rejects concurrent stale and ABA writes', async () => {
  const a = await login('1');
  const b = await login('2');
  const get = (u: typeof a, track = 'general') =>
    http(app).get(`/api/focus?track=${track}`).set('Cookie', u.cookie).set('x-devascent-user', u.id);
  const put = (u: typeof a, track: string, focus: string | null, expectedVersion: number) =>
    http(app)
      .put(`/api/focus?track=${track}`)
      .set('Cookie', u.cookie)
      .set('x-devascent-user', u.id)
      .set(CSRF_HEADER, '1')
      .send({ focus, expectedVersion });
  const before = await http(app).get('/api/due?track=general').set('Cookie', a.cookie).set('x-devascent-user', a.id);
  const writes = await Promise.all([put(a, 'general', 'arena', 0), put(a, 'general', 'flashcards', 0)]);
  expect(writes.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(((await get(a)).body as FocusState).version).toBe(1);
  expect((await get(b)).body).toEqual({ focus: null, version: 0 });
  expect((await get(a, 'telnyx-ai-fde')).body).toEqual({ focus: null, version: 0 });
  expect((await put(a, 'telnyx-ai-fde', 'arena', 0)).status).toBe(200);
  expect((await put(a, 'general', null, 1)).body).toEqual({ focus: null, version: 2 });
  expect((await put(a, 'general', 'arena', 0)).status).toBe(409);
  expect((await put(a, 'general', 'arena', 1)).status).toBe(409);
  expect((await put(a, 'general', 'arena', 2)).body).toEqual({ focus: 'arena', version: 3 });
  const race = await Promise.all([put(a, 'general', null, 3), put(a, 'general', 'flashcards', 3)]);
  expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  const after = await http(app).get('/api/due?track=general').set('Cookie', a.cookie).set('x-devascent-user', a.id);
  expect((after.body as DueSummary).flashcards).toEqual((before.body as DueSummary).flashcards);
  expect((after.body as DueSummary).arena).toEqual((before.body as DueSummary).arena);
});

it('validates input and protects cache, CSRF and session identity', async () => {
  const a = await login('1');
  const b = await login('2');
  const request = () => http(app).put('/api/focus?track=general').set('Cookie', a.cookie).set('x-devascent-user', a.id);
  const responses = [
    await http(app).get('/api/focus?track=general'),
    await http(app).get('/api/focus?track=general').set('Cookie', b.cookie).set('x-devascent-user', a.id),
    await request().send({ focus: 'arena', expectedVersion: 0 }),
    await request()
      .set(CSRF_HEADER, '1')
      .set('Origin', 'https://evil.example')
      .send({ focus: 'arena', expectedVersion: 0 }),
    await request().set(CSRF_HEADER, '1').send({ focus: 'arena', expectedVersion: 0, userId: 'other' }),
    await request().set(CSRF_HEADER, '1').send({ focus: 'unknown', expectedVersion: 0 }),
    await request().set(CSRF_HEADER, '1').send({ focus: 'arena', expectedVersion: -1 }),
    await http(app).get('/api/focus?track=unknown').set('Cookie', a.cookie).set('x-devascent-user', a.id),
    await http(app).get('/api/focus?track=general&extra=1').set('Cookie', a.cookie).set('x-devascent-user', a.id),
  ];
  expect(responses.map((r) => r.status)).toEqual([401, 401, 403, 403, 400, 400, 400, 404, 400]);
  for (const response of responses) expect(response.headers['cache-control']).toBe('private, no-store');
  const valid = await request().set(CSRF_HEADER, '1').send({ focus: null, expectedVersion: 0 });
  expect(valid.status).toBe(200);
  expect(valid.headers['cache-control']).toBe('private, no-store');
  expect(valid.body).toEqual({ focus: null, version: 1 });
});
