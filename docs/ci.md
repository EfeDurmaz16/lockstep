# CI

Lockstep is meant to run on an OpenAPI pull request.

```text
spec change → inspect → generate → check → diff --observe → audit
```

`check` compares generated clients to a local reference server. That is not a published-client audit.

`diff` is predicted. It exits 0 so a large spec-ahead count does not fail the build.

`diff --observe` exits 1 when a probe fails on the v2 reference server.

`diff --observe --base-url` GETs the live host. It exits 1 only when a predicted removal is gone on the wire. Spec-ahead stays green.

`audit` compares published clients to live HTTP. It needs `LOCKSTEP_TOKEN` when the API requires auth.

Copy `examples/github/lockstep.yml` into `.github/workflows/lockstep.yml`.

Set `LOCKSTEP_TOKEN` as a repository secret. Do not print it. Do not put it in `lockstep.yaml`.

To fail CI on predicted breaks, add `--fail-on-predicted`. Do not do that for GitHub-sized dated pairs until you have reviewed the unprobed rows.
