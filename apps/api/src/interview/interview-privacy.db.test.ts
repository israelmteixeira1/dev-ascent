import type { INestApplication } from '@nestjs/common';
import { CSRF_HEADER } from '@devascent/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { interviewReceipts } from '../db/schema';
import { createTestApp, http } from '../test/app';
import { openTestDb, type TestDb } from '../test/db';
import { testDatabaseUrl } from '../test/db-url';
import { interviewBody } from './interview-test-helpers';
import { InterviewModule } from './interview.module';

describe('interview receipt privacy', () => {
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

  it('does not retain the answer or state snapshot in mutation receipts', async () => {
    const login = await http(app)
      .post('/api/auth/test-login')
      .set(CSRF_HEADER, '1')
      .send({ githubId: '1', name: 'Ada' });
    const cookie = (login.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const me = await http(app).get('/api/me').set('Cookie', cookie);
    const userId = (me.body as { user: { id: string } }).user.id;
    const post = (path: string, key: string, body: object) =>
      http(app)
        .post(path)
        .set(CSRF_HEADER, '1')
        .set('Cookie', cookie)
        .set('x-devascent-user', userId)
        .set('Idempotency-Key', key)
        .send(body);
    const created = await post('/api/interviews', 'create', {});
    const secret = 'private-answer-marker-3293';
    const saved = await post(`/api/interviews/${interviewBody(created.body).id}/responses`, 'save', {
      rowVersion: 1,
      questionId: 'introduction',
      answer: secret,
      evaluation: {
        rubricVersion: 1,
        communication: null,
        problemSolving: null,
        technicalKnowledge: null,
        collaboration: null,
      },
    });
    expect(saved.status).toBe(200);
    const receipts = await ctx.db.select().from(interviewReceipts);
    expect(receipts).toHaveLength(1);
    expect(
      JSON.stringify(receipts, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)),
    ).not.toContain(secret);
    expect(receipts[0]!.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(receipts[0]).not.toHaveProperty('result');
    expect(receipts[0]).not.toHaveProperty('request');
  });
});
