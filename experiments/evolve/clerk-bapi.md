# Clerk Backend API 2024-10-01 → 2026-05-12

Predicted `lockstep diff` on the published OpenAPI files. Not a customer. Not observed against Clerk HTTP.

Specs fetched 2026-08-20 from [clerk/openapi-specs](https://github.com/clerk/openapi-specs):

- `bapi/2024-10-01.yml` 219 operations, 39 resources, 138 schemas
- `bapi/2026-05-12.yml` 249 operations

| Kind | Count |
| --- | --- |
| breaking | 39 |
| warning | 22 |
| safe | 40 |

| Category | Count |
| --- | --- |
| added-operation | 31 |
| removed-operation | 1 |
| path-change | 3 |
| field-removed | 18 |
| field-added | 6 |
| required-added | 8 |
| required-removed | 20 |
| nullable | 11 |
| enum-added | 3 |

Confirmed removals / renames:

- `POST /sessions/{session_id}/verify` (`VerifySession`) is gone
- commerce list/cancel operations move onto `/billing/*` paths (same operationIds, new paths)

Polar 2026-04 vs 2026-10 is not this: those files had the same 186 operations. This pair actually differs.

Observed impact is not run. Clerk Backend needs a secret. The reference server is not Clerk.

Command:

```
lockstep diff experiments/corpus/snapshots/clerk-bapi-2024-10-01.yml experiments/corpus/snapshots/clerk-bapi-2026-05-12.yml
```
