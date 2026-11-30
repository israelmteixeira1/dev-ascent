import type { INestApplication } from '@nestjs/common';
import { afterEach, expect, it, vi } from 'vitest';
import { CSRF_HEADER } from '@devascent/domain';
import { CARD_REVIEWS_STORE } from '../flashcards/card-reviews.repository';
import { createTestApp, http } from '../test/app';
import { FakeCardReviewsStore } from '../test/fake-card-reviews.store';
import { SessionsService } from './sessions.service';

let app: INestApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

it('does not save stale tab notes to a different account after the shared cookie changes', async () => {
  const store = new FakeCardReviewsStore();
  app = await createTestApp({
    env: { AUTH_TEST_LOGIN: 'true' },
    overrides: [
      { provide: CARD_REVIEWS_STORE, useValue: store },
      {
        provide: SessionsService,
        useValue: {
          findAccount: vi.fn((token: string) =>
            Promise.resolve({
              id: token === 'a' ? 'user-a' : 'user-b',
              name: 'User',
              provider: 'test',
              providerUserId: token,
            }),
          ),
        },
      },
    ],
  });
  const me = await http(app).get('/api/me').set('Cookie', 'devascent_session=a');
  const { user } = me.body as { user: { id: string } };
  expect(user.id).toBe('user-a');
  const response = await http(app)
    .put('/api/flashcards/cards/behavioral/ninety-second-pitch/notes')
    .set(CSRF_HEADER, '1')
    .set('Cookie', 'devascent_session=b')
    .set('x-devascent-user', user.id)
    .send({ notes: 'account-a private notes' });
  expect(store.rows).toEqual([]);
  expect(response.status).toBe(401);
});

it('rejects legacy private reads and writes without an expected identity', async () => {
  const store = new FakeCardReviewsStore();
  app = await createTestApp({
    env: { AUTH_TEST_LOGIN: 'true' },
    overrides: [
      { provide: CARD_REVIEWS_STORE, useValue: store },
      {
        provide: SessionsService,
        useValue: {
          findAccount: vi.fn().mockResolvedValue({ id: 'user-b', name: 'B', provider: 'test', providerUserId: 'b' }),
        },
      },
    ],
  });
  const read = await http(app).get('/api/flashcards/decks?track=general').set('Cookie', 'devascent_session=b');
  const write = await http(app)
    .put('/api/flashcards/cards/behavioral/ninety-second-pitch/notes')
    .set(CSRF_HEADER, '1')
    .set('Cookie', 'devascent_session=b')
    .send({ notes: 'private' });
  expect(read.status).toBe(401);
  expect((read.body as { error: { message: string } }).error.message).toMatch(/reload/i);
  expect(write.status).toBe(401);
  expect(store.rows).toEqual([]);
});

it('a delayed logout revokes only its token without overwriting a newer cookie', async () => {
  const sessions = {
    delete: vi.fn().mockResolvedValue(undefined),
    findAccount: vi.fn().mockResolvedValue({ id: 'user-a', name: 'A', provider: 'test', providerUserId: 'a' }),
  };
  app = await createTestApp({
    env: { AUTH_TEST_LOGIN: 'true' },
    overrides: [{ provide: SessionsService, useValue: sessions }],
  });
  const logout = await http(app)
    .post('/api/auth/logout')
    .set(CSRF_HEADER, '1')
    .set('Cookie', 'devascent_session=a')
    .set('x-devascent-user', 'user-a');
  expect(logout.status).toBe(204);
  expect(sessions.delete).toHaveBeenCalledWith('a');
  expect(logout.headers['set-cookie']).toBeUndefined();
});

it('rejects a stale identity before reading private data or logging out the new account', async () => {
  const sessions = {
    findAccount: vi.fn(() => Promise.resolve({ id: 'user-b', name: 'B', provider: 'test', providerUserId: 'b' })),
    delete: vi.fn(),
  };
  app = await createTestApp({
    env: { AUTH_TEST_LOGIN: 'true' },
    overrides: [{ provide: SessionsService, useValue: sessions }],
  });
  const read = await http(app).get('/api/me').set('Cookie', 'devascent_session=b').set('x-devascent-user', 'user-a');
  expect(read.status).toBe(401);
  const logout = await http(app)
    .post('/api/auth/logout')
    .set(CSRF_HEADER, '1')
    .set('Cookie', 'devascent_session=b')
    .set('x-devascent-user', 'user-a');
  expect(logout.status).toBe(401);
  expect(sessions.delete).not.toHaveBeenCalled();
  expect(logout.headers['set-cookie']).toBeUndefined();
});

it('permits bootstrap and matching identity while retaining CSRF protection', async () => {
  const sessions = {
    findAccount: vi.fn(() => Promise.resolve({ id: 'user-a', name: 'A', provider: 'test', providerUserId: 'a' })),
    delete: vi.fn(),
  };
  app = await createTestApp({
    env: { AUTH_TEST_LOGIN: 'true' },
    overrides: [{ provide: SessionsService, useValue: sessions }],
  });
  expect((await http(app).get('/api/me').set('Cookie', 'devascent_session=a')).status).toBe(200);
  expect(
    (await http(app).get('/api/me').set('Cookie', 'devascent_session=a').set('x-devascent-user', 'user-a')).status,
  ).toBe(200);
  const legacyLogout = await http(app)
    .post('/api/auth/logout')
    .set(CSRF_HEADER, '1')
    .set('Cookie', 'devascent_session=a');
  expect(legacyLogout.status).toBe(401);
  expect(sessions.delete).not.toHaveBeenCalled();
  expect(
    (await http(app).post('/api/auth/logout').set('Cookie', 'devascent_session=a').set('x-devascent-user', 'user-a'))
      .status,
  ).toBe(403);
  const logout = await http(app)
    .post('/api/auth/logout')
    .set(CSRF_HEADER, '1')
    .set('Cookie', 'devascent_session=a')
    .set('x-devascent-user', 'user-a');
  expect(logout.status).toBe(204);
  expect(sessions.delete).toHaveBeenCalledWith('a');
});
