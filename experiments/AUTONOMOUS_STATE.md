# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Ralph loop is active: max 150, promise READY only when criteria are true.

`lockstep init` now writes yaml, adapters, a stub spec, and a scenario file. Stub `check` PASSES from a clean directory. Python adapters load from any `.py` path.

Request differences are reported before response or ok-mismatch. A published client that hits the wrong path is a path finding. urllib wire records Authorization and JSON bodies. Published Python Pydantic models are dumped before compare. `api.headers` is sent on the HTTP oracle.

Live published-client request miss (no token): `jikanpy` 4.3.2 `GET /v3/anime/1` (410) vs HTTP `GET /v4/anime/1` (200). External validation. Not a customer. Not in the 70.

Whop official `@whop/sdk` 0.0.42 and `whop-sdk` 0.0.41 match public `GET /users/j` when HTTP sends `Api-Version-Date: 2026-07-20`. Omit the header and both clients miss `total_usd`. External validation. Not a customer. Not in the 70.

Install is this repo, a packed tarball, or `pnpm add /path/to/lockstep`. A source tree without `dist/` builds on first `lockstep`. No public GitHub remote. npm is private.

Level 3 customer sandbox: not achieved.

## STRONGEST EVIDENCE

Harbor detects planted Python lies, including `path: expected /v1/shipments, observed /v1/shipment`. Polar official TS matches HTTP.

`jikanpy` 4.3.2 still talks to retired Jikan v3. Curl 200 on v4. Package 410 on v3.

A stranger can `init` → `inspect` → `generate` → `check` on the stub and get PASS.

`pnpm add /path/to/lockstep` from a source tree with no `dist/` built on first exec, then init/inspect/check PASS.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Who pays for a recurring loop, not a one-shot audit?
2. Can a stranger obtain Lockstep without this checkout?
3. One real customer sandbox still missing.

## ACTIVE WORK

Request-level evidence, stranger init, source-tree install, and the Whop public GET landed. Next: a public registry or git remote, or a customer sandbox. Do not relabel Harbor, Polar, Jikan, or Whop as customers.

## IMPORTANT DISCOVERIES

urllib keeps Authorization in `unredirected_hdrs`. Planned request URLs hide path lies when the client fails. Python 3.9 evaluates `str | None` unless `from __future__ import annotations`. Both-failed plus a fake planned URL made a broken adapter look like PASS.

## KNOWN LIMITATIONS

No paying customer. Most SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST. Generated CLI/MCP untested with a real agent. npm package is private. Tarball install is tested.

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability. Treating 73 predicted GitHub breaks as a CI failure.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

A stranger install that does not pack this checkout.

## NEXT HIGHEST-VALUE OBJECTIVE

One real sandbox, or keep saying no customer exists.

## READY CRITERIA STATUS

Not satisfied. Stranger loop works on Harbor, the init stub, and a packed tarball. Request-level published-client evidence is real. Still missing: public install, customer sandbox, recurring commercial proof.
