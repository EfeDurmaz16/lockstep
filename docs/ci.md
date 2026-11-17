# CI

Lockstep is meant to run on an OpenAPI pull request.

```text
spec change → inspect → generate → check → diff --observe → audit
```

`check` regenerates fresh temporary surfaces from the resolved spec and runs four sampled checks against a local reference server. It compares up to 20 proposed runnable scenarios by default, selected CLI and direct `mcp.ts` dispatch calls, and runnable fences inside the temporary generated README examples block. It does not read the kit under `generate.out` or its lockfile. The dispatch module has no JSON-RPC transport or server entrypoint. This is not exhaustive operation coverage or a published-client audit.

`diff` is predicted. It exits 0 so a large spec-ahead count does not fail the build.

`diff --observe` exits 1 when a probe fails on the v2 reference server.

`diff --observe --base-url` GETs the live host. It exits 1 only when a predicted removal is gone on the wire. Spec-ahead stays green.

`audit` compares published clients to live HTTP. It needs `LOCKSTEP_TOKEN` when the API requires auth.

Copy `examples/github/lockstep.yml` into `.github/workflows/lockstep.yml`. Its audit step runs only when the repository variable `LOCKSTEP_AUDIT` is `1`: audit needs `mode: live`, scenarios, and a client in `lockstep.yaml`, and without them it exits 2 (cannot judge) instead of a green that compared nothing.

`lockstep audit` also writes `ci/lockstep.yml` into the audit folder. That leftover file is the workflow this page means.

Executed 2026-08-21 on Harbor (reference environment, not a customer). Docker/`act` was not available. The leftover audit job ran in a scratch process against a local Harbor HTTP server.

| Run | Output | Exit |
| --- | --- | ---: |
| Injected Python 0.1.0 lie | [experiments/ci/lie.txt](../experiments/ci/lie.txt) | 1 |
| Fixed Python 0.1.1 | [experiments/ci/pass.txt](../experiments/ci/pass.txt) | 0 |

The leftover YAML is [experiments/ci/lockstep.yml](../experiments/ci/lockstep.yml). Same bytes `lockstep audit` writes to `ci/lockstep.yml`. Re-run with `pnpm lockstep ci-proof` after `pnpm build`.

Set `LOCKSTEP_TOKEN` as a repository secret. Do not print it. Do not put it in `lockstep.yaml`.

To fail CI on predicted breaks, add `--fail-on-predicted`. Do not do that for GitHub-sized dated pairs until you have reviewed the unprobed rows.
