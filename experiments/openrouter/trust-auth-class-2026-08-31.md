# OpenRouter auth-class drift

Recorded 2026-08-31 from an authenticated OpenRouter `trust` run with a valid
non-management inference key. The key is not recorded. The 1.8 MB source spec is
not vendored; `test/fixtures/openrouter-management-auth.yaml` keeps the reduced
thirteen-operation slice.

## Command

```bash
LOCKSTEP_TOKEN=... pnpm lockstep trust openrouter.json \
  --base-url https://openrouter.ai/api/v1 \
  --limit 40 \
  --out /tmp/or-trust
```

## Before

```text
LOCKSTEP TRUST

OpenRouter API 1.0.0
base https://openrouter.ai/api/v1
GET probes 8
spec-vs-wire 0

Live GET failed on 4 paths (403 auth, 401 auth). Spec-vs-wire ran on the responses that returned.
```

The spec had 29 probeable GET operations. The fixed cap ran 8 and silently
skipped 21 even though `--limit 40` was requested. `report.json` contained no
findings.

## Management-key class

All thirteen operations inherited `security: [{ apiKey: [] }]`, declared 401 and
403 responses, and carried the authored rule `Management key required`.

| Path | Status | Recorded body |
| --- | ---: | --- |
| `/activity` | 403 | `Only management keys can fetch activity for an account` |
| `/analytics/meta` | 403 | `Only management keys can access analytics` |
| `/byok` | 401 | `Invalid management key` |
| `/guardrails` | 401 | `Invalid management key` |
| `/guardrails/assignments/keys` | 401 | `Invalid management key` |
| `/guardrails/assignments/members` | 401 | `Invalid management key` |
| `/keys` | 401 | `Invalid API key` |
| `/observability/destinations` | 401 | `Invalid management key` |
| `/organization/members` | 401 | `Unauthorized` |
| `/scim/group-mappings` | 401 | `Invalid management key` |
| `/scim/groups` | 401 | `Invalid management key` |
| `/workspaces` | 401 | `Invalid management key` |
| `/credits` | 200 | `{"data":{"total_credits":0,"total_usage":0}}` |

Twelve operations refused the insufficient credential. `/credits` returned a
schema-valid zero billing value. The old per-response schema comparison accepted
that body and reported zero findings.

## Reproduction boundary

Without an Authorization header, all thirteen paths return 401. With a
syntactically valid but unknown key, all thirteen return 401. The divergence is
the authenticated-but-insufficient state. The local fixture server models all
three states and a consistently accepted management-key state over real HTTP.

## After

The current published spec still yields 29 probeable GET operations, including
all thirteen management-key operations. With `--limit 40`, the hidden cap is
gone: coverage is 29 of 29 and the unprobed count is zero.

The reduced fixture replays the recorded authenticated-but-insufficient statuses
over a real local HTTP server. Trust reports one critical auth-class finding:

```text
auth class "apiKey; management key required": GET /credits returned 200 while 12 peers returned 401/403
```

The same fixture verifies the exit condition: missing and unknown credentials
produce thirteen uniform 401 responses and no finding; a valid management key
produces thirteen uniform 200 responses and no finding. A split with two accepted
responses is recorded as ambiguous rather than silently presented as consistent.
