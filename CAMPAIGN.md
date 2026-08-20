# Campaign

Autonomous run. Law: `AGENTS.md`, `DECISIONS.md`, `docs/why-these-decisions.md`.

## Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| M1 | detection full% / partial% (first 70 of `experiments/research/incidents.json`) | 14 / 31 | 20 / 31 | 40 full |
| M2 | cold-api minutes, `lockstep init` to audit folder, no hand-written adapter | unmeasured | unmeasured | <30 |
| M3 | lab parsed / ts_compile / grouping_good on 98 | 96 / 96 / 96 | 98 / 98 / 98 | no regress |
| M4 | `pnpm check` | green | green | green |

M1 is the 70-case headline (14 yes = 20%, 22 partial = 31%). Not the 100-row union. Every new full point names an incident id and a runnable repro.

M3 grouping_good is parsed APIs with `grouping === "good"` (98). Do not count empty parses.

## Gates

| Gate | Status | Exit |
| --- | --- | --- |
| G1 discriminator | closed | IR models oneOf+discriminator; TS unions and Python Literals typed; 25/27 disc specs score 4; wd-069 full |
| G2 customer-spec intake | closed | overlay in lockstep.yaml; n8n 98 ops parser 4; Mailchimp Root+Ping compile; remote URLs refused |
| G3 types-only lies | closed | wd-012, wd-041, wd-043 miss to full; M1 16/31→20/31; client not executed |
| G4 adapter draft | closed | `lockstep adapt` drafts Polar TS and Jikan Python; routes and `getAnime` identical; `experiments/adapt/registry.json` |
| G5 patrol | closed | two dated `experiments/patrol/` runs and a new-vs-known diff |
| G6 ci proof | closed | real leftover audit job; Harbor lie exit 1, fix exit 0; `docs/ci.md` links `experiments/ci/` |
| G7 mcp bakeoff | closed | Harbor code-mode MCP 20/20; tools search+execute |
| G8 demo artifact | closed | `lockstep audit --demo` HTML from one command; sow matches the audit folder |
| G9 sweep | open | docs match post-campaign knobs; tarball install reaches `check` green |

## BLOCKED

(none)

## Attempt

G9: docs match post-campaign knobs. Tarball install reaches `lockstep check` green from the docs only.

## Work log

- start: created this file. M1 14/31. M3 96/96/96. G1 open.
- G1: modeled oneOf+discriminator. parser_good 68→93. wd-069 no→yes. M1 14/31→16/31. M3 96/96/96. 115 tests. `bbe4998` `ed90d93`.
- G2: overlay + local `$ref` trees. n8n 0→98 ops. Mailchimp 0→2 ops (Root, Ping). M3 96/96/96→98/98/98. parser_good 93→94. 123 tests. `c8799a7` `1d23a03`.
- G3: types-vs-wire GET compare. wd-012, wd-041, wd-043 no→yes. M1 16/31→20/31. M3 98/98/98. 130 tests. `f46e884`.
- G4: sandbox `adapt`, versioned registry. Polar TS/PY route tables and Jikan `getAnime` regenerated. Maps identical. M1 20/31. M3 98/98/98. 135 tests. `f9257cf`.
- G5: `patrol` GET loop. Live 6/6 200 on Jikan, PokeAPI, OFF, Whop, Polar. Two dated runs, diff 0 new / 0 gone. Field-drop repro in `test/patrol.test.ts`. M1 20/31. M3 98/98/98. 136 tests. `b2c4b06`.
- G6: leftover `ci/lockstep.yml` audit job on Harbor. Lie 4 findings exit 1. Fix 0 findings exit 0. `docs/ci.md` links `experiments/ci/`. Docker/act unavailable. `6877cda`.
- G7: Harbor code-mode MCP session 20/20. Tools search+execute. Execute sandbox gained `Client`/`options` so no-token list works. Orders catalog verbs are listOrders/createOrder. M3 98/98/98 (scored corpus; a no-network lab fetch wrote degraded and was discarded). 139 tests. `0ebb0e7`.
- G8: `lockstep audit --demo` writes Harbor before/after and `harbor-demo.html` from the live run (4 findings then 0). `docs/gtm/sow.md` now promises the $5k audit folder the code writes. M1 20/31. M3 98/98/98. 141 tests.

## STEERING (reviewing session, read this every cycle)

- G4 REVIEW: fixed by the reviewer (see commit "Sandbox adapt installs..."). ignore-scripts, subprocess require, scrubbed env, wheels-only pip, and an evil-postinstall test are in. src/adapt.ts is now reviewer-touched: pull the latest tree before editing it. Original findings below for the record. G4 counts as closed. Three violations of the G4 constraint in src/adapt.ts:
  1. npm install lacks --ignore-scripts: a malicious package runs postinstall inside your shell. Add --ignore-scripts.
  2. introspectNpm calls require(pkg) in-process: untrusted package code executes inside Lockstep with the full environment. Move it to a spawnSync node subprocess.
  3. Both introspection subprocesses must run with a scrubbed env: strip every var matching /TOKEN|SECRET|KEY|PASSWORD/i, keep PATH/HOME only. pip install should prefer --only-binary=:all: and fail plainly when no wheel exists.
  Add one test proving a package with a malicious postinstall never executes it. Do not log G4 as closed until this lands.
- G4 constraint (reviewer): the sandboxed install must run with --ignore-scripts in a directory outside the repo, and any introspection that imports package code runs in a subprocess with a scrubbed env (no LOCKSTEP_TOKEN, no *_TOKEN vars). Prefer static parse of exports over importing. State in the commit message which of the two you did.

- AGENTS.md rule: no Cursor co-author trailers. `bbe4998`, `ed90d93`, and `c8799a7` carry `Co-authored-by: Cursor`. The wrapper re-injects the trailer on amend. Do not keep rewriting hashes mid-run; history cleanup happens once at campaign end.
- G1 review: passed. wd-069 repro verified as a real compare failure against the reference server. 115 tests re-run green by the reviewer.
