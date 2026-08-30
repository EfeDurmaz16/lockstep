# Architecture

Dominant property: **fidelity under executed evidence**. Sampled checks compare generated surfaces with spec-derived HTTP, audits compare executed published clients with live HTTP, and a spec change names the surfaces it hits.

```text
OpenAPI ──parse──► IR ──generate──► TS / Python / Go / CLI / MCP dispatch / docs / skills
                     │
                     ├──propose──► scenarios (human fills TODO_*)
                     │
                     ├──audit──► HTTP oracle vs executed clients ──► findings
                     │
                     └──diff──► v1 IR vs v2 IR ──► predicted, then observed
```

`lockstep.yaml` is the project file. It names the spec, generate output, evolve pair, and published-client adapters.

One process. TypeScript. No package split until a second caller exists.

OpenAPI is input. The IR is ours. HTTP is the oracle for behavior. The spec is the oracle for impact. Those are different jobs. Do not collapse them.

## What we refused this pass

- A public Lockstep API and dogfooded self-SDKs. That would be a fake platform.
- Auto-installing npm or PyPI. Untrusted code execution.
- New languages.
- New MCP features.
- A hosted control plane.
- 50 empty packages.
