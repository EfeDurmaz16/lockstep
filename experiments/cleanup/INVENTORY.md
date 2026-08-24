# Cleanup inventory

Law: `docs/cleanup-campaign-prompt.md`. This list was frozen before the first cleanup fix.

KNOWN stands in for "an unfixed Lockstep defect already named by a campaign." It looks wrong if two corpus rows with one cause are silently collapsed after a fix, or if an external defect is counted as ours.

KNOWN baseline: **29**. Discovered after C1: **12**. Not ours: **3**. The frozen corpus rows stay separate even when one repair closes more than one row.

| Id | Class | Defect | Source | Evidence | Written size |
| --- | --- | --- | --- | --- | --- |
| GEN-01 | generator | DigitalOcean Python percent-encodes the literal `<upload_url>` path template. | `experiments/scale/CLASS.md` | `digitalocean` fails Claim 1 with `%3Cupload_url%3E`. | Not written |
| GEN-02 | generator | The duplicate DigitalOcean split corpus row exposes the same path-template defect and remains a separate M3CFULL row. | `experiments/scale/CLASS.md` | `digitalocean-split` fails Claim 1 with the same `%3Cupload_url%3E` symptom. | Not written |
| GEN-03 | generator | Gitea's generated Python `token` resource namespace overwrites the credential stored in `self.token`. | `experiments/scale/CLASS.md` | Claim 1 sends the namespace object as the `access_token` query value. | Not written |
| GEN-04 | generator | PagerDuty generated Python refers to undefined `op_0`. | `experiments/scale/CLASS.md` | Claim 1 raises `NameError: name 'op_0' is not defined`. | Not written |
| GEN-05 | generator | Square generated Python refers to undefined `AppFeeAllocation`. | `experiments/scale/CLASS.md` | Claim 1 raises `NameError: name 'AppFeeAllocation' is not defined`. | Not written |
| GEN-06 | generator | The SSE TypeScript kit fails TS-07 async iteration. | `experiments/polish/REPORT.md` | The frozen SSE DX row still reports TS-07 as fail. | Not written |
| GEN-07 | generator | The SSE Python kit fails PY-03 async-client usability. | `experiments/polish/REPORT.md` | The frozen SSE DX row still reports PY-03 as fail. | Not written |
| GEN-08 | generator | The SSE Python kit fails PY-05 streaming iteration. | `experiments/polish/REPORT.md` | The frozen SSE DX row still reports PY-05 as fail. | Not written |
| GEN-09 | generator | SSE and content type do not inform operation kind, so stream-like GETs stay `list`. | `experiments/friction/REPORT.md` | F29 leaves fortune, joke, and stream as kind `list`. | A week |
| GEN-10 | generator | `lockstep init` writes a Customer API stub when the real spec is outside the project directory. | `experiments/outside/FRESH2.md` | A blind tarball install had to copy the parent `openapi.json` and edit `api.spec`. | Hours |
| GEN-11 | generator | A Zoom resource and operation both named `accounts` collide in the generated TypeScript client. | `experiments/cleanup/C2.md` | After HAR-08 closed, Claim 2 exits with `client.accounts is not a function`. | Not written |
| GEN-12 | generator | A Python API key named `User-Agent` is added beside the default lowercase user-agent, so async HTTP sends the wrong value. | `experiments/cleanup/C6.md` | NOAA Weather sync passes while generated async Python receives 401 on five calls. | Not written |
| GEN-13 | generator | Generated pagination helpers read top-level cursors and `pagination.next`, but not `pagination.next_cursor`. | `experiments/cleanup/C6.md` | Attio TypeScript stops after two file rows while HTTP walks all five. | Not written |
| HAR-01 | harness | Pagination schema checking rejects nullable `next` and `previous`. | `experiments/scale/CLASS.md` | Buttondown Claim 1 expected a union and observed null. | Not written |
| HAR-02 | harness | The docs runner counts an unlabeled executable fence as a failed example instead of executing it. | `experiments/scale/CLASS.md` | Hetzner Claims 1 to 3 pass; Claim 4 reports an unlabeled example was skipped. | Not written |
| HAR-03 | harness | Incident.io has no published-adapter lookup for Custom Fields V1 Create. | `experiments/scale/CLASS.md` | Claim 1 says the published client did not execute because no adapter was found. | Not written |
| HAR-04 | harness | The reference server returns a schema example after create instead of the created seed. | `experiments/scale/CLASS.md` | Mastodon expected `phrase_1` and observed `example-phrase`. | Not written |
| HAR-05 | harness | Reference pagination reuses ids on page two. | `experiments/scale/CLASS.md` | Polar pagination reports duplicate `id_1` and `id_2`. | Not written |
| HAR-06 | harness | Reference responses omit the declared JSON content type. | `experiments/scale/CLASS.md` | Stripe search expects `application/json` and all generated clients observe no content type. | Not written |
| HAR-07 | harness | GitHub adapter lookup misses `users/check-blocked`. | `experiments/scale/CLASS.md` | The post-S4 row compiles, then Claim 1 reports no adapter. | Not written |
| HAR-08 | harness | Zoom adapter lookup misses `accounts`. | `experiments/scale/CLASS.md` | The post-S4 row compiles, then Claim 1 reports no adapter. | Not written |
| HAR-09 | harness | `lockstep propose` leaves `TODO_symbol` when a path parameter has no example, enum, or default. | `experiments/friction/REPORT.md` | F23 produces a needs-human quote scenario and trust receives a 404. | Hours |
| HAR-10 | harness | Python check dispatch picks a different operation when semantic names collide across API versions or route groups. | `experiments/cleanup/C2.md` | After adapter lookup closed, incident-io, GitHub, and Zoom Python calls hit valid but wrong paths. | Not written |
| HAR-12 | harness | List shaping chooses a sibling metadata envelope before the response item array. | `experiments/cleanup/C3.md` | PagerDuty generated valid Python after GEN-04 closed, then Claim 1 received metadata rows without required audit fields. | Not written |
| HAR-13 | harness | Envelope detection treats Appwrite resource objects keyed by `$id` as response wrappers. | `experiments/cleanup/C6.md` | Appwrite create shaped the full stored user into `hashOptions`, producing an invalid empty union object. | Not written |
| HAR-14 | harness | Spec-wire validation rejects null when a union member, rather than the union itself, is nullable. | `experiments/cleanup/C6.md` | Asana's `enum_value` example was null through a nullable union member and failed Claim 1. | Not written |
| HAR-15 | harness | Reference example cycle detection collapses distinct nested schemas that share a name. | `experiments/cleanup/C6.md` | Hetzner's nested `FirewallResponse` lost required `rules` and `applied_to` arrays. | Not written |
| HAR-16 | harness | DOC-01 requires a token environment variable from an auth-free quickstart. | `experiments/cleanup/C6.md` | The corrected SSE docs omitted fake token setup, then the DX instrument reduced MD to 99.6. | Not written |
| HAR-17 | harness | Query API keys are also applied as list filters by the reference server. | `experiments/cleanup/C6.md` | NASA APOD Claims 1 to 3 pass on an empty list while executable docs expect seeded rows. | Not written |
| HAR-18 | harness | AssemblyAI generated Python dispatch diverges between sync and async clients. | `experiments/cleanup/C6.md` | The pre-C1 small-band report named a Python client-method lookup failure. | Not written |
| HAR-19 | harness | Deepgram scenarios use duplicate operation ids without a stable method-and-path reference. | `experiments/cleanup/C6.md` | Claim 1 resolves `create` to an operation with different path parameters and reports missing `project_id`. | Not written |
| HAR-20 | harness | Beehiiv scenarios use duplicate operation ids without a stable method-and-path reference. | `experiments/cleanup/C6.md` | Claim 1 resolves a generic operation id to the wrong route and reports missing `publicationId`. | Not written |
| HAR-21 | harness | Notion reference request bodies do not satisfy nested `oneOf` defaults. | `experiments/cleanup/C6.md` | The pre-C1 mid-band report named a valid-body failure in Claim 1. | Not written |
| HAR-22 | harness | Nested lifecycles bind a created object id to the first parent path parameter instead of the child identity parameter. | `experiments/cleanup/C6.md` | Attio sends an expandable id object as `target` or `attribute`, and Python stringifies it differently from JavaScript. | Not written |
| HAR-23 | harness | Stable `METHOD /path` operation references are not shared by trust and change-impact consumers. | `experiments/cleanup/C6.md` | Duplicate operation ids make `trust` throw and make `diff --observe` silently drop scenario-backed probes. | Not written |
| HAR-24 | harness | Reference pagination overwrites a required non-null cursor with null on the last page. | `experiments/cleanup/C6.md` | A schema-valid generated example becomes an invalid response and creates false conformance findings. | Not written |
| HAR-25 | harness | Nested identity binding trusts parameter declaration order and prefers a parent parameter named `id`. | `experiments/cleanup/C6.md` | Reordered path declarations bind the created child id to the parent, while the reference GET looks up the parent id. | Not written |
| HAR-26 | harness | A nested capture path for an expandable object id cannot capture the scalar form of the same union. | `experiments/cleanup/C6.md` | A valid scalar create response leaves the lifecycle binding unresolved. | Not written |
| DOC-01 | docs | The top-level README and getting-started page begin with the compiler-repository install instead of the tarball consumer path. | `experiments/outside/FRESH2.md` | A blind tarball user had to find `docs/install.md` to install. | Hours |
| DOC-02 | docs | The cold-install docs pack omits pages linked by README and getting-started. | `experiments/outside/FRESH2.md` | `ci.md`, `security.md`, `limitations.md`, and `change-impact.md` were linked but absent. | Hours |
| DOC-03 | docs | Init and generated docs mention `LOCKSTEP_TOKEN` even when the spec declares no authentication. | `experiments/outside/FRESH2.md` | Grain says auth none but its next step, README, and sample still request the token. | Hours |
| EXT-01 | not-ours | pnpm 11 writes a `devEngines.packageManager.version` range that pnpm rejects. | `experiments/outside/FRESH2.md` | `pnpm init` wrote `^11.22.0`; package install required deleting that block. | Not ours |
| EXT-02 | not-ours | The pay-kit playground OpenAPI URL returns 404 `NoSuchKey`. | `experiments/friction/REPORT.md` | F14 is hosted in another repository and cannot be fixed here. | Blocked, other repo |
| EXT-03 | not-ours | GitHub's published organization schema issue remains with GitHub maintainers. | `CAMPAIGN.md` | `github/rest-api-description#7058` is open; steering forbids chasing it. | External decision |

## Current open count

| Class | Open |
| --- | ---: |
| generator | 1 |
| harness | 0 |
| docs | 0 |
| **tracked Lockstep defects** | **1** |
| not-ours | 3 |

The table retains closed rows as campaign history. HAR-01 through HAR-08 and HAR-10 closed in C2. GEN-01 through GEN-05 and GEN-11 closed in C3. GEN-06 through GEN-08 closed in C4. HAR-09, GEN-10, and DOC-01 through DOC-03 closed in C5. HAR-13 through HAR-16 were found and closed during the first C6 sweep. A delayed source audit then recovered seven pre-C1 small and mid-band rows that C1 had omitted: GEN-12 and HAR-17 through HAR-22. AssemblyAI and Notion already passed after earlier repairs. The other five received focused fixes. Their rerun exposed and closed GEN-13. Adversarial review then found and closed HAR-23 through HAR-26 before the final rerun. GEN-09 is the one reasoned survivor: a week-sized naming rule for an annoyance was declined and recorded in `docs/limitations.md`. HAR-12 was found and closed during the C3 rerun. The apparent HAR-11 content-type mismatch disappeared when HAR-10 dispatched the intended operation, so it was removed rather than counted as another defect.

`GEN-01` and `GEN-02` are one cause but two measured corpus rows. `GEN-04` and `GEN-05` share the unresolved-Python-reference cause. HAR-19 and HAR-20 share stable operation references. HAR-22 covers the pre-C1 Attio object-id failure; GEN-13 is separate because it appeared only after that first blocker closed. HAR-23 through HAR-26 are follow-up regressions, not extra corpus credit.
