import type { INestApplication } from '@nestjs/common';
import { afterEach, expect, it } from 'vitest';
import { SessionsService } from '../auth/sessions.service';
import { createTestApp, http } from '../test/app';

let app: INestApplication;
afterEach(async () => {
  if (app) await app.close();
});
const account = { id: 'user-a', name: 'Ada', provider: 'github', providerUserId: '123' };
const options = {
  overrides: [{ provide: SessionsService, useValue: { findAccount: () => Promise.resolve(account) } }],
};

it('reports capability privately and does not register disabled routes', async () => {
  app = await createTestApp({ ...options, env: { ALLOWED_GITHUB_IDS: '123', INTERVIEW_DIGEST_KEY: '' } });
  expect((await http(app).get('/api/capabilities')).status).toBe(401);
  const auth = { Cookie: 'devascent_session=any', 'x-devascent-user': account.id };
  const caps = await http(app).get('/api/capabilities').set(auth);
  expect(caps.body).toEqual({ interviews: false });
  expect(caps.headers['cache-control']).toContain('no-store');
  expect((await http(app).get('/api/interviews/questions').set(auth)).status).toBe(404);
});

it('registers guarded routes only when enabled', async () => {
  app = await createTestApp({ ...options, env: { ALLOWED_GITHUB_IDS: '123', INTERVIEW_ENABLED: 'true' } });
  const auth = { Cookie: 'devascent_session=any', 'x-devascent-user': account.id };
  expect((await http(app).get('/api/capabilities').set(auth)).body).toEqual({ interviews: true });
  expect((await http(app).get('/api/interviews/questions')).status).toBe(401);
  const response = await http(app).get('/api/interviews/questions').set(auth);
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toContain('no-store');
  expect((await http(app).post('/api/interviews').set(auth).send({})).status).toBe(403);
});
