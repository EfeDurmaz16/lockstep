# adapt v2 fixtures

| Fixture | Source | Why it is here |
| --- | --- | --- |
| `resend-npm/` | resend 6.38.1 from npm (MIT, `LICENSE` kept), `dist/index.mjs` and `dist/index.d.mts` as published | The SDK the cold-start and published-SDK audits graded on 2026-11-17: v1 adapt called 35 present operations missing and labeled wrong routes high |
| `resend-trimmed.yaml` | resend/resend-openapi 1.5.1, trimmed to paths, verbs, ids and parameters | 142 operations, same as the full spec |
| `notes.yaml`, `notes-js/` | input-breadth audit fixtures (Notes API, plain CommonJS SDK) | v1 refused plain JS; the SDK sends PUT where the spec says PATCH |
| `notes-py/notes_client.py` | written for this test | a flat Python client with all 7 Notes operations; v1 mapped 0 of 7 |
| `misc-js/`, `misc.yaml` | written for this test | a route match with no shared word, a name-only fallback, and a method whose name fits a route it does not send |
| `helpers/` | trimmed from resend npm and PyPI | the path shapes the route reader missed |
| `jikanpy/` | jikanpy 4.3.2 from PyPI (MIT, `LICENSE` kept), five endpoints, docstrings removed | every method builds its URL in `utils` and sends through `_get` and `_request`: no route is readable, so adapt must say "unreadable", never "missing" |
| `cross-js/`, `cross.yaml` | written for the review of PR #96 | one shared word (emails.attachments.list on GET /emails), a get standing in for DELETE, `this.call("GET", id)`, a claimed method offered as drift |
| `stainless-js/`, `stainless-py/`, `stainless.yaml` | written in the shape Stainless generates (openai 7.x npm, openai 2.x PyPI) | `new API.Completions(this)` fields, two classes named Completions, path\`\` tags, `@cached_property` resources, `@overload`, `maybe_transform` bodies |
| `fern-js/`, `fern.yaml` | written in the shape Fern generates (@whop/sdk 2.8) | lazy getters compiled to ES2017, the request in a private `__method` inside `__awaiter`, two classes named FeesClient |
| `decl-only/` | written for the review | declarations name a client the source builds at run time: the v1 name fallback, labelled low |

Wire truth for resend npm is in `experiments/adapt-v2/resend-npm-6.38.1.truth.json`.
