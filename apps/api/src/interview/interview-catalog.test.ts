import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { INestApplication } from '@nestjs/common';
import type { InterviewCatalog } from '@devascent/domain';
import { SessionsService } from '../auth/sessions.service';
import { createTestApp, http } from '../test/app';
import { InterviewModule } from './interview.module';

describe('interview questions', () => {
  let app: INestApplication;
  const save = vi.fn(() => Promise.resolve({ ok: true }));
  beforeAll(async () => {
    app = await createTestApp({
      imports: [InterviewModule],
      env: { AUTH_TEST_LOGIN: 'true' },
      overrides: [
        {
          provide: SessionsService,
          useValue: {
            findAccount: () => Promise.resolve({ id: 'user', name: 'User', provider: 'test', providerUserId: '1' }),
          },
        },
        { provide: Symbol.for('INTERVIEW_STORE'), useValue: { save, get: vi.fn() } },
      ],
    });
  });
  afterAll(async () => {
    await app.close();
  });
  it('requires authentication and returns a private versioned catalog instead of resolving :id', async () => {
    const anonymous = await http(app).get('/api/interviews/questions');
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers['cache-control']).toBe('private, no-store');
    const result = await http(app)
      .get('/api/interviews/questions')
      .set('Cookie', 'devascent_session=token')
      .set('x-devascent-user', 'user');
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('private, no-store');
    const body = result.body as InterviewCatalog;
    expect(body.version).toBe(1);
    expect(body.questions.map((q) => q.id)).toEqual([
      'introduction',
      'challenge',
      'collaboration',
      'technical-decision',
      'learning',
    ]);
    expect(body.questions.every((q) => typeof q.prompt === 'string' && q.prompt.length > 30)).toBe(true);
  });
  it('accepts each exposed ID and rejects an unknown ID', async () => {
    const catalog = await http(app)
      .get('/api/interviews/questions')
      .set('Cookie', 'devascent_session=token')
      .set('x-devascent-user', 'user');
    const post = (questionId: string) =>
      http(app)
        .post('/api/interviews/123/responses')
        .set('Cookie', 'devascent_session=token')
        .set('x-devascent-user', 'user')
        .set('x-devascent-csrf', '1')
        .set('Idempotency-Key', questionId)
        .send({
          rowVersion: 1,
          questionId,
          answer: 'answer',
          evaluation: {
            rubricVersion: 1,
            communication: null,
            problemSolving: null,
            technicalKnowledge: null,
            collaboration: null,
          },
        });
    for (const q of (catalog.body as InterviewCatalog).questions) expect((await post(q.id)).status).toBe(200);
    expect((await post('unknown')).status).toBe(400);
  });
});
