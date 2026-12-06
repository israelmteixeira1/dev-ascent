# dev-ascent

DevAscent is a platform designed to help developers prepare for technical interviews through System Design challenges, coding exercises, flashcards, AI-powered mock interviews, and technical English practice. It offers a structured learning experience to improve skills, track progress, and advance careers.

## Judge configuration

The Arena judge defaults to `disabled` in every environment, including when `NODE_ENV` is omitted. To run **trusted code only** on a development machine, explicitly set `JUDGE_MODE=local` in `.env`. Local mode executes Python directly on the host without isolation and is rejected in production. `PYTHON_BIN` optionally selects the interpreter.

Alternatively, explicitly set `JUDGE_MODE=docker` and pre-pull the configured `JUDGE_DOCKER_IMAGE` (default `python:3.12-slim`). Docker failures do not fall back to local execution. Do not treat either mode as safe for untrusted code without independently validating the isolation of your deployment.

## API client compatibility

Authenticated clients must first call `GET /api/me` with the session cookie to obtain `user.id`. Send that exact ID in the `x-devascent-user` header, together with the session cookie, on subsequent authenticated requests, including logout. `/api/me` permits this initial bootstrap without the header; if the header is supplied, it must match the session. The header is an identity consistency check, not authentication: it does not replace the session cookie.

Legacy clients that send a session cookie but omit the header on protected routes receive `401` and need to reload or upgrade. A mismatched ID also receives `401`; clients must not silently switch identity when another tab changes the shared session cookie. Mutating requests still require `x-devascent-csrf: 1` and must satisfy the origin checks.
