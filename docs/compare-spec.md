# Compare specification

Written 2026-08-22 for Compare gates C1 and C2. This file freezes the opponent matrix and the instrument list before any axis is scored. Do not add or drop an opponent or an instrument after a result.

Amended 2026-08-22, same day, before C7: D reports coverage as a fact, not a win; K (ecosystem) and L (interface stability) added. The amendment is from campaign STEERING, not from a score.

Amended 2026-08-22, same day: family 1 command uses the 7.19.0 jar instead of Docker. The amendment is from campaign STEERING so a missing Docker socket cannot empty the free-generator column. Version, generator, and flags stay documented defaults: `-g`, `-i`, `-o` only.

The buyer is not choosing between Lockstep and Stripe's SDK. They are choosing between us, free generator output, and nothing. This list is the scorecard's columns. Nothing is added or dropped after a result to improve the picture.

Installs of published packages use `--ignore-scripts` and a prefix under `/tmp/lockstep-compare-<id>`. Installing inside this repo is a defect. Already-present copies under `experiments/dx-score/vendor/node_modules` are the bytes we already scored in the kit campaign; the command below is the reproduction path at the pinned version.

Live third-party traffic stays GET only. Writes run against a reference server built from the same spec and are labeled that way. Opponent artifacts are not edited to make them lose. Family 1 uses documented OpenAPI Generator defaults: `-g`, `-i`, `-o` only.

## Families

| Family | What it is |
| --- | --- |
| free-generator | OpenAPI Generator, documented defaults, same spec as ours |
| commercial-generator | Speakeasy, Stainless, and Kiota output already installed |
| handwritten-mature | Long-lived first-party SDKs |
| handwritten-small | Smaller first-party SDKs |
| no-sdk | Raw `fetch` and raw `requests`, the honest floor |
| lockstep | Current generated kit |

## Opponents

### CMP-openapi-generator-ts

**Family.** free-generator
**Artifact.** TypeScript Fetch client from OpenAPI Generator. Same input spec as the Lockstep pair under test.
**Version.** 7.19.0
**Command.** `java -jar /tmp/lockstep-compare-openapi-generator-cli-7.19.0.jar generate -g typescript-fetch -i <spec> -o experiments/compare/openapi-ts/<id>`

### CMP-openapi-generator-py

**Family.** free-generator
**Artifact.** Python client from OpenAPI Generator. Same input spec as the Lockstep pair under test.
**Version.** 7.19.0
**Command.** `java -jar /tmp/lockstep-compare-openapi-generator-cli-7.19.0.jar generate -g python -i <spec> -o experiments/compare/openapi-py/<id>`

### CMP-polar

**Family.** commercial-generator
**Artifact.** Speakeasy TypeScript SDK `@polar-sh/sdk`. Provenance labeled Speakeasy in the semantic corpus.
**Version.** 0.49.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-polar @polar-sh/sdk@0.49.0`

### CMP-openai

**Family.** commercial-generator
**Artifact.** Stainless TypeScript SDK `openai`. Provenance labeled Stainless in the semantic corpus.
**Version.** 7.5.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-openai openai@7.5.0`

### CMP-cloudflare

**Family.** commercial-generator
**Artifact.** Stainless TypeScript SDK `cloudflare`. Provenance labeled Stainless in the semantic corpus.
**Version.** 7.1.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-cloudflare cloudflare@7.1.0`

### CMP-anthropic

**Family.** commercial-generator
**Artifact.** Stainless TypeScript SDK `@anthropic-ai/sdk`. Provenance labeled Stainless in the semantic corpus.
**Version.** 0.120.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-anthropic @anthropic-ai/sdk@0.120.0`

### CMP-digitalocean

**Family.** commercial-generator
**Artifact.** Kiota TypeScript SDK `@digitalocean/dots`. Provenance labeled other/Kiota in the semantic corpus.
**Version.** 1.19.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-digitalocean @digitalocean/dots@1.19.0`

### CMP-stripe

**Family.** handwritten-mature
**Artifact.** First-party Node SDK `stripe`. Provenance labeled handwritten in the semantic corpus.
**Version.** 22.5.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-stripe stripe@22.5.0`

### CMP-slack

**Family.** handwritten-mature
**Artifact.** First-party Node SDK `@slack/web-api`. Provenance labeled handwritten in the semantic corpus.
**Version.** 8.0.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-slack @slack/web-api@8.0.0`

### CMP-twilio

**Family.** handwritten-mature
**Artifact.** First-party Node SDK `twilio`.
**Version.** 6.1.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-twilio twilio@6.1.0`

### CMP-octokit

**Family.** handwritten-mature
**Artifact.** First-party GitHub Node SDK `@octokit/rest`.
**Version.** 22.0.1
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-octokit @octokit/rest@22.0.1`

### CMP-resend

**Family.** handwritten-small
**Artifact.** First-party Node SDK `resend`.
**Version.** 6.21.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-resend resend@6.21.0`

### CMP-clerk

**Family.** handwritten-small
**Artifact.** First-party Node SDK `@clerk/backend`.
**Version.** 3.16.10
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-clerk @clerk/backend@3.16.10`

### CMP-plaid

**Family.** handwritten-small
**Artifact.** First-party Node SDK `plaid`.
**Version.** 46.0.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-plaid plaid@46.0.0`

### CMP-adyen

**Family.** handwritten-small
**Artifact.** First-party Node SDK `@adyen/api-library`.
**Version.** 32.0.0
**Command.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-adyen @adyen/api-library@32.0.0`

### CMP-raw-fetch

**Family.** no-sdk
**Artifact.** TypeScript `fetch` wrappers produced from the same IR as the Lockstep pair. One exported function per operation. Name is HTTP method plus sanitized path. No resource object, no retries, no typed errors. This is the honest floor, not a product surface.
**Version.** raw-0.1
**Command.** `pnpm bench lab compare-raw --lang ts --spec <spec> --out experiments/compare/raw-ts/<id>` (emitter lands in C3; the rule above is frozen now)

### CMP-raw-requests

**Family.** no-sdk
**Artifact.** Python `requests` wrappers produced from the same IR as the Lockstep pair. One function per operation. Name is HTTP method plus sanitized path. No resource object, no retries, no typed errors.
**Version.** raw-0.1
**Command.** `pnpm bench lab compare-raw --lang py --spec <spec> --out experiments/compare/raw-py/<id>` (emitter lands in C3; the rule above is frozen now)

### CMP-lockstep

**Family.** lockstep
**Artifact.** Current generated kit: TypeScript SDK, Python SDK, CLI, MCP, docs. Same input spec as the pair under test.
**Version.** 0.1.0
**Command.** `pnpm build && pnpm lockstep generate <spec> --out experiments/compare/lockstep/<id>`

## Instruments

Ten axes. A scorecard of only wins is refused. "Expect to lose" names the frozen families we expect to beat Lockstep on that axis. `none` means we expect to win or the axis is presence, not a contest. Recorded here so a later loss cannot be called a surprise.

Writes and agent tasks run against a reference server built from the same spec, never against the vendor's production API. Live third-party traffic stays GET only.

### INS-A

**Measures.** Blind aesthetic preference: which excerpt a reviewer would ship, and which they believe is handwritten.
**Computed.** Existing panel rules (`k14-panel-0.2`): first alphabetical IR resource plus errors, 30 lines each side, no category backfill, shortfalls recorded. Three reviewers of different models. A/B is `sha1(id)[0] % 2`. Majority ship-ours is a win. Report per-reviewer spread and the handwritten question. Same prompt as S7. Do not retune after a score.
**Expect to lose.** handwritten-mature

### INS-B

**Measures.** Whether an agent can complete the same jobs with one SDK and no identity leak. Completed over attempted, wrong method-name guesses before the first success, and how often it had to read source to proceed.
**Computed.** Tasks are derived from the IR, not picked by hand: read one record, list with a filter, follow a cursor, fetch a nested resource, create then read back, handle a missing record, handle a rate limit. Same task list for every opponent on the same spec. Reference server only. The agent sees one SDK at a time and is not told which family it is. C3 runs this.
**Expect to lose.** handwritten-mature

### INS-C

**Measures.** Cost of the first successful call from an empty context, given only the package and its docs.
**Computed.** Tokens are `ceil(chars / 4)` of the prompt plus the completion, the same estimator as `estimateTokens` (now in `src/kit-runtime/mcp/tools.ts`). Wall-clock is seconds from first token to the first HTTP response that matches the reference server. No prior chat. Package plus its shipped README and types only.
**Expect to lose.** handwritten-mature, commercial-generator

### INS-D

**Measures.** Operations the client exposes over operations in the spec.
**Computed.** Existing adapt coverage: mapped published methods over IR `source.operationCount`. Lockstep coverage is generated methods over the same count. Report mapped/ops per opponent as a fact. A lower vendor number can be curation of internal or deprecated operations, not a defect. Never phrase this cell as beating them. Where omitted ops look deliberate, say how many. A missing install is a skip, not a zero.
**Expect to lose.** none

### INS-E

**Measures.** Median days between a public API change and the SDK release that exposes it. Ours is time to regenerate.
**Computed.** Public changelog dates versus registry publish dates (`registry.npmjs.org` / PyPI JSON). Pair an entry to a release only when the notes or version name the change. Unmappable vendors print "no number" and stay in the table. Lockstep lag is wall-clock of `pnpm lockstep generate` on that spec. GET only. C5 runs this.
**Expect to lose.** none

### INS-F

**Measures.** Whether the four claims can be run against the opponent client: SDK equals HTTP, CLI equals SDK JSON, MCP execute agrees with the SDK, documented examples run.
**Computed.** Presence or absence per claim, not a score the opponent failed. If the client has no CLI or MCP, those claims are `absent`. Lockstep is `present` when `lockstep check` can run. Nobody else ships this bundle, so do not treat absence as a failed grade.
**Expect to lose.** none

### INS-G

**Measures.** Whether declared types match observed wire shapes.
**Computed.** Existing types-only detector on GET responses. Live third-party GETs stay bounded. Reference-server GETs are labeled. Report finding counts by kind (missing required, type, extra field). A client that was not executed is a skip.
**Expect to lose.** handwritten-mature

### INS-H

**Measures.** What the caller receives on 401, 404, 409, 429, and a timeout.
**Computed.** Provoke those statuses on the reference server. Record, for each: typed error class, numeric status, request id, retry hint, or a raw throw. Same five probes per opponent. Do not hit vendor production with induced failures.
**Expect to lose.** handwritten-mature

### INS-I

**Measures.** Install size, dependency count, and cold install time.
**Computed.** `npm install --ignore-scripts --prefix /tmp/lockstep-compare-<id> <pin>` then `du -sk` of that prefix, `dependencies` plus `optionalDependencies` count in the pinned `package.json`, and wall-clock of that install. Lockstep is the generated kit folder after `pnpm lockstep generate`. Raw is the emitted file set. Time is one run on this machine, labeled as such.
**Expect to lose.** no-sdk, free-generator

### INS-J

**Measures.** Whether B and D rankings change between a small spec and a 3000-operation spec.
**Computed.** Repeat B and D on Cloudflare's public OpenAPI (the C1 cloudflare spec, thousands of operations) and on Harbor `examples/harbor/openapi.yaml` (12 operations). Same task derivation rule as B. Report both rankings and whether the winner on B or D flips.
**Expect to lose.** commercial-generator

### INS-K

**Measures.** Public ecosystem around the client: other people's code, answers, and tutorials.
**Computed.** Countable public signals only, same query shape per opponent: GitHub code search hits for the import or package name, npm dependents if the package is published, and indexed docs or tutorial pages. Record the query and the date. Lockstep is 0 until a public kit exists. We expect to lose this to every other family, including the free generator.
**Expect to lose.** free-generator, commercial-generator, handwritten-mature, handwritten-small, no-sdk

### INS-L

**Measures.** How often method names change across releases of the same API.
**Computed.** Lockstep: generate twice from the same spec under two generator or naming-policy versions, then the share of `generatedMethodPaths` that differ. Vendor: export names across their last two pinned registry versions. Rate is renamed over total. Public data only. We expect handwritten-mature to keep names longer.
**Expect to lose.** handwritten-mature

## C3 run

Instrument B uses the three specs already in docs-run: Harbor, polar-slice, pokeapi-slice, then the five frozen K10 slices. One opponent per family: the first C1 id in that family, or the matching vendor on a K10 slice.

Vendor cells on a spec-derived reference server print NOT COMPARABLE. They are not a skip, a zero, or a score. The comparable cells are lockstep, raw-fetch, and openapi-generator against the same server. OpenAPI Generator is invoked with the 7.19.0 jar, documented defaults, `-g`, `-i`, `-o` only.

## C4 run

Instruments D, F, G, H, and I run for every frozen opponent from `pnpm bench lab compare-mech`. Spec pairing is Harbor for lockstep, raw, and openapi-generator; the matching K10 slice when the opponent id is a frozen K10 vendor; otherwise no spec. Vendor G and H cells on the spec-derived reference server print NOT COMPARABLE.

## C5 run

Instrument E runs from `pnpm bench lab compare-fresh`. Public changelog HTML or GitHub releases versus npm publish times. A pair counts only when the SDK release notes or version name the API change. Fewer than two pairs is no number and stays in the table. Lockstep, raw-fetch, and raw-requests report Harbor generate wall-clock, not days. GET only.
