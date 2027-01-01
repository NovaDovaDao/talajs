---
"@talajs/db": patch
---
Requests that one Worker handles at the same time no longer fail or hang. Since 0.22, a request could send the database queries of another one, which Workers refuse: a read failed with error 500, or an order change got no answer and the order stayed locked. Each request now has its own batch loader. The Prisma client stays shared, so the CPU for each request stays low.

**To update:**

- Update all `@talajs` packages together, and remove an override of `@prisma/client` if you have one. `createDb()` now stops with a clear error if the Prisma client does not have the parts that Tala uses.
- If you added an interim change for this fault (a different database URL for each request, or `reuse: false` in `createDb()`), remove it in the same deploy, not before. It is safe with this version, but it costs CPU in each request or for each URL.
- Keep the time limit on your database user (`idle_in_transaction_session_timeout`), if you set one. It frees a lock if a transaction stays open for a different reason.

No migration and no code change are necessary. To go back to the version before, put the interim change back in the same deploy.
