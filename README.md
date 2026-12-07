# dev-ascent

DevAscent is a platform designed to help developers prepare for technical interviews through System Design challenges, coding exercises, flashcards, AI-powered mock interviews, and technical English practice. It offers a structured learning experience to improve skills, track progress, and advance careers.

## Judge configuration

The Arena judge defaults to `disabled` in every environment, including when `NODE_ENV` is omitted. To run **trusted code only** on a development machine, explicitly set `JUDGE_MODE=local` in `.env`. Local mode executes Python directly on the host without isolation and is rejected in production. `PYTHON_BIN` optionally selects the interpreter.

`JUDGE_MODE=docker` is accepted for configuration compatibility but execution is blocked, including in production; it never falls back to local execution. Docker isolation, resource limits and cleanup have not been validated in this deployment. The existing harness runs multiple cases alongside submitted code, so future inputs and the reporting protocol can be inspected or interfered with. Before enabling untrusted submissions, redesign around a trusted external controller and disposable per-case isolation, then validate the actual runtime and cleanup in an isolated environment. Do not expose local mode to third parties.

Arena attempt outcomes are submitted by the client, not certified by the server. Manual and judge-derived outcomes are indistinguishable after saving, and may affect review progress. The current judge report is not a cryptographic proof or certificate.

### Docker runner tests

Local API tests skip the container integration cases when `docker info` fails; a passing suite with skipped cases does not validate Docker. A CI job explicitly intended to test Docker must run the full file without test-name filters and require the daemon:

```sh
REQUIRE_DOCKER_TESTS=1 pnpm --filter @devascent/api exec vitest run src/arena/judge/docker.test.ts
```

The job fails if the Docker CLI or daemon is unavailable, or if the image pull or integration cases fail. Leave `REQUIRE_DOCKER_TESTS` unset for optional local runs; any value other than `1` is rejected. These checks exercise the lower-level runner, not the disabled service, and passing them does not establish safety for hostile code.

## API client compatibility

### Guided interviews (opt-in)

`INTERVIEW_ENABLED` defaults to `false` and accepts only `true` or `false`. When enabled, set `INTERVIEW_DIGEST_KEY` to a securely generated random 32-byte key encoded as 64 hex characters. Generate it in a secure environment (for example `openssl rand -hex 32`), store it directly in your secret manager, and never commit, paste, log or share it. Keep the same key across restarts, replicas and consistent database restores. Apply the database migrations to a verified backup before enabling; independently review the interview feature and migration history before production. Existing pre-review test databases using revised unpublished migrations must be recreated, not upgraded in place.

For a local test, use a disposable migrated database, set the flag and secret through your local secret mechanism, start the API and web app, sign in, and open Interviews. Do not put a real secret in `.env.example`. The authenticated, private `GET /api/capabilities` returns `{ "interviews": true | false }`; the web client fails closed if capability discovery fails. Older clients may ignore this endpoint. Disabling the flag unregisters interview routes without deleting data.

Rotation is not supported while preserving idempotency: retain and back up the original key securely. A mismatched key causes interview operations to fail closed. Destructive reset and recovery instructions, including the risk of recreating previously deleted interviews, are in [the interview API documentation](apps/api/src/interview/README.md). Each account is capped at 100 active interviews and 1,000 active interviews plus permanent deleted-creation markers; reaching the latter blocks new creations. Mutation receipts are limited to the most recent 100 per interview. Backups have separate retention requirements.

Authenticated clients must first call `GET /api/me` with the session cookie to obtain `user.id`. Send that exact ID in the `x-devascent-user` header, together with the session cookie, on subsequent authenticated requests, including logout. `/api/me` permits this initial bootstrap without the header; if the header is supplied, it must match the session. The header is an identity consistency check, not authentication: it does not replace the session cookie.

Legacy clients that send a session cookie but omit the header on protected routes receive `401` and need to reload or upgrade. A mismatched ID also receives `401`; clients must not silently switch identity when another tab changes the shared session cookie. Mutating requests still require `x-devascent-csrf: 1` and must satisfy the origin checks.
