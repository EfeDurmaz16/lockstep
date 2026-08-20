# Autonomous State

## CURRENT PRODUCT STATE

Understand → Generate → Verify → Evolve. One system. Not READY.

Ralph loop is active: max 150, promise READY only when criteria are true.

Install is proven from a clean directory: `pnpm pack` then `pnpm add` the tarball. From that project: init, inspect, generate, check (Widget PASS), demo-harbor (4 findings → 0). Harbor fixtures load from the package, not the user's cwd.

Stranger loop from this repo after `pnpm build`:

`pnpm lockstep` → `inspect` → `generate` → `check` → `diff` (exit 0) → `diff --observe` (exit 1 on Harbor reference probes)

`lockstep.yaml` is the project file. Commands omit the spec path. `pnpm lockstep` is the product command.

Predicted vs observed are separate evidence. `diff` exits 0. Live observe exits 1 only when a predicted removal is gone.

Level 1 Harbor: 13 scenarios, 4 published Python findings, 0 after fix.

Level 2: Polar, PokeAPI, OFF, CoinGecko, Octokit. Twilio/Cloudflare/stripe-python serialize offline. GitHub spec-ahead. GitLab, Discourse, PokeAPI evolution-chain have live field-removal true positives.

Live published-client miss (no token): `openfoodfacts` 5.3.0 unwraps the product envelope and searches `/cgi/search.pl` instead of `/api/v2/search`.

Level 3 customer sandbox: not achieved.

## STRONGEST EVIDENCE

Harbor detects planted Python lies. Polar official TS matches HTTP. Compare catches path encoding and JSON-vs-form.

A stranger can run the Harbor loop without `node dist/src/cli.js` or repeating spec paths.

Evolve live observe on foreign hosts:

| Pair | Predicted breaking | Gone | Spec-ahead |
| --- | ---: | ---: | ---: |
| GitHub 2022-11-28 → 2026-03-10 | 73 | 0 | 4 |
| GitLab v17 → v18 | 100 | 1 | 0 |
| Discourse 2026-07-23 → 07-29 | 4 | 3 | 0 |
| PokeAPI evolution-chain rename | 4 | 2 | 0 |

That table is why predicted diffs no longer fail CI.

Wild headline stays 70 / 14% / 54%.

## BIGGEST UNRESOLVED UNCERTAINTIES

1. Is envelope unwrap enough for a buyer, or do they only pay for silent request bugs?
2. Are GitLab's 99 removed operations real runtime 404s? `/api/v3/user` is 401, not 404.
3. Who pays for a recurring loop, not a one-shot audit?

## ACTIVE WORK

Tarball install and package-local Harbor demo landed. Next: a live published-client request bug beyond OFF search, or a customer sandbox.

## IMPORTANT DISCOVERIES

Last-segment field checks lie when a sibling uses the same name. Stripe serialize skips `APIResource` children. GitLab removed `/api/v3/user` still 401s. `spawnSync` against a Node server deadlocks the event loop. `lockstep init` without `--force` must not overwrite an existing project file.

## KNOWN LIMITATIONS

No paying customer. Most SDK misses need secrets. Remote `$ref` not fetched. Go generated only. Live observe does not POST. Generated CLI/MCP untested with a real agent. npm package is private. Tarball install is tested.

## REJECTED DIRECTIONS

Competing A–H theses. Audit-only company. Speakeasy language race. Hosted control plane. Inflating 70. Inventing Polar/Octokit bugs. Another green GET unless it tests a new capability. Treating 73 predicted GitHub breaks as a CI failure.

## CURRENT HIGHEST-LEVERAGE OBJECTIVE

A live published-client request bug that changes HTTP, not only return shape.

## NEXT HIGHEST-VALUE OBJECTIVE

Hunt a no-token request-path or body miss beyond OFF search. Then a customer sandbox.

## READY CRITERIA STATUS

Not satisfied. Stranger loop works on Harbor and from a packed tarball. Still missing: customer sandbox, recurring commercial proof, model bakeoff, npm registry publish.
