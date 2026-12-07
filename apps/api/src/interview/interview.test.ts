import { interviewBody } from './interview-test-helpers';
import { InterviewModule } from './interview.module';
import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER, createInterview } from '@devascent/domain';
import { SessionsService } from '../auth/sessions.service';
import { createTestApp, http } from '../test/app';

const account = { id: 'user-a', name: 'Ada', provider: 'github', providerUserId: '123' };

describe('guided interview API', () => {
  let app: INestApplication;
  afterEach(async () => {
    if (app) await app.close();
  });

  it('fails closed when the receipt digest key is absent', async () => {
    await expect(createTestApp({ imports: [InterviewModule], env: { INTERVIEW_DIGEST_KEY: '' } })).rejects.toThrow(
      'INTERVIEW_DIGEST_KEY is required for InterviewModule',
    );
  });

  it('creates a server-timed interview for the authenticated owner', async () => {
    let saved: unknown;
    app = await createTestApp({
      imports: [InterviewModule],
      env: { ALLOWED_GITHUB_IDS: '123' },
      overrides: [
        {
          provide: Symbol.for('INTERVIEW_STORE'),
          useValue: {
            insert: (userId: string, _key: string, input: { durationSeconds?: number | null }) => {
              const state = createInterview(input, new Date().toISOString());
              saved = { userId, state };
              return Promise.resolve({ id: 'one', state });
            },
          },
        },
        { provide: SessionsService, useValue: { findAccount: () => Promise.resolve(account) } },
      ],
    });
    const before = Date.now();
    const response = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set(CSRF_HEADER, '1')
      .set('Cookie', 'devascent_session=any')
      .set('x-devascent-user', account.id)
      .send({ durationSeconds: 30 });
    expect(response.status).toBe(201);
    expect(interviewBody(response.body).state).toMatchObject({ status: 'active', rowVersion: 1, durationSeconds: 30 });
    expect(Date.parse(interviewBody(response.body).state.startedAt)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(interviewBody(response.body).state.startedAt)).toBeLessThanOrEqual(Date.now());
    expect(saved).toEqual({ userId: account.id, state: interviewBody(response.body).state });
    expect(response.headers['cache-control']).toContain('no-store');
  });

  it('protects interview routes with session, identity, CSRF, and no-store', async () => {
    app = await createTestApp({
      imports: [InterviewModule],
      env: { ALLOWED_GITHUB_IDS: '123' },
      overrides: [{ provide: SessionsService, useValue: { findAccount: () => Promise.resolve(account) } }],
    });
    const unauthenticated = await http(app).get('/api/interviews');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers['cache-control']).toContain('no-store');
    const wrongIdentity = await http(app)
      .get('/api/interviews')
      .set('Cookie', 'devascent_session=any')
      .set('x-devascent-user', 'user-b');
    expect(wrongIdentity.status).toBe(401);
    const missingCsrf = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set('Cookie', 'devascent_session=any')
      .set('x-devascent-user', account.id)
      .send({});
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.headers['cache-control']).toContain('no-store');
    const crossSite = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set('Cookie', 'devascent_session=any')
      .set('x-devascent-user', account.id)
      .set(CSRF_HEADER, '1')
      .set('Origin', 'https://evil.example')
      .send({});
    expect(crossSite.status).toBe(403);
  });

  it('rejects a client-provided timestamp', async () => {
    app = await createTestApp({
      imports: [InterviewModule],
      env: { ALLOWED_GITHUB_IDS: '123' },
      overrides: [{ provide: SessionsService, useValue: { findAccount: () => Promise.resolve(account) } }],
    });
    const response = await http(app)
      .post('/api/interviews')
      .set('Idempotency-Key', 'create')
      .set(CSRF_HEADER, '1')
      .set('Cookie', 'devascent_session=any')
      .set('x-devascent-user', account.id)
      .send({ durationSeconds: 30, startedAt: '2000-01-01T00:00:00Z' });
    expect(response.status).toBe(400);
  });
});
