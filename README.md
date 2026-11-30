# dev-ascent

DevAscent is a platform designed to help developers prepare for technical interviews through System Design challenges, coding exercises, flashcards, AI-powered mock interviews, and technical English practice. It offers a structured learning experience to improve skills, track progress, and advance careers.

## API client compatibility

Authenticated clients must first call `GET /api/me` with the session cookie to obtain `user.id`. Send that exact ID in the `x-devascent-user` header, together with the session cookie, on subsequent authenticated requests, including logout. `/api/me` permits this initial bootstrap without the header; if the header is supplied, it must match the session. The header is an identity consistency check, not authentication: it does not replace the session cookie.

Legacy clients that send a session cookie but omit the header on protected routes receive `401` and need to reload or upgrade. A mismatched ID also receives `401`; clients must not silently switch identity when another tab changes the shared session cookie. Mutating requests still require `x-devascent-csrf: 1` and must satisfy the origin checks.
