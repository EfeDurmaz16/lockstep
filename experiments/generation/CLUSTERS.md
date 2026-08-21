# K12.5 conformance failure clusters

Recorded before any fix. Source: `lockstep check` on the 25 named M3C misses (`experiments/generation/results.k12.5-diagnose.json`). First failing claim and its first error line only.

Both bands, 25 specs. Claim 1 failed on 24. Claim 4 failed on nasa-apod. Algolia never reached check (Python import).

## Counts (before)

| Cluster | n | First error |
| --- | ---: | --- |
| A. get-from-list capture misses, so the get step has no path arg | 11 | `missing path param <name>` |
| B. missing-* always sends a UUID, reference returns 400 when that value fails the path schema | 6 | `status: expected 404, observed 400` |
| C. missing-* expected 404, reference returned 401 | 3 | `status: expected 404, observed 401` |
| D. Python resource namespace is not callable | 1 | `'types.SimpleNamespace' object is not callable` |
| E. Python import NameError | 1 | `name 'highlightResultArray' is not defined` |
| F. reference example / IR type mismatch | 2 | `expected string, observed array` or `observed object` |
| G. documented example JSON mismatch | 1 | claim 4: output did not match documented JSON |

11 + 6 + 3 + 1 + 1 + 2 + 1 = 25.

B and C shared one root once we looked: `firstError` picked the first listed 4xx for a missing record, so a spec that listed 400 or 401 before 404 failed the missing-* scenario.

## Rows (before)

| Spec | Band | Ops | First claim | Cluster | Error |
| --- | --- | ---: | --- | --- | --- |
| apis-guru | le30 | 7 | 1 | A | missing path param api |
| onepassword-connect | le30 | 15 | 1 | A | missing path param itemUuid |
| discourse | mid | 93 | 1 | A | missing path param id |
| noaa-weather | mid | 69 | 1 | A | missing path param timeOfDay |
| wikipedia-rest | mid | 49 | 1 | A | missing path param title |
| tvmaze | mid | 42 | 1 | A | missing path param episode_id |
| deepgram | mid | 50 | 1 | A | missing path param project_id |
| httpbin | mid | 73 | 1 | A | missing path param anything |
| replicate | mid | 36 | 1 | A | missing path param model_name |
| beehiiv | mid | 95 | 1 | A | missing path param publicationId |
| attio | mid | 79 | 1 | A | missing path param identifier |
| petstore-expanded | le30 | 19 | 1 | B | missing-user: expected 404, observed 400 |
| petstore3 | le30 | 19 | 1 | B | missing-user: expected 404, observed 400 |
| petstore | le30 | 20 | 1 | B | missing-store: expected 404, observed 400 |
| assemblyai | le30 | 10 | 1 | B | missing-transcript: expected 404, observed 400 |
| webflow | mid | 81 | 1 | B | missing-user: expected 404, observed 400 |
| notion | mid | 49 | 1 | B | missing-user: expected 404, observed 400 |
| n8n | mid | 98 | 1 | C | missing-credential: expected 404, observed 401 |
| paypal | le30 | 9 | 1 | C | missing-order: expected 404, observed 401 |
| kit | mid | 73 | 1 | C | missing-broadcast: expected 404, observed 401 |
| coingecko | mid | 61 | 1 | D | SimpleNamespace is not callable |
| algolia-search | mid | 78 | 1 | E | NameError: highlightResultArray |
| met-norway | le30 | 12 | 1 | F | list data: expected string, observed array |
| postmark | mid | 43 | 1 | F | ApiTokens[0]: expected string, observed object |
| nasa-apod | le30 | 1 | 4 | G | documented JSON did not match |

## After the fixes

M3C moved from 15/24 and 7/23 to 22/24 and 18/23. A 100-plus sample of the first 10 corpus specs over 100 operations is 7/10. 41 specs over 100 were not in that sample.

| Cluster | What landed |
| --- | --- |
| A | Capture uses the real list items path and the get path field. Missing-* requires one path param. Lifecycle fills the rest. Undeclared `{param}` segments become IR path params. |
| B+C | A missing record returns 404 when the spec lists 404, not the first 4xx. |
| D | Python pick only calls a callable. A resource namespace that shares an operation id is skipped. |
| E | Module-level Python aliases quote named refs so cyclic unions import on 3.9. |
| F | List items keep the schema type. A string item stays a string. A scalar list success stays a scalar. |
| G | Claim 4 `lastJson` accepts a JSON string, not only `{` / `[`. nasa-apod still mismatches. |

## Remaining (named)

| Spec | Band | First claim | Named cause |
| --- | --- | --- | --- |
| nasa-apod | le30 | 4 | documented JSON does not match the live example |
| assemblyai | le30 | 1 | list transcript items missing required fields |
| deepgram | mid | 1 | missing path param project_id |
| beehiiv | mid | 1 | missing path param publicationId |
| notion | mid | 1 | pagination expected 5 items, observed 0 |
| noaa-weather | mid | 1 | async Python 401 on list/get |
| attio | mid | 1 | Python path encodes an object (`{'workspace_id': ...}`) |
| digitalocean / digitalocean-split | gt100 sample | 1 | Python path encoding: expected `%3Cupload_url%3E`, observed `<upload_url>` |
| gitea | gt100 sample | 1 | Python import SyntaxError: EOL while scanning string literal |
