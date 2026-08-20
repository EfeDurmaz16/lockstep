# HTTP oracle normalization

Rules live in `src/normalize.ts` as `NORMALIZE_RULES`. Each audit folder copies them to `normalization.md`.

We do not fail on Accept `*/*` vs `application/json`.
We do fail on null vs string, renamed fields, status 200 vs 204, missing authorization, and wrong paths that change status.
