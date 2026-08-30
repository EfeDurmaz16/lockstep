# CI

Lockstep is meant to run on an OpenAPI pull request.

```text
spec change → inspect → generate → check → diff --observe → audit
```

`check` runs four sampled generated-kit checks against a local reference server: generated SDKs match HTTP for proposed runnable scenarios, selected CLI `--json` calls match the SDK, selected direct `mcp.ts` dispatch calls match the SDK, and two README examples run and match documented JSON. That is not a published-client audit.

`diff` is predicted. It exits 0 so a large spec-ahead count does not fail the build.

`diff --observe` exits 1 when a probe fails on the v2 reference server.

`diff --observe --base-url` GETs the live host. It exits 1 only when a predicted removal is gone on the wire. Spec-ahead stays green.

`audit` compares published clients to live HTTP. It needs `LOCKSTEP_TOKEN` when the API requires auth.

Copy `examples/github/lockstep.yml` into `.github/workflows/lockstep.yml`.

`lockstep audit` also writes `ci/lockstep.yml` into the audit folder. That leftover file is the workflow this page means.

Executed 2026-08-21 on Harbor (reference environment, not a customer). Docker/`act` was not available. The leftover audit job ran in a scratch process against a local Harbor HTTP server.

| Run | Output | Exit |
| --- | --- | ---: |
| Injected Python 0.1.0 lie | [experiments/ci/lie.txt](../experiments/ci/lie.txt) | 1 |
| Fixed Python 0.1.1 | [experiments/ci/pass.txt](../experiments/ci/pass.txt) | 0 |

The leftover YAML is [experiments/ci/lockstep.yml](../experiments/ci/lockstep.yml). Same bytes `lockstep audit` writes to `ci/lockstep.yml`. Re-run with `pnpm lockstep ci-proof` after `pnpm build`.

Set `LOCKSTEP_TOKEN` as a repository secret. Do not print it. Do not put it in `lockstep.yaml`.

To fail CI on predicted breaks, add `--fail-on-predicted`. Do not do that for GitHub-sized dated pairs until you have reviewed the unprobed rows.
