# Compare specification

Written 2026-08-22 for Compare gate C1. This file freezes the opponent matrix before any axis is scored. Instruments wait for C2.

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
**Command.** `docker run --rm -v "$PWD:/local" openapitools/openapi-generator-cli:v7.19.0 generate -g typescript-fetch -i /local/<spec> -o /local/experiments/compare/openapi-ts/<id>`

### CMP-openapi-generator-py

**Family.** free-generator
**Artifact.** Python client from OpenAPI Generator. Same input spec as the Lockstep pair under test.
**Version.** 7.19.0
**Command.** `docker run --rm -v "$PWD:/local" openapitools/openapi-generator-cli:v7.19.0 generate -g python -i /local/<spec> -o /local/experiments/compare/openapi-py/<id>`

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
**Command.** `pnpm lockstep compare-raw --lang ts --spec <spec> --out experiments/compare/raw-ts/<id>` (emitter lands in C3; the rule above is frozen now)

### CMP-raw-requests

**Family.** no-sdk
**Artifact.** Python `requests` wrappers produced from the same IR as the Lockstep pair. One function per operation. Name is HTTP method plus sanitized path. No resource object, no retries, no typed errors.
**Version.** raw-0.1
**Command.** `pnpm lockstep compare-raw --lang py --spec <spec> --out experiments/compare/raw-py/<id>` (emitter lands in C3; the rule above is frozen now)

### CMP-lockstep

**Family.** lockstep
**Artifact.** Current generated kit: TypeScript SDK, Python SDK, CLI, MCP, docs. Same input spec as the pair under test.
**Version.** 0.1.0
**Command.** `pnpm build && pnpm lockstep generate <spec> --out experiments/compare/lockstep/<id>`
