# System Design resume

`GET /api/attempts/resume` returns `{ attempt: AttemptSummary | null }` for the authenticated user. It returns only metadata, with `Cache-Control: private, no-store`; it never creates or changes an attempt. The original list endpoint remains unchanged.

The repository filters by owner, draft status and the API's currently bundled challenge slugs in SQL, orders by `updated_at DESC, id DESC`, and limits the result to one. The existing `(user_id, updated_at DESC)` index supports the owner and recency scan. Removed challenges remain stored but are excluded before the limit, so an older available draft can still be resumed. API and web catalogues are bundled from the same content; if deployed versions differ and the web cannot resolve a returned slug, it asks the user to reload the page to update the catalog, without offering a futile retry or a broken link. This endpoint is global, not track-specific.
