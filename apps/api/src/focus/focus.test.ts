import type { INestApplication } from '@nestjs/common';
import { CSRF_HEADER } from '@devascent/domain';
import { afterEach, expect, it } from 'vitest';
import { createTestApp, http } from '../test/app';
import { SessionsService } from '../auth/sessions.service';
import { FOCUS_STORE } from './focus.module';
import { FakeFocusStore } from '../test/fake-focus.store';

let app: INestApplication;
afterEach(async () => {
  await app?.close();
});

it('reports a concurrent focus update as a sanitized conflict', async () => {
  app = await createTestApp({
    env: { AUTH_TEST_LOGIN: 'true' },
    overrides: [
      { provide: FOCUS_STORE, useValue: new FakeFocusStore() },
      {
        provide: SessionsService,
        useValue: {
          findAccount: () => Promise.resolve({ id: 'user-a', name: 'A', provider: 'test', providerUserId: 'a' }),
        },
      },
    ],
  });
  const update = (focus: string) =>
    http(app)
      .put('/api/focus?track=general')
      .set(CSRF_HEADER, '1')
      .set('Cookie', 'devascent_session=a')
      .set('x-devascent-user', 'user-a')
      .send({ focus, expectedVersion: 0 });
  const responses = await Promise.all([update('arena'), update('flashcards')]);
  expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  expect(responses.find((response) => response.status === 409)!.body).toEqual({
    error: { code: 'conflict', message: 'The request conflicts with the current state.' },
  });
});

it('returns empty focus and version for a new user and track', async () => {
  app = await createTestApp({
    env: { AUTH_TEST_LOGIN: 'true' },
    overrides: [
      { provide: FOCUS_STORE, useValue: new FakeFocusStore() },
      {
        provide: SessionsService,
        useValue: {
          findAccount: () => Promise.resolve({ id: 'user-a', name: 'A', provider: 'test', providerUserId: 'a' }),
        },
      },
    ],
  });
  const res = await http(app)
    .get('/api/focus?track=general')
    .set('Cookie', 'devascent_session=a')
    .set('x-devascent-user', 'user-a');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ focus: null, version: 0 });
});
