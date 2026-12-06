import type { INestApplication } from '@nestjs/common';
import { afterEach, expect, it } from 'vitest';
import { CSRF_HEADER } from '@devascent/domain';
import { SessionsService } from '../auth/sessions.service';
import { ATTEMPTS_STORE } from '../attempts/attempts.repository';
import { FakeAttemptsStore } from '../test/fake-attempts.repository';
import { createTestApp, http } from '../test/app';

let app: INestApplication;
afterEach(async () => {
  if (app) await app.close();
});

it('sets nosniff on API success and error responses', async () => {
  app = await createTestApp();
  for (const path of ['/api/health', '/api/me', '/api/does-not-exist']) {
    const response = await http(app).get(path);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  }
});

it('applies the default policy to public routes, unknown routes, and parser errors', async () => {
  app = await createTestApp();
  const responses = [
    await http(app).get('/api/auth/github').expect(503),
    await http(app).get('/api/auth/github/callback').expect(302),
    await http(app).get('/api/does-not-exist').expect(404),
    await http(app).post('/api/auth/test-login').set('Content-Type', 'application/json').send('{').expect(400),
  ];
  for (const response of responses) {
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  }
});

it('keeps health cache behavior unchanged without exempting similar paths', async () => {
  app = await createTestApp();
  for (const path of ['/api/health', '/api/health/', '/api/HEALTH']) {
    const response = await http(app).get(path).expect(200);
    expect(response.headers['cache-control']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
  }
  const unknown = await http(app).get('/api/health/extra').expect(404);
  expect(unknown.headers['cache-control']).toBe('private, no-store');
});

it('does not store authenticated profile and draft responses', async () => {
  const account = { id: 'user-a', name: 'Ada', provider: 'github', providerUserId: '123' };
  app = await createTestApp({
    env: { ALLOWED_GITHUB_IDS: '123' },
    overrides: [
      { provide: ATTEMPTS_STORE, useValue: new FakeAttemptsStore() },
      { provide: SessionsService, useValue: { findAccount: () => Promise.resolve(account) } },
    ],
  });
  const me = await http(app).get('/api/me').set('Cookie', 'devascent_session=any');
  expect(me.status).toBe(200);
  expect(me.headers['cache-control']).toBe('private, no-store');
  const created = await http(app)
    .post('/api/attempts')
    .set(CSRF_HEADER, '1')
    .set('Cookie', 'devascent_session=any')
    .set('x-devascent-user', account.id)
    .send({ challengeSlug: 'payment-gateway' });
  expect(created.status).toBe(201);
  expect(created.headers['cache-control']).toBe('private, no-store');
  const body = created.body as { id: string };
  const loaded = await http(app)
    .get(`/api/attempts/${body.id}`)
    .set('Cookie', 'devascent_session=any')
    .set('x-devascent-user', account.id);
  expect(loaded.status).toBe(200);
  expect(loaded.headers['cache-control']).toBe('private, no-store');
});

it('prevents private API responses and errors from being stored', async () => {
  app = await createTestApp();
  for (const path of [
    '/api/me',
    '/api/attempts',
    '/api/attempts/missing',
    '/api/arena/problems/missing',
    '/api/flashcards/due?track=general',
  ]) {
    const response = await http(app).get(path);
    expect(response.headers['cache-control']).toBe('private, no-store');
  }
});
