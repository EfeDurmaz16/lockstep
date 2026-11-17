# adapt v2 fixtures

| Fixture | Source | Why it is here |
| --- | --- | --- |
| `resend-npm/` | resend 6.38.1 from npm (MIT, `LICENSE` kept), `dist/index.mjs` and `dist/index.d.mts` as published | The SDK the cold-start and published-SDK audits graded on 2026-11-17: v1 adapt called 35 present operations missing and labeled wrong routes high |
| `resend-trimmed.yaml` | resend/resend-openapi 1.5.1, trimmed to paths, verbs, ids and parameters | 142 operations, same as the full spec |
| `notes.yaml`, `notes-js/` | input-breadth audit fixtures (Notes API, plain CommonJS SDK) | v1 refused plain JS; the SDK sends PUT where the spec says PATCH |
| `notes-py/notes_client.py` | written for this test | a flat Python client with all 7 Notes operations; v1 mapped 0 of 7 |
| `misc-js/`, `misc.yaml` | written for this test | a route match with no shared word, a name-only fallback, and a method whose name fits a route it does not send |
| `helpers/` | trimmed from resend npm and PyPI | the path shapes the route reader missed |

Wire truth for resend npm is in `experiments/adapt-v2/resend-npm-6.38.1.truth.json`.
- `jikanpy/`: jikanpy 4.3.2 from PyPI (MIT, LICENSE kept), trimmed to five endpoints with docstrings removed. Every public method builds its URL in `utils` and sends through `_get` and `_request`, so no route is readable.
