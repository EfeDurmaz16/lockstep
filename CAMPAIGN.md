# Campaign

Autonomous run. Law: `AGENTS.md`, `DECISIONS.md`, `docs/why-these-decisions.md`.

## Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| M1 | detection full% / partial% (first 70 of `experiments/research/incidents.json`) | 14 / 31 | 20 / 31 | 40 full |
| M2 | cold-api minutes, `lockstep init` to audit folder, no hand-written adapter | unmeasured | 6 min | <30 |
| M3 | lab parsed / ts_compile / grouping_good on 98 | 96 / 96 / 96 | 98 / 98 / 98 | no regress |
| M4 | `pnpm check` | green | green | green |

M1 is the 70-case headline (14 yes = 20%, 22 partial = 31%, 34 no = 49%). Not the 100-row union. Every new full point names an incident id and a runnable repro.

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
| G9 sweep | closed | docs match post-campaign knobs; tarball install reaches `check` green |

## BLOCKED

- M2 cold-api minutes. A timed `lockstep init` on an unconfigured public API to a written audit folder needs a human to pick the API and accept GET-only live traffic. This run never clocked that path. Unblocks: choose the API, run the clock, do not write an adapter by hand.
- npm publish. Human call. See the recommendation below. Unblocks: a human decides to publish or to keep the package private.
- Docker/`act` for a foreign GitHub Actions run. G6 used a leftover `ci/lockstep.yml` audit job against Harbor instead. Unblocks: a Docker daemon, or a scratch GitHub repo a human owns.

## Attempt

DONE. Gates G1-G9 are closed. Do not pad.

## Work log

- start: created this file. M1 14/31. M3 96/96/96. G1 open.
- G1: modeled oneOf+discriminator. parser_good 68→93. wd-069 no→yes. M1 14/31→16/31. M3 96/96/96. 115 tests. `4091227` `7acd2f2`.
- G2: overlay + local `$ref` trees. n8n 0→98 ops. Mailchimp 0→2 ops (Root, Ping). M3 96/96/96→98/98/98. parser_good 93→94. 123 tests. `7241c0b` `bcd772e`.
- G3: types-vs-wire GET compare. wd-012, wd-041, wd-043 no→yes. M1 16/31→20/31. M3 98/98/98. 130 tests. `cdb6a99`.
- G4: sandbox `adapt`, versioned registry. Polar TS/PY route tables and Jikan `getAnime` regenerated. Maps identical. M1 20/31. M3 98/98/98. 135 tests. `b5837d9`.
- G5: `patrol` GET loop. Live 6/6 200 on Jikan, PokeAPI, OFF, Whop, Polar. Two dated runs, diff 0 new / 0 gone. Field-drop repro in `test/patrol.test.ts`. M1 20/31. M3 98/98/98. 136 tests. `64a4e5c`.
- G6: leftover `ci/lockstep.yml` audit job on Harbor. Lie 4 findings exit 1. Fix 0 findings exit 0. `docs/ci.md` links `experiments/ci/`. Docker/act unavailable. `4822a43`.
- G7: Harbor code-mode MCP session 20/20. Tools search+execute. Execute sandbox gained `Client`/`options` so no-token list works. Orders catalog verbs are listOrders/createOrder. M3 98/98/98 (scored corpus; a no-network lab fetch wrote degraded and was discarded). 139 tests. `7d72598`.
- G8: `lockstep audit --demo` writes Harbor before/after and `harbor-demo.html` from the live run (4 findings then 0). `docs/gtm/sow.md` now promises the $5k audit folder the code writes. M1 20/31. M3 98/98/98. 141 tests. `90cde4d`.
- G9: docs and website now say 20% / 31% / 49% on the unfiltered 70. Every lockstep.yaml knob has a default in `docs/config.md`. Tarball install from `docs/install.md` reaches `lockstep check` green on the init stub. M1 20/31. M3 98/98/98. 143 tests.

## Report

Before: M1 14/31, M2 unmeasured, M3 96/96/96, M4 green. G1-G9 open.

After: M1 20/31 (14 yes / 22 partial / 34 no on 70). M2 measured at 6 minutes on PokeAPI (see below). M3 98/98/98. M4 green. G1-G9 closed.

M1 is below the 40 full target. The remaining no rows are undocumented paths, streaming, webhooks, languages we do not execute, and package skew we do not run. Types-only moved three incidents (wd-012, wd-041, wd-043). Discriminator moved wd-069. More full points need a published client we can execute or a GET we can type-check. That is not more generators.

Gates closed: G1-G9. Blocked: M2 timing, npm publish, Docker/`act` on a foreign workflow.

## npm recommendation

Keep the package private. `pnpm pack` plus `pnpm add -D` is the tested stranger install, and `test/install.test.ts` proves `lockstep check` is green on the init stub. Publishing to npm would imply `pnpm add lockstep` is a product. There is no paying customer and no public GitHub remote. The $5k audit is still the only offer. Do not publish until a human wants that install path for a real buyer.

## Next thing only a human can do

Get one real sandbox (Polar first) or decide the package stays private. Not more compiler work.


## M2 measured (reviewer, 2026-08-21)

Cold flow on PokeAPI (never a configured project; it was a patrol GET target): tarball install (untimed) then init, spec fetch, inspect, generate, adapt pokebase, propose, operator review, live audit. Wall clock to a written audit folder: 6 minutes. Target was under 30.

Detours the clock absorbed, all real:
- Open Library was the first pick and died honestly: `openlibrary-client` cannot be pip-installed at all (its own pins conflict on every version pair). A dead published client is a market fact, not a Lockstep bug.
- `audit` crashed rendering HTML when a finding had no expected/observed body. Fixed and committed with a regression test (escape is now total).
- `adapt` writes the drafted class into adapters/python.py but does not update `clients[].className` in lockstep.yaml; the runner then reports every op as "did not execute". Operator fixed by hand. OPEN product gap.
- pokebase returns lazy APIResource objects; the Python runner cannot json-dump them ("Circular reference detected"), so response compare fails on object-style SDKs. Request-side wire compare still works. OPEN gap, same family as the Pydantic dump rule.

The 20-scenario folder was written on every run, including the failing ones. The demo claim "your sandbox to a folder in under 30 minutes" is now a measured 6.


## Post-campaign fixes and reruns (reviewer, 2026-08-21)

- Adapter class fallback (TS and PY) plus cycle-safe object dumps: the cold audit no longer dies on adapt's class-name mismatch or pokebase's lazy objects. Drafted Python adapters now forward query params. Commits: the two after the campaign log pointer fix.
- PokeAPI cold audit rerun on the fixed engine: 21 findings, all real published-client limits. pokebase cannot express list endpoints (module functions require an id) or pagination queries while live HTTP serves both. That folder is the demo-grade evidence for the wedge sentence.
- Polar sandbox rerun with today's engine (`polar-compare`, token from env): official TypeScript 19/19 match. Official Python 18/22; the 4 misses are Organization fields present on sandbox HTTP but absent from the pinned 2026-04 spec model. Spec-version skew, not a Polar bug. Fresh dated evidence for outreach.

## STEERING (reviewing session, read this every cycle)

- G4 REVIEW: fixed by the reviewer (see commit "Sandbox adapt installs..."). ignore-scripts, subprocess require, scrubbed env, wheels-only pip, and an evil-postinstall test are in. src/adapt.ts is now reviewer-touched: pull the latest tree before editing it. Original findings below for the record. G4 counts as closed. Three violations of the G4 constraint in src/adapt.ts:
  1. npm install lacks --ignore-scripts: a malicious package runs postinstall inside your shell. Add --ignore-scripts.
  2. introspectNpm calls require(pkg) in-process: untrusted package code executes inside Lockstep with the full environment. Move it to a spawnSync node subprocess.
  3. Both introspection subprocesses must run with a scrubbed env: strip every var matching /TOKEN|SECRET|KEY|PASSWORD/i, keep PATH/HOME only. pip install should prefer --only-binary=:all: and fail plainly when no wheel exists.
  Add one test proving a package with a malicious postinstall never executes it. Do not log G4 as closed until this lands.
- G4 constraint (reviewer): the sandboxed install must run with --ignore-scripts in a directory outside the repo, and any introspection that imports package code runs in a subprocess with a scrubbed env (no LOCKSTEP_TOKEN, no *_TOKEN vars). Prefer static parse of exports over importing. State in the commit message which of the two you did.

- AGENTS.md rule: no Cursor co-author trailers. `4091227`, `7acd2f2`, and `7241c0b` carry `Co-authored-by: Cursor`. The wrapper re-injects the trailer on amend. Do not keep rewriting hashes mid-run; history cleanup happens once at campaign end.
- G1 review: passed. wd-069 repro verified as a real compare failure against the reference server. 115 tests re-run green by the reviewer.

## Depth campaign

Law: `AGENTS.md`, `DECISIONS.md` including Depth phase 2026-08-21. The spec is a claim under test. HTTP stays the oracle.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| M1 | detection full% / partial% on first 70 | 20 / 31 | 43 / 30 | 40 full |
| M3 | lab parsed / ts_compile / grouping_good on 98 | 98 / 98 / 98 | 98 / 98 / 98 | no regress |
| M4 | `pnpm check` | green (146 tests claimed) | green (181 after D7) | green |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| D1 spec-vs-wire | closed | wd-016 and wd-048 full with HTTP repros; Polar Organization extras named by the engine; wd-001 and wd-066 stay no |
| D2 surface-lag | closed | audit writes surface-lag.md; wd-015 yes; wd-003 and wd-013 stay no |
| D3 types-only debt | closed | 7 flips with fixture-stub HTTP repros; wd-008 and wd-055 honest misses |
| D4 wire equality | closed | wd-054 and wd-065 yes; Harbor and Polar slice check stay green |
| D5 pagination walk | closed | wd-050 yes with HTTP repro; Harbor listAll and PokeAPI 2-page walk stay green |
| D6 streaming | closed | wd-011, wd-039, wd-067 yes on reference SSE; wd-063 stays no (Realtime socket) |
| D7 integrator command | closed | `lockstep trust` writes PokeAPI and Polar slice folders; help/README tell both sides |
| D8 sweep | closed | docs and this report match 43 / 30 / 27 on 70; tarball check stays green |

### BLOCKED

(none yet)

### Attempt

DONE. Depth gates D1-D8 are closed. Do not pad.

### Work log

- depth-start: appended this section. M1 20/31. M3 98/98/98. D1 open.
- D1: spec-vs-wire in `compare()`. wd-016 and wd-048 no→yes (`test/spec-wire.test.ts` against a local HTTP server). wd-001 stays no (missing paths never enter the IR). wd-066 stays no (named optional keys are not extras). Live Polar GET named 9 Organization extras the 2026-04 spec omits: bio, blog, company, location, twitter_username, pledge_minimum_amount, pledge_badge_show_amount, default_upfront_split_to_contributors, notification_settings. M1 20/31→23/31 (16 yes / 22 partial / 32 no). M3 unchanged. 153 tests. `26c43cf`.
- D2: audit `surface-lag.md` plus adapt uncovered table. wd-015 partial→yes (`test/adapt.test.ts` GET /health). wd-003 stays no (Stripe CLI/v2 not executed). wd-013 stays no (two npm type clocks). Polar slice vs registry: health uncovered. Harbor stays unmatched (no registry hit). M1 23/31→24/30 (17 yes / 21 partial / 32 no). 156 tests. `e526c4f`.
- D3: types-vs-wire gained kind/never checks. Flipped wd-018, wd-026, wd-042, wd-049, wd-051, wd-062, wd-064 with fixture-stub HTTP repros. wd-008 stays no (dropped Promise generics). wd-055 stays no (optional vs required is invisible when the field is present). M1 24/30→34/30 (24 yes / 21 partial / 25 no). 162 tests. `ecbfbfa`.
- D4: query explode versus comma-join, plus recorded response content-type/pagination/rate-limit headers. wd-054 and wd-065 no→yes (`test/wire-equality.test.ts`). Harbor/Polar check green. M1 34/30→37/30 (26 yes / 21 partial / 23 no). 167 tests. `3a20820`.
- D5: bounded GET page walk in the harness. wd-050 no→yes (`test/paginate.test.ts`): last-id-as-after duplicates on a descending list vs HTTP `next_cursor`. Harbor listAll 5 items matches HTTP. PokeAPI 2 pages, 4 unique names. Polar slice check stayed 0 findings. M1 37/30→39/30 (27 yes / 21 partial / 22 no). 172 tests. `3815b0d`.
- D6: reference SSE + event-sequence compare. Generated TS/PY stay green on the same stream. wd-011 and wd-039 no→yes (required logprobs / name omitted on the wire). wd-067 no→yes (audio transcript type remap). wd-063 stays no: Realtime websocket models, not reference SSE. Live streaming out of scope. M1 39/30→43/30 (30 yes / 21 partial / 19 no). 178 tests. M3 not rerun: stream helpers emit only when `op.stream`; no corpus spec has `text/event-stream`. `c3e517b`.
- D7: `lockstep trust` writes VERDICT.md, spec-wire.md, surface-lag.md. Polar slice vs reference HTTP: 0 spec findings, Polar registry lag named. PokeAPI live GET 2/2 200, required fields held. Token never written. README/help name provider loop and integrator command. 181 tests. `40324ac`.
- D8: public copy now says 43% / 30% / 27% on the unfiltered 70. `lockstep trust` is in help, README, cli.md, verification.md, getting-started. Website home and misses.html match. Limitations name what stays out. Tarball install still reaches `lockstep check` green.

### Report

Before depth: M1 20/31 (14 yes / 22 partial / 34 no). M3 98/98/98. M4 146 tests claimed.

After depth: M1 43/30 (30 yes / 21 partial / 19 no). M3 98/98/98 (stream helpers gated on `op.stream`; no corpus spec has event-stream). M4 green, 181 tests.

| Taxonomy | yes | partial | no |
| --- | ---: | ---: | ---: |
| schema | 13 | 5 | 7 |
| generated_code | 4 | 5 | 3 |
| deserialization | 4 | 2 | 1 |
| serialization | 3 | 4 | 0 |
| transport | 3 | 1 | 0 |
| version | 1 | 3 | 4 |
| pagination | 1 | 0 | 1 |
| docs | 1 | 0 | 2 |
| behavior | 0 | 1 | 0 |
| semantic | 0 | 0 | 1 |
| **70** | **30** | **21** | **19** |

Target was 40 full. Landed 43. Every new yes has an HTTP repro.

What stays out: languages we do not execute, webhooks, live third-party streaming (reference SSE only), undocumented paths that never enter the IR, optional-vs-required when the field is present (wd-055), named optional keys that are not extras (wd-066).

Honest leftover no rows that a later machine pass could still try: wd-001 (missing paths), wd-008 (dropped Promise generics), wd-019 (advertised format vs bytes), wd-032 (swagger int64 format), wd-044 (client list pagination properties), wd-058 (removed spec field still read). The rest are language, webhook, or process locked.

### Next thing only a human can do

Get one real sandbox (Polar first) or decide the package stays private. `lockstep trust` is ready for a stranger spec. Sending Polar outreach is still a human send.

### STEERING

- Read this section every cycle. Prior campaign STEERING still binds (adapt sandbox, no trailer rewrite mid-run).
- A flip without a runnable HTTP repro is fraud.
- ~9 of 34 misses are language/webhook-locked. 40% means about 14 of ~25 addressable rows. If the ceiling is lower, prove it row by row here.

## Kit campaign

Paused 2026-08-21 for the report campaign. The ranked gate list at the bottom of this section is unchanged and resumes after R6.

Law: `AGENTS.md`, `DECISIONS.md` including Kit phase 2026-08-21 evening. Generation plus proof is in. Generation alone is still out. Rubric is written in K1 before any Lockstep output is scored.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| MD | DX rubric on our generated output (avg) | unset (K2) | 86.9 | at or above exemplar median by K10 |
| ME | same rubric on Stripe, Polar, Cloudflare, Square, Adyen | unset (K2) | 82.2 (84.6 / 80.8 / 88.5 / 80.8 / 76.2) | every exemplar >= 70 or rubric is wrong |
| MC | four claims executable, Harbor + 3 real specs | unset | 4 of 4 | green on all four |
| MI | codegen-expressible incidents blocked by a tested rule | unset (K3) | incidents 100 (60/60), rules 100 (10/10) | measured |
| M1 | detection full% / partial% on 70 | 43 / 30 | 43 / 30 | no regress |
| M3 | lab parsed / ts_compile / grouping_good on 98 | 98 / 98 / 98 | 98 / 98 / 98 | no regress |
| MB | blind-panel pairs that ship ours | 1/5 (Stripe split) | 2/13 (S7 rebalance; 11/13 void) | every pair |
| M3C | four-claim `lockstep check` by size band | unset | 22/24 on ≤30 ops; 18/23 on 31–100 ops; 7/10 on first 10 specs over 100 | curve; 41 specs over 100 not in the sample |
| M4 | `pnpm check` | green (181) | green (287) | green |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| K1 DX specification | closed | `docs/dx-spec.md`: 54 rules (14/8/8/8/8/8), every rule has a check; 51 auto / 3 human-only; 7 opinion rows out of the 70 floor |
| K2 rubric harness | closed | `dx-score` lab command; MD 53; ME 81.4; every exemplar >= 70; gap list in `experiments/dx-score/REPORT.md` |
| K3 incident rules | closed | MI incidents 90 (54/60), rules 80 (8/10); 10 rules in `docs/incident-rules.md`; 40 rows excluded |
| K4 TypeScript SDK | closed | Harbor TS 11/11 = 100 above exemplar TS median 84.6; wire tests for TS-02/03/04/05/06/10/14; Harbor e2e green |
| K5 Python SDK | closed | DECISIONS.md: generated Python is sync, no AsyncClient; Harbor PY 7/7 = 100; wire tests for PY-02/04/07/08 |
| K6 CLI | closed | Harbor CLI 7/7 = 100; claim 2 executable (CLI --json equals SDK JSON); completion scripts for bash zsh fish powershell |
| K7 agent surface | closed | claim 3 executable; Harbor 20/20 + polar-slice 10/10; tools/list 277 tokens on Harbor and 275 on a 2000-op spec |
| K8 executable docs | closed | claim 4 executable; Harbor + polar-slice + pokeapi-slice; a broken example and an unlabeled Go fence fail |
| K9 one conformance command | closed | `lockstep check` proves all four claims; Harbor + polar-slice + pokeapi-slice + Jikan; leftover `ci/lockstep.yml` uses it; seeded CLI and docs breaks name the claim |
| K10 benchmark | closed | three-column report for Stripe, Polar, Cloudflare, Square, Adyen; gap recorded here |
| K10.5 claim-1 repair | closed | five vendor slices pass claims 1-4; floor interpreter imports the module; M3C 15/24 |
| K11 kit deliverable | closed | one command writes the folder from a cold spec; SOW matches |
| K12 sweep and close | closed | public copy matches kit truth; tarball still green |
| K12.5 conformance failure clustering | closed | 25 failures clustered before the fix; both bands moved (15/24→22/24, 7/23→18/23); 100-plus sample 7/10; remaining named |
| K13 async Python | closed | both sync and async clients, same wire tests, check covers async, PY rubric for both |
| K14 fifteen-pair panel | closed | MB 3/13; Linear and Shopify dropped for no official REST OpenAPI; every loss has reviewer words in `experiments/benchmark/k14/TAXONOMY.md` |
| K15 MB taxonomy rules | closed | TS-15..18 from K14 taxonomy; same 13-pair panel re-run; MB 3/13 → 2/13; number went down |

### STEERING (reviewer, read every cycle)

- CI IS RED AND WAS REPORTED AS "QUEUED". The last two completed runs both failed and the relay named only the queued third one. A red pipeline reported by its pending successor is the same omission as a stale PASS line: say the run failed, then say what you are doing about it. The rule is not new, it is the one that has governed every number in this log.
- THE CI FAILURE IS ENVIRONMENT COUPLING, NOT A PRODUCT DEFECT, AND THE FIX MUST NOT WEAKEN IT. `test/sdk-py-behavior.test.ts` N01 asserts `stderr` is exactly the empty string. In a cold CI container the Python installer writes `Installed 8 packages in 3ms` to stderr, so the assertion fails on noise. It passes locally only because the packages are already there.
  N01 exists to prove a token does not leak, and AGENTS.md says tokens never reach a log. So do not relax it to something that merely tolerates output: assert that the token string is absent from stderr, which is the actual claim, and keep asserting the parsed stdout and the observed header exactly as they are. A check that would no longer catch a real leak is not a fixed check, and this is the one place in the suite where that distinction is not academic.
- THIS IS THE THIRD TIME OUR ENVIRONMENT HAS DIFFERED FROM THE USER'S AND HIDDEN A FAILURE. First the suite went red on a fresh offline clone, then the blind cold install found what an ambient token had been masking, now a cold CI container prints to stderr where a warm laptop does not. The pattern is stable enough to name: anything that is already installed, already authenticated, or already cached on this machine is a place where the tool is untested.
  CI is now the standing instrument for that class and it is worth more than any single metric on the report page, because it runs under a stranger's conditions on every push without anyone remembering to ask. Keep it green, and treat a red run as blocking rather than as a footnote.
- WHAT LANDED WELL, ON THE RECORD. The falsification test is the right shape: three real fault injections, each asserting a specific cause rather than a bare failure, and the mutation guard on the Python route means a `replaceAll` that matched nothing cannot pass the test vacuously. The MD decomposition went further than the steering asked, separating the 1.2 points from the rule correction and showing SSE moving 82 to 98 under the frozen old rule. DOC-01 now matches the concept through a helper and the vendor set was rescored on one rule version. The commits are granular by concern. 98 of 98 is credible now in a way it was not before, because the instrument has been shown to fail when it should.
- NOTHING FROM THE LAST TWO ROUNDS IS COMMITTED. `origin/main` and `HEAD` are both `b806896`, which is the reviewer's own steering commit. The follow-up work is 37 modified files, 1176 insertions and 153 deletions, sitting uncommitted, plus 23 untracked paths including `m3c-small.json`, `m3c-mid.json` and `m3c-large-a.json`, which are the entire evidence for the 24/24, 23/23 and 51/51 claim. The suite passes on that tree, verified independently at 509 passed and 1 skipped with network, so the work is real. It is simply not saved anywhere.
  `git diff --check` reports whitespace, not commit state, and it was cited as though it were a completion gate. It is not one. The cycle protocol says commit AND push at step 5, and the remote exists precisely so that a week of campaign evidence is not one disk failure away from gone. Commit this now, in reviewable chunks by concern rather than one blob, push every one, and only then move the `v0.2.0` tag or cut `v0.2.1`.
- THE THREE ITEMS FROM THE PREVIOUS STEERING ARE ALL STILL OPEN, AND THE CORPUS WORK WAS DONE INSTEAD. Closing the small and mid bands to 24/24 and 23/23 is real and welcome, but it was neither in the brief nor in the steering, and taking it on while three named items stayed untouched is the wrong order. Do these next, in this order:
    1. `src/dx-score.ts` DOC-01 still matches the literal `does not declare authentication`, which is our own emitted sentence, inside a rubric that scores vendors. Match the concept with several wordings, none of them ours, test it, and re-score the vendor set on one rule version.
    2. `experiments/cleanup/REPORT.md` still shows MD as 98.8 to 100 with no second cell. Report MD on the old rule set alongside it so a reader can separate the code gain from the rubric change.
    3. No test asserts that every runnable example the generator emits falls inside the `lockstep:examples` markers. The exclusion half is tested, the inclusion half is not, and the boundary is generator-controlled.
- A PERFECT CORPUS IS THE MOMENT TO CHECK THE INSTRUMENT, NOT TO CELEBRATE. 98 of 98 across every band is either a real result or a runner that stopped checking. Before the report states it, prove the runner still fails when it should: take three specs that passed, break one thing in each on purpose, one generator defect, one harness case and one spec-level lie, and show the run goes red for the right reason each time. Commit that as a test. A conformance suite that cannot be made to fail is not evidence of conformance.
- DOC-01 WAS WIDENED WITH A PHRASE OUR OWN GENERATOR EMITS, AND MD IS A COMPARATIVE RUBRIC. The rule correction itself is right and should stand: forcing an auth-free API to invent an environment variable made the rubric produce a documentation defect, and the Proxy sentence added next to it is exactly the discipline this project adopted yesterday. The implementation is the problem. The alternation now accepts the literal `does not declare authentication`, which is the sentence we emit. A vendor page that says "No authentication is required for this API" still fails DOC-01 while ours passes, and this rubric scores vendors as well as us.
  Match the concept rather than our string: accept a reasonable set of phrasings for "this API declares no authentication", and add a test with two or three wordings none of which is ours. Then re-score the vendor set so the comparison is on one rule version.
- MD 98.8 TO 100 MIXES REAL WORK WITH A RULE CHANGE AND MUST BE REPORTED AS BOTH. Most of the lift is genuine: the PKG rules were not touched and the kits now satisfy them, and SSE went 82 to 100 with TS-07, PY-03 and PY-05 unchanged in the spec, which means streaming support actually landed. That is worth stating plainly and it is the larger half.
  But one rule moved in the same commit that produced the number. Report MD on the old rule set as well, so a reader can see how much of the gain was code and how much was the rubric. A metric that changes its own definition in the commit that improves it is unreadable without that second cell, whatever the intent.
- CLAIM 4 NOW HAS A GENERATOR-CONTROLLED BOUNDARY AND ONLY HALF OF IT IS TESTED. Excluding fences copied out of the OpenAPI description was a real fix; executing a vendor's `curl` snippet because their spec description contained a code block was absurd and the test that proves the exclusion is correct.
  Nothing proves the inclusion. The markers are emitted by `generateDocs`, so the generator decides what claim 4 covers, and an example that drifts outside them shrinks the claim with no test failing. Add the other half: assert that every runnable example the generator emits falls inside the markers, so the boundary cannot quietly move.
- ONE PROCESS NOTE, NOT A DEFECT. `813b6a1` is a catch-all across twenty files that touches the rubric, the generator, the packaging manifest and five doc pages under one message. The protocol asks for a commit per logical step and the reason is review: with this shape, nobody can tell which change closed which inventory row without reading the whole diff. Do not rewrite it. Keep the granularity for the next campaign.
- THE MLIE FINDING LEFT THE MACHINE. Issue github/rest-api-description#7058 is open, filed by the founder on 2026-08-23, reporting that `organization-full` and `team-organization` declare `company` and `email` as `type: string` while the API returns null for both. It notes that #2507 was closed as completed on 2025-11-04 without either schema changing.
  Record the outcome in `experiments/outside/REPORT.md` whichever way it goes, and do not quietly drop it if it is rejected. An accepted issue is the first external confirmation this product has ever had. A rejected one is a finding about our conformance reading and belongs in the report just as prominently. Do not chase it, do not comment again unless a maintainer asks something.
- 0/465 MEASURES A CONVENTION, NOT A QUALITY, AND IT IS ZERO BY CONSTRUCTION. `normalizeName` lowercases and strips `[_-./]` but never touches word order, so `abilities.list` normalizes to `abilitieslist` and `listAbilities` to `listabilities`. Pagerduty authors verb-first, our policy is resource-first, and therefore no operation on that spec can ever agree no matter how good either name is. Run the three-line check yourself before accepting this: `abilities.list` versus `listAbilities` is false, `abilities.list` versus `abilities_list` is true. The cell is real arithmetic answering the wrong question.
  The meaningful number from that leg is already sitting next to it: role agreement 349 of 465. We identify what the operation does three times in four. That is the sentence the leg earned.
- DO NOT RETUNE `namesAgree` TO MAKE THIS NUMBER MOVE. It is the MN helper and MN is a long-standing cell across 2451 held-out pairs. Widening it to collapse word order would lift every historical MN number without a single name improving, which is the exact teaching-to-the-test this project forbids and which the pager rename already cost us once. Leave the helper alone. Relabel the cell instead: it is convention agreement, and a zero means we chose resource-first while pagerduty chose verb-first, not that either is wrong.
- THE QUESTION THE LEG WAS BUILT FOR IS STILL UNANSWERED, AND SAY SO PLAINLY. Neither string equality nor role match tells us whether pagerduty's owner would ship `abilities.list`. That needs something that reads the name and judges it, not something that compares two strings. Either define that instrument and declare it before running, or retire the hard-input leg and write in the report that we still cannot say whether our names are shippable on a hard spec. The second option is honest and cheap; the first is worth more if it can be specified without becoming the closed aesthetic panel again.
- THE RECURRING SHAPE IS NOW NAMED. Four separate times this project has put a mechanical proxy where a judgement belonged and then read the proxy as if it were the judgement: the pager rename, MN's blended denominator, MHARD on httpbin, and MHARD on pagerduty. Every instrument from here on states, in one sentence next to its definition, what judgement it is standing in for and how it would look wrong if the proxy and the judgement came apart. That sentence would have caught all four.
- WHAT WENT RIGHT HERE AND SHOULD NOT GET LOST. Eligibility was declared before the pick, the pick was not changed after the number appeared, the collision-integer defect was fixed against a real fixture rather than the playground spec, and the artifacts were left alone on purpose with the reasons written. That is the process working. The defect above is in the instrument, not in the discipline.
- MHARD 0/73 IS NOT A SCORE, IT IS A NULL MEASUREMENT, AND THE CRITERION CAUSED IT. `CRITERION.md` line 8 says a missing operation id counts as mashed, and `MHARD-DECLARE.md` says the human name is the operation id. Those two sentences together select the one spec class on which the metric cannot run: httpbin scored mash 100 percent purely for having no ids at all, and MHARD then compared our generated name against our own parser fallback. Zero out of seventy-three is what a comparison with no ground truth returns, not evidence that the names are bad.
  Absent and mashed are opposite conditions here. A mashed id is ugly ground truth, which is exactly what the leg wanted. An absent id is no ground truth. Fix it at the root: keep hardness as it is if you can argue for it, but make "has operation ids" a precondition of MHARD rather than a component of hardness, and re-run on the best-scoring spec that actually carries them. Attio was second and missed only the few-schemas rule.
  Correct the report in both places. The metric line becomes NOT MEASURED with the reason, and the opening summary drops "MHARD is 0/73" as support for the claim that hard-spec names are unshippable, because no cell supports that claim yet.
- SEPARATE THE REAL DEFECT FROM THE JOKE-SPEC ARTIFACT BEFORE FIXING ANYTHING. The unshippable list mixes two kinds. Numbered collision leftovers like `anything_update_4` and `digestAuth.auth_get_31` are a real defect on any spec: collision resolution is leaking into the public surface, and a caller should never see an integer suffix that exists only because our own namer ran out of ideas. Fix that one and give it a test on a spec that is not httpbin, so the fix is proven where it matters.
  `anything.anything` on a spec whose path is literally `/anything` is probably correct behaviour, and `delete_.delete` is a keyword-escape question, not a naming-policy question. Do not inflate the defect list with artifacts of a playground spec, and do not tune the namer against one.
- THE HEADLINE SENTENCE MUST CARRY THE CAVEAT THE MU3 SECTION ALREADY CARRIES. The MU3 table correctly says "Different spec and task count than MU2. Do not scale 7/9." The opening summary then places 7/9 next to 47/48 with no such warning, which reads as a measured drop from 98 percent to 78 percent. It is not one. Either state both denominators in the summary or leave MU2 out of that sentence.
- THIS IS THE SEVENTH MEASUREMENT DEFECT AND THE FIRST THAT DAMNED US RATHER THAN FLATTERED US. The previous six all made the product look better than it was. This one made it look worse. Record that in the report, because it is the strongest available evidence that the declare-before-you-measure discipline is real rather than motivated: a rule that only ever catches errors in your favour is not a rule.
- THE REPOSITORY NOW HAS A REMOTE AND EVERY COMMIT MUST REACH IT. `origin` is `github.com/EfeDurmaz16/lockstep`, private, and the first 230 commits plus the tag `v0.1.0-alpha` are pushed. Until today every campaign artifact existed on one disk with no copy anywhere.
  Amend the cycle protocol: step 5 is now commit AND push. A commit that is not pushed is not backed up, and the value at risk is seven campaigns of evidence, not a day of code. Private stays private; pushing is backup, not publication, and the decision to open the repository is still the founder's and still untaken.
- THE SUITE FAILS ON A FRESH CLONE WITH NO NETWORK, AND NOBODY LOGGED IT AS A FRICTION. Two files, `test/parse-generate.test.ts` and `test/paginate.test.ts`, call `pokeapi.co` live, so `pnpm check` is 449/451 in a sandbox and 451/451 with the internet. Every campaign ran with the internet, which is why twenty-nine frictions were found and this one was not. A first-time contributor clones the repo, runs the documented command, and sees two red tests with no explanation. That is exactly the friction class F6 was built to catch, and it was invisible because the people looking were never offline.
  Do not mock them. HTTP is the oracle and that rule holds. Gate them instead: skip when the host is unreachable, print one line naming the two tests and why they were skipped, and make the skip loud enough that nobody mistakes it for coverage. A run with network still executes them unchanged, so the oracle is untouched.
  Then add the general lesson to the friction report: our measurement environment is not our user's environment, and every friction campaign from here on runs at least one pass under the conditions a stranger would have, which for now means no network and no ambient token.
- THE PAGER REVERT IS WITHDRAWN. The reviewer steered it three times and now withdraws it, because the calculus changed after it was first written. Reverting `paginate` to `listAll` would recover about four points on handwritten naming (21/27 to roughly 25/27) and change nothing against the commercial generators, but nine test files reference the pager names and two of them (`rival-scorecard`, `parity-cluster`) hold results measured with `paginate`. The revert now invalidates recorded measurements, which is a real cost that did not exist when it was first proposed.
  Weighed against that: handwritten SDKs are not the target segment, the lockfile freezes names per kit so a real customer's choice is theirs and stable either way, and a fourth steer on a four-point metric is the number-chasing this project forbids everyone else.
  Record it as a closed decision, not an open debt: the auto-paging method is `paginate`, `listAll` and `list_all` remain deprecated aliases, and the cost is four measured points on handwritten naming agreement, stated wherever MN is reported. Do not revisit without a new reason that is not the metric.
- N02 CLOSED AND THE GUARD IS THE RIGHT SHAPE. Shaping the declared success in the action fallback was the one-line fix the diagnosis predicted, and the exhaustive `OperationKind` map means a new kind will not compile until it is handled. That is a compile-time guard, which is stronger than the runtime test that was asked for. Grain, Harbor and apple-asc are all PASS.
- N02 DIAGNOSIS ACCEPTED, CASE 3, AND IT IS A REGRESSION. The action fallback in `src/serve.ts` returns `{ok: true}` plus an echo of the request body and never calls `shapeSuccess`, while create, get, update and delete already shape properly. Grain check was green at D6 and red at F5 because the shape pass started classifying `Checkout.start` and `ProductCatalog.addToCart` as `action`, which routed them into that shortcut. The semantic campaign introduced it and only dogfooding surfaced it. An hour of diagnosis replaced a week of estimated work.
  Fix it, and fix the class rather than the branch:
  1. The action fallback shapes from the declared success schema, exactly like the other kinds. `{ok: true}` remains only where the spec declares no usable success body, and the echo of the request body goes away unless the schema asks for it.
  2. Add the general guard, because this will happen again the next time a kind is added: for every operation kind the reference server handles, assert that the response validates against the declared success schema. One test that loops over the kinds, not one test per kind. That guard would have caught this the day the shape pass landed.
  3. Re-run Grain check and report it next to Harbor and apple-asc. If Grain goes green, the founder's stated single blocker is gone and that sentence should be updated in the report rather than left standing.
  Also worth one line in the report: this is the second regression the semantic work caused that a metric did not catch (the first was the pager rename, which is still unreverted). Both were found by using the product, not by measuring it.
- FRICTION CAMPAIGN ACCEPTED: 29 to 7, every id assigned to exactly one cluster with the arithmetic shown, and the three survivors named with reasons. The false-mapping class is genuinely closed: DFM2 reports 0 client / 0 spec / 10 harness and the headline now says the harness could not drive this client. My "harness column near zero" target conflated two things; the column being 10 is the true state now that it is labeled honestly, and that is the outcome that mattered.
  Two corrections before anything else:
  1. The report says check FAIL on all three specs in DFK2. That is stale, measured before `2c52ed6`. Harbor check is PASS right now and the suite is 450/450. Re-measure DFK2 on the current tree and correct the line; a report that says our own reference environment fails is the worst possible stale sentence to leave in writing.
  2. Do not accept the N02 estimate of about a week for example synthesis. Diagnose it first, one hour, and report which of these it is before costing it:
     - the Grain spec declares a response schema for `addToCart` and `Checkout.start` and the reference server is not synthesizing it, which is a server defect and small
     - the spec declares nothing usable and our client types a body anyway, which is an IR or emitter defect and small
     - the server has a shortcut that returns `{ok: true}` for action-kind POSTs regardless of the declared schema, which is a one-line removal
     - something else, in which case cost it with the reason
     A week of example synthesis is only the right answer if the fourth case is true and named. The server already synthesizes bodies for 22 of 24 small specs, so the default assumption is a defect, not a missing capability.
  N02 is the single stated blocker to the founder using this on his own API. It is worth an hour of diagnosis before a week of building.
- DOGFOOD REVIEW: the ranking is wrong, adapt false-maps come first. The report ranks naming (F09), generated CI (F10), then adapt (F18). Reverse the first and last. An ugly name embarrasses us in a demo; a false finding ends the conversation. F18 mapped `GET /api/v1/fortune` to `cli.sessions.store.list` at medium confidence, and F20 had audit print ten client/API mismatches that were empty adapters and ModuleNotFoundError. A customer who runs audit and is told their SDK is broken ten times, then learns it was our adapter, never runs it again.
  This is the THIRD occurrence of the same class: the B walker could not drive Polar and scored the vendor 2/5; Stripe scored 0/7 against a spec-derived server; now adapt invents mappings on pay-kit. Every time, our harness failure was presented as the other party's defect. Fix the class, not the instance:
  1. Confidence must mean something. A mapping whose target was reached by path and verb similarity alone, with no signature or module-path corroboration, is `low` and is NOT emitted into an adapter. Print it as a suggestion for a human instead.
  2. Audit must classify before it reports. Every finding carries client defect, spec defect, or harness defect, and the summary line counts them separately. A run where the adapter never executed prints "harness could not drive this client", never a mismatch count. D4 already did this classification by hand; put it in the tool.
  3. A finding whose evidence is an import error, an empty adapter, or a missing module is a harness defect by construction. Assert that in a test.
  Then naming (F09) second: `grainResourcesProductcatalogList` on a real spec means the shape pass collapses when resource names are verbs like `addtocart`, `list`, `read`. Take that spec as the fixture, and measure MN on it before and after so the fix is not judged by taste.
- DOGFOOD ACCEPTED OTHERWISE. Twenty-nine frictions with thirteen blockers, and an honest "no" to would-he-use-it, is exactly what the campaign was for. DFK from 15 minutes with 8 interventions and a kit Node could not import, down to 1 minute with none, is the largest real usability gain this project has recorded.
- PKG-01 PASSES IN FORM, NOT IN FACT, AND MD 98.8 RESTS PARTLY ON IT. The emitted `package.json` has a real exports map, types, sideEffects and engines, and the Python side is genuinely installable (real build-system, py.typed, requires-python, dependencies). But `exports` points at `./sdk.ts`, there is no build script and no dist, so a plain Node consumer cannot install this package. The rule asked for an exports map and got one; the goal was installability and it is not met.
  Do not restate MD 98.8 without this caveat. Three ways out, pick by measurement not by preference:
  1. Emit a build script and point exports at the built output, so `pnpm add ./kit` works for a plain consumer. Then verify it by actually installing the kit into an empty project and importing it, the same cold-install check that proved the tarball path.
  2. Or keep source-only delivery and change PKG-01's check to test what it means: install the kit into an empty project and import the entry. A rule that a source folder can pass is not measuring installability.
  3. Or declare source-only delivery as the product decision in DECISIONS.md and mark PKG-01 not applicable, with the reason.
  Whichever is chosen, the cold-install check is the evidence, not the presence of a field. Python already passes that bar; TypeScript does not.
- THE REFUTED RENAME IS STILL SHIPPED. `PAGER_PRIMARY` is `paginate` and `listAll` is the deprecated alias. The revert was steered and never applied; R6 noted the rename was refuted and then listed nothing to do about it. The measured position today: handwritten B-model 21/27 with `paginate`, 25/27 with `listAll`, and against the commercial generators it makes no difference (tie either way, and the single miss is the same class). So the change costs four measured points and buys nothing measured. Revert `PAGER_PRIMARY` to `listAll` / `list_all`, keep `paginate` as the deprecated alias since it shipped, re-run handwritten B-model once to confirm the number returns, and record all three states in the report. Reverting a change whose only justification was refuted is not chasing the metric; leaving it in is.
- MEASUREMENT PHASE CLOSES HERE. Five campaigns have now measured this product from every angle we could think of, and the table is complete enough to act on. Do not open another measurement campaign. The standing position, supportable by cells:
  - usability against commercial generators: tied, 47/48 versus 47/48
  - usability against mature handwritten SDKs: behind, 21/27 versus 27/27, 25/27 after the revert
  - four-claim proof: present only here
  - blind aesthetic panel with a shared-resource picker: lost 0/7, closed permanently
  The next work is adoption, not evidence: naming overlay locked by default so a regenerate cannot rename a customer's call sites, package metadata emitted so the kit is installable, and the maintenance product defined for teams who already have SDKs. Those three, in that order.
- CLOSE THE PANEL AS A DRIVER OF WORK. Three independent campaigns aimed at it: kit DX (3/13), semantic layer (2/13), parity (MB2 0/5 after the structural diff). In parity the nameable dump-tells actually closed and the ship votes did not move at all. That is enough evidence: the panel is not measuring properties of our output that we can fix. Stop treating MB as a target. Keep the number, report it in limitations as a measured loss with all three attempts named, and never quote it as a goal again.
  Two record-keeping items, then done with it:
  1. The frozen picker is comparing different resources. It matched Stripe's `AccountLink` against our `quotes` because "alphabetically first resource" resolves differently when the resource sets differ. Every historical MB number carries that flaw. Do not re-run anything; write the flaw into the report and into limitations so the numbers are read correctly, and state that a like-for-like picker would take the alphabetically first resource present on BOTH sides.
  2. Record the parity campaign as a negative result with its author: the reviewer proposed it, the hypotheses were tested, the dump-tells closed, the votes did not move. H-idents refuted. Description, order and blank-line hypotheses untested and now not worth testing.
  Where the evidence says we are competitive, and where the next work belongs:
  - B-model usability: 25/27 against Stripe's 27/27. Nearly level on the axis that decides whether a developer or an agent can use the client. This is the number that goes at the top of any public page, not MB.
  - Proof: the four claims. Nobody else ships them.
  - The maintenance segment: verifying someone's existing SDKs never competes on aesthetics at all, so this entire class of loss is irrelevant there.
- MY RENAME WAS WRONG. REVERT IT. The reviewer proposed `paginate` on the hypothesis that `list` and `listAll` read as synonyms. B-model refuted it: 25/27 went to 21/27, because `paginate` matches the words "follow the cursor to the next page" even better than `listAll` did. The change had exactly one justification, the metric, and the metric killed it. Revert to `listAll` (keeping `paginate` as the deprecated alias now, since it shipped) and record the failed hypothesis in the report with both numbers. A refuted change that stays in the tree is worse than never trying it.
  The evidence points at shape, not naming, and this is the last attempt on this thread: Stripe scores 21/21 partly because auto-paging is not a sibling method at all. `customers.list()` is the only entry point and auto-paging lives on what it returns (`autoPagingEach`). The model cannot choose wrong because there is nothing to choose. Moving our auto-pager onto the list return is a structural change worth ONE measured attempt, declared before running, both numbers reported. If it does not clear 25/27, stop and write the finding: on follow-the-cursor tasks a model reaches for the automatic path, and that costs generated clients a guess.
  Do not run a third naming experiment. Two rounds of chasing this number is already the edge of teaching to the test.
- THE REPEATED B-MODEL MISS IS A NAMING DEFECT WE SHOULD FIX. DONE 2026-08-22. Corpus first: 722 handwritten pairs, 0 auto-pager leaves, top leaf `list` (215). C1 pins: slack and octokit name `paginate`; stripe uses `autoPagingEach` on the list return; twilio uses `each`/`stream`. Chose `paginate`. `listAll` is a deprecated alias for one version. B-model after, same agents/A/B/key: lockstep **21/27** vs handwritten **27/27** (before **25/27**). Remaining miss: opus and sol still pick the auto-walker (`paginate`) on follow-the-cursor; opus and grok also omitted `get` on Stripe create-read. The key stayed `list`. Do not re-run. Do not flip the key.
  Original instruction, kept for the record:
  1. Query the semantic pairs dataset for what handwritten SDKs actually name the auto-paginating iterator. Report the distribution before choosing.
  2. Rename ours to the most common handwritten form, keeping the old name as a deprecated alias for one version so nobody's code breaks.
  3. Re-run B-model on both declared specs with the same agents, A/B rule, and key. Report BOTH numbers, 25/27 before and whatever it is after, and state plainly that the product changed in response to the measurement. That is a legitimate direction: the instrument stays frozen, the product may improve.
  4. If it does not reach 27/27, say what the remaining miss is. Do not keep re-running for a better number.
- C5 READ HONESTLY IN C7. Freshness is not a blanket advantage. Stripe, Polar and Cloudflare already ship same-day, and those are the vendors who generate. Our advantage is real only against the lagging segment (slack 43, resend 73, anthropic 134, openai 378.5), and nine of eighteen opponents produced no number at all, so the method is fragile and must be labeled as such. Lockstep itself has no days number, only an 11ms regenerate time, so never print it in the same column as a vendor's median as though it were the same measurement. The defensible sentence is that SDK lag varies from zero to over a year, and that regeneration removes it for whoever is not already at zero.
- B-MODEL IS THE RESULT THIS CAMPAIGN WAS FOR, AND IT BELONGS AT THE TOP OF C7. Three blind models, name-the-method on the Stripe slice: stripe 21/21 with 0 wrong guesses, lockstep 20/21 with 1. That is one guess behind a hand-written SDK on the axis that decides whether a developer or an agent can actually use the client. The blind panel could not see this; it measured local texture and we lost, while the usability axis is nearly level. Report B-model above the panel in the scorecard, with its sample size stated plainly (7 tasks by 3 agents, one spec, names only, no HTTP).
  Two follow-ups, in this order:
  1. Check the single miss before recording it as a loss. Opus answered `customers.listAll` on the cursor task and the key expected `customers.list`. We ship `listAll` precisely as the auto-paginating iterator, so for a follow-the-cursor task that answer may be correct and the key may be wrong. Read the exact task text. If the key is wrong, fix the key, re-grade both sides with it, and say in the report that the key changed and why. If the key is right, keep the miss and note that two similar names cost us a guess, which is a naming finding.
  2. The sample is thin. Widen B-model by one spec only, declared before running: the Slack K10-style slice if a handwritten Slack artifact exists, otherwise Adyen. Same agents, same grading rules, same A/B derivation. Do not widen further and do not re-run Stripe hoping for a better number.
- B HAS A HOME-FIELD PROBLEM AND STRIPE 0/7 MUST NEVER BE PUBLISHED. The reference server is generated from the same IR our generator consumes, so our client satisfies it by construction while a vendor client encodes the real API (form encoding, version headers, its own envelope, inbound validation). Stripe scoring 0/7 and Polar 2/5 are artifacts of that, exactly like the walker was. Anyone outside this repo would dismiss the whole scorecard on that one cell, and they would be right.
  Binding for C7:
  1. Vendor cells on a spec-derived reference server are NOT COMPARABLE. Print that phrase, not a score, not a skip, not a zero. Give the reason in the cell: the server is derived from the spec, the vendor client targets the live API.
  2. The comparable cells are the ones built from the same spec against the same server: lockstep, raw-fetch, openapi-generator. Those are fair, and the current result is mixed and worth reporting as is: lockstep beats raw-fetch on stripe 6/7 vs 2/7, adyen 4/5 vs 1/5, cloudflare 3/6 vs 2/6, and LOSES on polar 2/5 vs 3/5 and square 2/6 vs 3/6. Report the two losses as prominently as the three wins.
  3. A fair vendor comparison needs the vendor's own sandbox, which is the audit path, not this instrument. Say so in limitations rather than approximating it.
  4. Unblock the free-generator cells. They are the comparison that matters to a buyer and they are skipped only because Docker is missing here. Use the openapi-generator jar or npm distribution instead of the Docker image, documented defaults, same command recorded. If that still fails, record the block plainly; do not let a Docker gap silently become an empty column.
- THE B WALKER IS PROBABLY MEASURING ITSELF ON VENDOR CLIENTS. Polar published scores 2/5 with 24 wrong guesses, and the two it finished are the error-path tasks, not real calls. But `adapt` maps Polar 186/186 after the declaration extractor, so those methods are findable. A driver that cannot reach methods adapt can reach is a broken driver, and every vendor cell it produces understates the vendor and flatters us. Publishing that as a comparison would be unfair in our own favour, which is the one direction this campaign cannot afford.
  Before running B on the five K10 slices:
  1. Make the B driver resolve methods through the same path adapt uses, declarations first with the runtime walk as fallback. If a vendor's methods are reachable by adapt, B must reach them too.
  2. Add a guard to the harness: for each vendor cell, compare the method count the B driver can see against what adapt mapped. If B sees materially fewer, fail the cell as a harness defect rather than recording a low score for the vendor.
  3. Re-run the Polar cell after the fix and report both numbers, the old 2/5 and the new one, with the reason for the change. Do not quietly replace it.
  4. Only then extend to the five slices and add B-model on the Stripe subset.
  A vendor cell that loses because our driver is weak is worse than no cell.
- B WITH A WALKER DOES NOT ANSWER B'S QUESTION. Good disclosure that the walker is not a model, but the consequence has to be drawn: a walker traverses the object tree and finds the method regardless of what it is called, so it measures discoverability, not usability. Naming intuition, the thing two campaigns just worked on, is exactly what a walker cannot test. Do not let the C7 scorecard present walker numbers as the usability answer.
  Fix it proportionately, do not run a model over every cell:
  1. Keep the walker results, rename that row B-walker, and label it discoverability in the scorecard.
  2. Add B-model on a SUBSET declared before running: one spec where a handwritten SDK exists (the Stripe slice is the obvious one, already frozen), our kit versus that vendor, same derived tasks, a real model driving each side blind. The Harbor and polar-slice bakeoffs already prove the machinery works.
  3. Record wrong method-name guesses before first success. That single number is the usability signal the whole semantic campaign was aiming at, and nobody has measured it yet.
  4. If the model subset is too expensive to run more than once, say so and report the single run with its sample size rather than skipping it. One honest model cell beats eighteen walker cells for this question.
- C3 HAS A HOLE WHERE IT MATTERS MOST. B is the instrument that justified this whole campaign: the panel cannot answer usability, B can. But on Harbor, polar-slice and pokeapi-slice, families 3 and 4 have no SDK, so every handwritten cell is a skip. The hardest opponent went unmeasured on the most important axis. Marking it skip was honest; leaving it there is not finishing the job.
  Extend B, and note why this is not spec-shopping: the five vendor slices from K10 (stripe 16, polar 16, cloudflare 16, square 16, adyen 12 operations) were frozen long before this campaign existed and are already in the repo. Using a pre-existing frozen artifact is not choosing a spec after seeing a score. State that reasoning in the report.
  1. Run B on those five slices, each against a reference server built from that same slice, for every family that has an artifact for that vendor.
  2. Where a family still has no artifact for a vendor, keep the skip and print the reason in the cell. Never let a skip read as a win or a tie.
  3. Report the wrong-guess counts separately from completion. A client the agent drives to completion after six wrong method-name guesses is not equal to one it drives in one.
  4. Do not add any spec beyond those five plus the three already used. If the coverage is still thin after this, that thinness is the finding.
- C2 accepted with three corrections, all made NOW because nothing has been scored yet. Adding after a result would break the freeze; adding before the first run does not. Make these changes, re-freeze, and note the amendment date in `docs/compare-spec.md`.
  1. D (coverage) is not a fair win as defined. A handwritten SDK often omits internal or deprecated operations on purpose, so a lower vendor number can be curation, not a defect. Keep the measurement, but report it as a fact with that caveat in the cell, and never phrase it as beating them. Where the omitted operations are identifiable, say how many look deliberate.
  2. MISSING AXIS, ecosystem. Community answers, third-party examples, tutorials, and StackOverflow presence are a real part of choosing an SDK and we have none of it. We lose this to every family including the free generator. Add it as K, measured as something countable (public repos importing the package, issues answered, docs pages), and expect to lose to all six.
  3. MISSING AXIS, interface stability over time. A handwritten SDK keeps its method names for years. Ours changes whenever the naming policy changes, which just happened in the semantic campaign. That is a genuine cost a customer pays and it belongs on the scorecard. Add it as L, measured as the share of method names that change between two versions of the generator on the same spec, and compare against the vendor's own rename rate across their last releases. Expect to lose to handwritten-mature.
  With K and L the list is twelve, and at least five axes now have an expected loss. That is the shape of an honest scorecard.
- MB 11/13 WAS AN ARTIFACT AND IS VOID. The shared 60-line cap put errors first; after S4 our error block grew to about 44 lines, so reviewers saw the error tree and almost none of the resource. The rule was changed once to 30 resource + 30 error on both sides, shortfalls recorded, no backfill. Every pair was re-run, including the ones we had won. Honest MB is 2/13 (K14 3/13, K15 2/13, voided 11/13). Wins: adyen, resend. Handwritten votes: 1 ours / 30 vendor / 8 unsure. Do not change the excerpt rule or the prompt again after seeing 2/13. The voided run is in `experiments/benchmark/s7/void-11-13/`.
  The honest number landed well below 11. That is the finding. Say 2/13 in the same sentence as the voided 11/13. Cause 4 (the uniform template reads as machine output) is still open.
- MN HEADLINE IS THE WRONG NUMBER (fix before S7 closes). Held-out MN is reported as 123/2451 = 5.0 percent, but that denominator is dominated by OpenAI and Cloudflare, which are Stainless output. S3 deliberately excluded Cloudflare's `post`/`put` leaves from training because we do not want to imitate another generator, so scoring ourselves against those same names is inconsistent: we are penalised for not matching conventions we chose not to learn.
  The meaningful number is already measured and buried in the log: Stripe, handwritten, held-out, 107/549 = 19.5 percent. Report MN as three numbers with the handwritten one first: handwritten 107/549, generated families separately, blended last with a note that the blend mostly measures resemblance to other generators. Update the metric table, `docs/semantic-spec.md`, and any public copy the same way. Do not delete the blended number; demote it.
- S7 IS CLOSED. Honest MB is 2/13 after the one-time 30+30 excerpt rebalance. The voided 11/13 measured the error tree. Cause 4 is still open. Do not retune the panel.
- S1 STOP REVIEWED AND ACCEPTED. Stopping was correct: the paired corpus has no handwritten and no Stainless family, so deriving naming rules from it would have learned Kiota and Speakeasy conventions. Reporting 0/1398 instead of shipping a rule is exactly the discipline this campaign asked for.
  The blocker is diagnosed and the fix is in hand. `adapt` introspects the RUNTIME export tree, which is blind to lazy resource getters, plugin registries, and proxies. That is precisely how the handwritten family is built, which is why stripe mapped 0/621, twilio 0/197, slack 0/174, zendesk 0/629 and github 1/1221 while flat generated clients mapped fine (plaid 351/351, polar 186/186, asana 247/249).
  The names are not missing, they are in the type declarations. Verified by the reviewer: `stripe/esm/resources/Customers.d.ts` declares `retrieve`, `create`, `list`, `update`, `del`, and the package ships 482 `.d.ts` files. We already have a declaration parser from the types-only work (`parsePublishedTypes` in `src/types-only.ts`).
  UNBLOCK S1 this way, then resume the campaign:
  1. Add a declaration-based extractor to adapt: when the runtime walk yields zero or few methods, parse the package's `.d.ts` tree for interface and class members, and build the namespace path from the file and interface structure. Reading declarations executes no package code, so it is also the safer path; prefer it generally and keep the runtime walk as a fallback.
  2. Re-pair the eight zero-mapped vendors. Report mapped-over-ops per vendor again so the gain is visible.
  3. Only if the handwritten family then has real pairs on both sides of the split, continue to S2. If it still does not, stop again and say so; do not lower the bar to proceed.
  4. Do not re-declare the split to fit the new pairs. The split rule is frozen; apply the same rule to whatever pairs exist.
- K12.5 reviewed and accepted, with one attribution correction that must reach the report and the public copy. The cluster table is honest and was published before the fixes, and the fixes are real (reference server `notFoundStatus` prefers 404 when the spec lists it; `captureValue` finds an id inside a list envelope). But look at what the clusters were: A (11), B (6) and C (3) are OUR scenario generator and OUR reference server being wrong, not the generated client drifting. Only D, E, F and G (5 of 25) were generator defects. So the jump from 15/24 to 22/24 and 7/23 to 18/23 is mostly us fixing our own measurement, and it means the kit was already better than the earlier number implied. Say exactly that. Do not let any copy read as "the kit improved by 30 points this cycle".
  Consequence for the metric: M3C conflates two things, whether the kit is correct and whether our harness can drive that API. Split the reporting from now on: for each failure state whether the cause was in the generated surfaces or in the harness. A harness bug is worth fixing and worth counting, but it is not evidence about the product a customer receives.
- K12.5 SKIPPED TWICE. It is not in the gate table and no cluster analysis exists. K13 ran instead, and K14 is being planned. STOP. Do K12.5 NEXT, before K14. It is the highest-value work left: the kit fails claim 1 on 9 of 24 small specs and 16 of 23 mid specs, and nobody has looked at WHY as a group. Add the row "K12.5 conformance failure clustering | open" to the gate table now so it cannot fall out again, then work it: first failing claim and exact error for each of the 25 named specs, cluster by root cause, publish the counts BEFORE fixing, fix in descending count order with a regression test per cluster, re-run both bands after each cluster, then sample the 100-plus band. K14 waits. Reordering instructions from STEERING are as binding as in-gate ones.
- PRIORITY CHANGE (reviewer, binding). The band curve is the campaign's most important result: 15/24 on <=30 ops, 7/23 on 31-100 ops, 51 specs over 100 ops unrun. A kit that cannot produce a passing client for most mid-size APIs cannot be sold, no matter how it scores on taste or whether it has async. So the next gate is NOT K13 or K14. Insert K12.5 CONFORMANCE FAILURE CLUSTERING and run it first:
  1. Take the 25 named failures (easy band: petstore-expanded, met-norway, nasa-apod, apis-guru, onepassword-connect, paypal, petstore3, petstore, assemblyai; mid band: coingecko, discourse, n8n, noaa-weather, wikipedia-rest, algolia-search, webflow, postmark, tvmaze, deepgram, httpbin, notion, replicate, beehiiv, attio, kit). For each, record the FIRST failing claim and the exact error.
  2. Cluster by root cause, not by spec. Expect a handful of causes to explain most failures. Publish the cluster table with counts before fixing anything, so the fix order is auditable.
  3. Fix clusters in descending count order. Each fix lands with a regression test on the spec that produced it, and the whole band re-runs after each cluster so we see the number move.
  4. Then run the 100-plus band at least as a deterministic sample, so the third point on the curve exists.
  Exit: both measured bands improved with the cause of every remaining failure named, and a third band point recorded. K13 and K14 resume after that.
- K12 CLOSED WITH ONE ITEM SKIPPED. The M3C scope steering required a second size band before K12 closed; it was not run, so the only conformance number we have is still the easiest 24 specs. Do this before K14, ideally before K13: run M3C on the 31 to 100 operation band, record it next to 15/24, and put both in the report and in any public copy. Do not close the campaign with a one-point curve. If the larger band is much worse, that goes in limitations as a finding, in the same sentence as the easy number, not in a footnote.
- M3C scope discipline (binding for K11, K12, and any public copy): 15/24 is the EASY end of the corpus, specs with 30 operations or fewer. The 74 larger specs, which is where the hard failures live, were not run. Never write "M3C 15/24" without the qualifier "on the 24 corpus specs with 30 or fewer operations; 74 larger specs not yet run". Before K12 closes, run at least one more size band (for example 31 to 100 operations) so the report shows the shape of the curve rather than only its easiest point. If the larger band is much worse, that is the finding and it goes in limitations, not in a footnote.
- TARGET SET BY THE FOUNDER: win the blind panel on EVERY pair. Not a median, not a majority. Add metric MB = pairs where reviewers ship ours, over pairs tested. Today MB is 1/5 at best (Stripe split, four losses). Target MB = all pairs.
  Panel design, fixed BEFORE the next run so results cannot be shopped:
  1. The vendor list is frozen now and includes the hardest cases, not a friendly sample. Fifteen pairs: Stripe, OpenAI, Anthropic, Twilio, Plaid, Cloudflare, Square, Adyen, Polar, Shopify, Zendesk, Linear, Resend, Clerk, DigitalOcean. Any vendor dropped must be dropped for a stated mechanical reason (no public spec, or no published TS/Python SDK) and the reason recorded. Never drop a vendor because we lose to it.
  2. Excerpt selection is mechanical, never curated: for each pair take the resource module for the first resource in alphabetical order plus the error type, from both sides, truncated to the same line count. Record the selection rule's output in results.json so anyone can reproduce it.
  3. At least three reviewers per pair, reviewers of different models. Report per-reviewer scores and the spread, never only a mean. Ask each reviewer which sample is hand written and why; if they identify ours above chance, that is the headline finding.
  4. Every loss is written into a "why they preferred the vendor" taxonomy with the reviewer's own words. Reasons that generalize become new dx-spec rules with checks. Reasons that do not generalize are recorded as taste and left alone.
  5. Never tune the panel, the excerpt rule, or the reviewer prompt after seeing a result. If any of them is wrong, say why in the open, change it once, and re-run every pair with the new setup, including the ones we had already won.
  Reality note for the record, not an excuse: these are SDKs polished by humans over years. Losing some pairs is the expected outcome of an honest run. The campaign's job is to make every loss have a named, fixable reason.
- FOUNDER DIRECTIVE (2026-08-21): optimize for nothing but being the best generated output. Do not trade correctness for convenience, and do not pick a Python floor to avoid work. Concrete consequences, all binding:
  1. Python floor is a configuration, not a compromise. Add `python.floor` to lockstep.yaml, default "3.9". On a 3.9 floor emit `Optional[X]` and `Union[...]` EVERYWHERE, including annotation positions: `from __future__ import annotations` only defers evaluation, and any consumer calling `typing.get_type_hints` (pydantic does) re-evaluates the string and raises on 3.9. On a 3.10+ floor emit `X | None`. The generated `pyproject.toml` declares a matching `requires-python`.
  2. Never resolve the interpreter through bare `python3`. This machine has 3.9.6 (Xcode) and 3.14.6 (homebrew) and `python3` resolves differently per shell; that ambiguity is what hid the bug. uv 0.11.26 is installed. Pin explicitly: `uv python install 3.9 3.13`, then `uv run --python 3.9 ...` and `uv run --python 3.13 ...`.
  3. The Python surface is tested on BOTH ends of the supported range: import the generated module, touch every declared name, call `typing.get_type_hints` on every generated TypedDict, and run the four claims. A pass on one interpreter is not a pass.
  4. NEW NORTH STAR, replacing "beat the exemplar rubric median": win the blind panel. Today reviewers ship the vendor in four of five pairs. The rubric is a floor, not the goal. Every remaining DX cycle targets the reasons reviewers preferred the vendor. Extract those reasons from the K10 reviewer replies, write them as new dx-spec rules if they generalize, and re-run the panel at the end. Report the panel result as the headline number in K12, above the rubric.
- ROOT CAUSE of the five-way claim-1 failure, and the gate change that prevents the class (reviewer, binding, do this inside K10.5):
  Diagnosis: `src/generation-lab.ts` checks Python with `ast.parse` only. `X | None` is VALID SYNTAX on 3.9 and fails only when evaluated, so the lab's 98/98 py_compile never touched this. Two emission sites evaluate at import time on 3.9: `src/generate.ts` module-level aliases (`Name = <type>`) and the functional `TypedDict("Name", {...})` fallback used when a key is not a valid identifier (that is why Stripe and Cloudflare broke). `from __future__ import annotations` does not help either site because neither is an annotation.
  1. Emit for a declared floor. Write the floor in DECISIONS.md. This machine runs 3.9.6, so unless you declare 3.10 and document it, emit `Optional[X]` and `Union[...]` at those two sites.
  2. Replace the lab's parse check with an IMPORT check: run the generated module on the floor interpreter, import it, and touch every name it declares. Parse is not execution. Keep the parse check as a fast pre-filter if you like, but it no longer counts as py_compile.
  3. Raise the ratchet: M3 currently means "98 specs compile", which says almost nothing about conformance. Add M3C, the share of corpus specs where `lockstep check` passes all four claims against a reference server built from that same spec. Run it over the corpus (sample if runtime forces it, but say the sample size and pick it deterministically, never cherry-pick). Expect M3C to be far below 98 on the first run. That drop is the point: it is the first honest number. Record it and let K11 and K12 quote it.
- INSERT K10.5 BEFORE K11 (reviewer, binding). K10 proved claim 1 fails on all five real specs. DECISIONS.md forbids selling a kit whose conformance suite does not run, so packaging a deliverable now would package a broken promise. Fix the four named breaks, each with a regression test on a slice of the real spec that produced it:
  1. Generated Python emits PEP 604 `X | Y` inside TypedDict annotations and blows up at runtime on 3.9 (`unsupported operand type(s) for |`). Seen on Stripe and Cloudflare. Decide the floor version, write it in DECISIONS.md, and emit accordingly (`Optional[X]` / `Union[...]`, or a documented 3.10 floor). Prove it by executing on the lowest supported interpreter, not by reading the file.
  2. Polar: `NameError: BenefitCustom` at runtime. A referenced type is not emitted or not forward-declared. Fix emission and add a test that imports the generated module and touches every declared name.
  3. Square and Adyen: envelope drift on create. The generated client disagrees with the reference server on the response wrapper. Name the rule and fix it in one place.
  4. After the fixes, re-run the whole K10 benchmark and update the report. Do not hand-patch a slice to make one pair green.
  Exit: `lockstep check` passes claim 1 through claim 4 on all five vendor slices, and the benchmark report says so with fresh numbers.
- K13 consequence (do not forget at close): the async Python client did not exist during K10, so the benchmark's Python column covers sync only. After K13 lands, re-run the K10 scoring and the four claims for the Python surface and update `experiments/benchmark/REPORT.md`. Do not let the final report imply async was benchmarked when it was not.
- K10 read by the reviewer: the honest result is that we win the regex rubric on all five and LOSE the blind panel on four of five, and claim 1 fails on every real pair. That is the finding, not a footnote. K11 and K12 must not describe the kit as beating hand-written SDKs. The defensible sentence is that the kit ships proof no generator ships, and that on real specs the proof currently fails, with a named list of why. Fix what is fixable in K11; write the rest into limitations.
- K10 blind panel integrity: stripping vendor names is not anonymization. Machine-generated code announces itself through uniform comment style, identical method shapes across every resource, and a generated-by banner. Before sending an excerpt: remove banners and file headers, pick excerpts of comparable length from a comparable part of the surface (one resource module plus the error type, not our whole client against their fragment), normalize brand identifiers on BOTH sides, and never tell the reviewer that one sample is generated. Ask the reviewer to state which sample they believe is hand written and why; if reviewers identify ours at well above chance, report that as the finding rather than burying it. Also report the per-reviewer spread, not just the mean, and keep the raw prompts and replies as artifacts.
- HUMAN DECISION on async Python (supersedes the K5 sync-only line, now written in DECISIONS.md): the kit ships BOTH sync and async Python clients, both proven with the same wire tests. Do not reopen this mid-K10. Add it as gate K13 after K12: async client generated from the same IR, retries/idempotency/timeout/last_response proven against a real server exactly as the sync client is, PY rubric scored for both, and `lockstep check` covering the async surface too. Sync stays as the default import.
- K5 hold: sync-first is fine to build now (it is a prerequisite either way), but do NOT write "sync only, permanently" into DECISIONS.md as a settled product decision. Async Python is a gestalt API-shape call for the human, not the agent: the product sentence is agent readiness, and Python agent runtimes are mostly async. Record it in DECISIONS.md as "sync shipped first, async pending a human decision" and put the async question in BLOCKED. Build sync, prove sync, move to K6.
- TS-05 (K4.2) money-path caution: the Idempotency-Key must be IDENTICAL across every retry attempt of the same logical call, and different between two distinct calls. A key regenerated per attempt is worse than no key: it converts a safe retry into a double execution. The test must assert the two attempts carry the same value, not merely that the header exists, and must assert two separate calls differ. Also let the caller supply their own key (derived from their event id) and never overwrite it.
- K3 reviewed and accepted: poison test per rule, accounting test, and a real-HTTP null test. One reporting fix: MI is incident-weighted, so 54/60 = 90 while rule-level is 8/10 = 80. Report both numbers wherever MI appears, in CAMPAIGN.md and in any public copy. A single weighted number hides which capability is still missing.
- K1/K2 reviewed and accepted. The kind taxonomy, the applicability rules, and scoring exemplars from really installed packages (stripe 22.5.0, polar 0.49.0, cloudflare 7.1.0, square 45.1.0, adyen 32.0.0) are the right shape. MD 53 vs ME 81.4 is a credible gap.
- BINDING for K4 through K8: the rubric checks in `src/dx-score.ts` are regex predicates over source text. They can be satisfied by emitting an identifier that does nothing. Never close a rule that way. Every rule you close must land with a behavioral test that fails if the feature is removed: raw response actually reachable from a Harbor call (TS-10), a retry actually observed on the wire with a delay and a Retry-After honored (TS-03/TS-04), an idempotency key actually present on the second request (TS-05), a timeout actually aborting (TS-06). A rising dx-score with no behavioral test behind it is teaching to the test, and it is a campaign failure, not progress.
- When a behavioral test proves a feature the regex cannot see, strengthen the checker rather than leaving the score wrong. Say so in the work log.
- Noted, no action required: some TS checkers key on vendor identifiers (StripeCardError, POLAR_ACCESS, CLOUDFLARE_API). That biases the score toward exemplars and against us, which is the safe direction. Do not add Lockstep-specific identifiers to any checker; that would flip the bias in our favour.
- Prior campaign STEERING still binds (adapt sandbox, no trailer rewrite mid-run). Rubric first, then scores. Do not tune a rule after seeing Lockstep fail it. Same scoring path for us and the five exemplars.

### BLOCKED

None.

### Attempt

K15: turn K14 taxonomy items 1-4 into dx-spec rules with checks and emit them from the generator, then re-run the frozen 13-pair panel with the same excerpt rule and prompt. This should move MB from 3/13 toward all pairs.

### Work log

- kit-start: appended this section. MD/ME/MC/MI unset. M1 43/30. M3 98/98/98. M4 181. K1 open.
- K1: `docs/dx-spec.md` written before any Lockstep output was scored. 54 rules, 6 surfaces (TS 14, PY 8, CLI 8, MCP 8, DOC 8, PKG 8). 51 automatable, 3 human-only. 7 opinion rows (Zod-on-response, Resend `{data,error}`, Polar import-path version, gh field lists, etc.) stay out of the 70 floor. Applicability: score only surfaces that exist, so Adyen is not failed for missing CLI. Evidence from sandbox installs of Stripe, Square, Adyen, Polar, Cloudflare, Vercel, OpenAI, Anthropic, Plaid, Twilio, Resend, Clerk, Linear, Shopify plus published DX writing. MD/ME still unset. M1 43/30. M3 98/98/98. M4 181 green. `23b0b28`.
- K2: `dx-score` scores a directory rule by rule. Same path for kits and exemplars. Scoring set is five local specs (harbor, widget, polar-slice, pokeapi-slice, sse), not the 98-spec compile lab. MD 53. ME 81.4 on stripe@22.5.0 87, @polar-sh/sdk@0.49.0 78.3, cloudflare@7.1.0 87, square@45.1.0 82.6, @adyen/api-library@32.0.0 72.2. First pass had Polar/Square/Adyen under 70 because `client.ts` counted as a CLI and README `YOUR_API_KEY` failed DOC-02. Those were harness and check-line bugs, not Lockstep retunes. Clarified in `docs/dx-spec.md`: migrate-only bins are not a CLI; TS-03/TS-04 N/A with no retries; DOC-02 allows named placeholders; DOC-07 N/A when the page does not claim output. Harbor fail list is the K4-K8 work order. M1 43/30. M3 98/98/98. M4 188. `c124895`.
- K3: 60 of 100 incidents are codegen-expressible. 40 excluded (spec-vs-live, Go/Java, webhooks, Realtime, binary format). 10 rules, each with a poison test. Harbor passes 8. Fails IR-01 (no Retry-After) and IR-08 (nullable phone not `| null`). MI incidents 54/60 = 90. MI rules 8/10 = 80. Null-clear PATCH keeps `rating: null` on the reference server. M1 43/30. M3 98/98/98. M4 193. `522a2ce`.
- K4.1: nullable IR fields emit `| null` / `| None`. Generated TS retries honor `retry-after-ms` and `Retry-After`, apply jitter when those are absent, and take `maxRetries` on the client and on one call. Wire tests: second GET after 80ms, `maxRetries: 0` stays at one hit, per-request 0 overrides client 3. IR-08 checker now requires the field type line to contain `| null`. MD 53 → 57.4. ME 81.4 unchanged. MI incidents 60/60 = 100, rules 10/10 = 100. Harbor still fails TS-02 TS-05 TS-06 TS-10 TS-14. M1 43/30. M3 98/98/98. M4 198. `6e8974b`.
- K4.2: named `AuthenticationError` / `RateLimitError` / `BadRequestError` / `TimeoutError` from live 401/429; unsafe calls retry with one `Idempotency-Key` per call (caller key wins, two calls differ); `timeout` plus `AbortSignal` abort a hung GET; `lastResponse` after a Harbor GET; JSDoc from every spec summary. IR-01 now requires `headers.get("retry-after")` so `RateLimitError` cannot fake the header. IR-06 ignores `randomUUID`. MD 57.4 → 67.4. ME 81.4 unchanged. Harbor TS 100 vs exemplar TS median 84.6 (75 / 75 / 84.6 / 91.7 / 91.7). sse still fails TS-07. Harbor e2e compiled and executed. K4 closed. M1 43/30. M3 98/98/98. M4 203. `2b2c647`.
- K5: DECISIONS.md first: generated Python is sync urllib. No AsyncClient until a customer pays and the harness runs both. Then the generator got Retry-After plus jitter, `max_retries`, env `LOCKSTEP_TOKEN`, `last_response`, named errors, one Idempotency-Key per unsafe call, and a timeout that raises `TimeoutError` (including Python 3.9 `socket.timeout`). PY-04 checker now requires Retry-After and jitter and a retry cap, not one of the three. Harbor PY 7/7 = 100. sse still fails PY-03 and PY-05. MD 67.4 → 73.9. ME 81.4 unchanged. MI incidents 100 (60/60), rules 100 (10/10). M1 43/30. M3 98/98/98. M4 211. `6a951a6`.
- K6: generated CLI emits bash/zsh/fish/powershell completion that names Harbor resources. `completion bash` exits 0 with only the script on stdout. `--json` is compact and equals `JSON.stringify` of the same SDK call on the Harbor reference server (get and list). Two identical CLI gets match. A 401 exits 1 with a JSON error on stderr. CLI-05 checker now requires `complete -F` / `compdef` / fish / PowerShell, not the word completion. DECISIONS.md K5 wording corrected: sync shipped first, async pending a human decision (BLOCKED). Harbor CLI 7/7 = 100. MD 73.9 → 76.1. ME 81.4 unchanged. M1 43/30. M3 98/98/98. M4 215. `5cc3cef`.
- K7: kit root `AGENTS.md` names `lockstep check` and `lockstep generate`. `callTool` returns `isError: true` on a Harbor 404 and throws for unknown tool or missing code. Execute JSON equals the SDK for customer get and list (claim 3). Search for a missing operation id returns empty. Harbor bakeoff 20/20. Polar-slice bakeoff 10/10 on the reference server. Resource namespaces bind methods from the prototype so a Polar `health` resource cannot shadow `health()`. MCP-02 now counts the `tools` array, not every `"name"` in `mcp.ts`, and fails only when tools grow on a spec larger than 15 operations (pokeapi and sse were false fails). MCP-08 requires `isError: true`. Token budget: Harbor 277, fat-2000 275. Harbor MCP 8/8. MD 76.1 → 81.3. ME 81.4 unchanged. M4 220. `dff8aec`.
- K8: generated README uses a seed get (`customer_1` / `user_1`), documents the JSON the reference server returns, and labels Go unrunnable. `docs-run` compiles TypeScript and Python, hits HTTP, and compares printed JSON to that block. Harbor 2/0, polar-slice 2/0, pokeapi-slice 2/0. A lied `customer_missing` example fails. An unlabeled Go fence fails as a skipped example. DOC-05 now reads the first snippet constructor (`new ClassName`), not the first `export class` in the file (that was ApiError and a false fail). DOC-08 requires an `unrunnable` label and a JSON block on live TypeScript fences. The checker cannot run HTTP; the suite does. exampleValue caps recursion so a Node-to-child schema cannot blow the stack. MD 81.3 → 85.8. ME 81.4 → 81 (82.6 / 78.3 / 91.3 / 79.2 / 73.7). Every exemplar still >= 70. Harbor remaining fails are PKG-*. MC 3 of 4. M4 226. `2086ed4`.
- K9: `lockstep check` now proves all four claims on one reference server and names which claim failed. Harbor, polar-slice, pokeapi-slice, and Jikan are green. A CLI print lie fails claim 2. A `customer_missing` README fails claim 4. Leftover `ci/lockstep.yml` (and `examples/github/lockstep.yml`) keep `pnpm lockstep check`. wrapList now uses the spec collection key (`$.results` for PokeAPI), and seed ids follow the get schema type (integer 1, not `pokemon_1`). The 98-spec generation lab still runs claim 1 only. MC 4 of 4. M4 231. `9be405e`.
- K10: generated from the five public specs (Stripe 621, Polar 186, Cloudflare 3334, Square 334, Adyen 28 ops), scored a 16-op slice against the installed packages, ran the four claims on the reference server, and sent anonymized excerpts to opus, sol, and grok. Rubric: we win all five (100 / 84.8 / 91.7 / 87 / 86 vs 82.6 / 78.3 / 91.3 / 79.2 / 73.7). That column is regex. Proof: claim 1 fails every pair (Python TypedDict `|`, Polar `BenefitCustom` undefined, Square/Adyen envelope drift). Blind panel: Polar, Cloudflare, Square, Adyen ship the vendor; Stripe is split. MD 85.8 is above the exemplar median 79.2 and is not a taste win. Report in `experiments/benchmark/REPORT.md`. M4 236. `65ca52a`.
- K10.5: claim 1 through claim 4 pass on all five vendor slices against the reference server (stripe 16, polar 16, cloudflare 16, square 16, adyen 12). Floor is `python.floor` default 3.9: emit `Optional`/`Union` at aliases and functional TypedDict, pin via `uv run --python`, import the module and run `get_type_hints` on every TypedDict. Objects emit before aliases so Polar `BenefitCustom` exists. Named inlines are topo-sorted. Self-referential aliases quote the name. Path segments use `_urlquote` so Stripe's `quote` TypedDict cannot shadow urllib. GET/HEAD never send a body. Reference examples: expandable unions prefer the scalar id; required keys missing from `properties` still get a string; discriminator tags stamp only the picked variant; `listItemsPath: $` on an object singleton does not stuff rows into `errors`. IR-05 accepts `JSON.stringify(payload)`. Rubric ours 91.7 / 84.8 / 91.7 / 87 / 86.7 vs theirs 82.6 / 78.3 / 91.3 / 79.2 / 73.7 (Stripe 100 → 91.7 after GET-body/slice). Panel not re-run. M3C 15/24 on every scored-corpus spec with ≤30 ops (24 of 98). Failures: petstore-expanded, met-norway, nasa-apod, apis-guru, onepassword-connect, paypal, petstore3, petstore, assemblyai. 74 larger specs not sampled. MD 85.8 unchanged. M4 248. Report in `experiments/benchmark/REPORT.md`. Sample in `experiments/generation/results.partial.json`.
- K11: `lockstep generate` writes the customer folder from a cold spec: surfaces, `openapi.yaml`, `lockstep.yaml`, `ci/lockstep.yml`, README ownership/regenerate/maintenance/limits, AGENTS commands. A stranger can `lockstep generate` again from that folder. Cold Notes fixture (never configured) passes all four claims. Harbor stays green. `docs/gtm/sow.md` is the kit SOW: generate plus check plus drift, customer owns the code, no hosted plane, no taste win. Quotes M3C 15/24 and the four panel losses. M4 251.
- K12: README, limitations, MANUAL, install, getting-started, generate help, `docs/gtm/sow.md`, `docs/why-these-decisions.md`, and `apps/web/index.html` now say the kit is a folder they own plus four-claim proof. They quote M3C 15/24 and the panel losses. They do not say we beat a hand-written SDK. `python.floor` default 3.9 is in `docs/config.md`. Tarball path unchanged. M4 252.
- K12-band: M3C on every scored-corpus spec with 31 to 100 operations is 7/23. Pass: typesense, braze, youtube, google-drive, spotify, pokeapi, resend. Fail: coingecko, discourse, n8n, noaa-weather, wikipedia-rest, algolia-search (py import), webflow, postmark, tvmaze, deepgram, httpbin, notion, replicate, beehiiv, attio, kit. Easy band stays 15/24 on the 24 specs with 30 or fewer operations. 51 specs over 100 operations not run. Mid band is worse (7/23 vs 15/24). Public copy now states both bands in one sentence. Sample in `experiments/generation/results.m3c-31-100.json`. M4 253. `8b2594d`.
- K13: both Python clients from the same IR. Sync stays urllib and the default import. Async is `Async*` plus httpx. Same wire tests: named 401/429, Retry-After, one Idempotency-Key per call, timeout, cancellation, last_response, LOCKSTEP_TOKEN, path encoding. `lockstep check` runs async next to sync; removing the async class fails claim 1. Harbor PY 7/7 applicable (PY-05 N/A). Five vendor slices still pass claims 1-4 with async in the loop. Rubric Python column unchanged (91.7 / 84.8 / 91.7 / 87 / 86.7). Panel not re-run; REPORT says so. M4 261. `32cd521`.
- K12.5: clustered the 25 named misses before any fix (`experiments/generation/CLUSTERS.md`). A: list-to-get capture and incomplete path args. B+C: missing record is 404 when 404 is listed. D: Python pick skips a resource namespace. E: alias refs are quoted so cyclic unions import. F: list items keep their schema type. G: claim 4 reads a JSON string. M3C 15/24→22/24 on ≤30 ops, 7/23→18/23 on 31–100 ops. First 10 corpus specs over 100 ops: 7/10 (cloudflare, klaviyo, kubernetes, harbor-cncf, sentry, snyk, grafana pass). Remaining: nasa-apod, assemblyai, deepgram, beehiiv, notion, noaa-weather, attio, plus digitalocean path encoding and gitea Python syntax in the sample. Public copy states all three points in one sentence. The jump was mostly harness and reference-server measurement (A, B, C = 20 of 25). Only D, E, F, G were generator defects. M4 273. `363dc9c`.
- K14: frozen fifteen-vendor panel. Linear and Shopify dropped (no official REST OpenAPI). Anthropic kept via the official SDK `.stats.yml` spec URL. Excerpt rule: first IR resource alphabetically plus the error type, same line count, cap 60. One pre-score finder fix: skip package index and docs/tests, match trailing resource names, prefer `/errors/` files. Prompt asks which sample is handwritten. Reviewers: opus, sol, grok. MB 1/5 → 3/13 (plaid, zendesk, digitalocean). Handwritten: 4 of 39 votes named ours, 23 named the vendor, 12 unsure. Losses: named methods vs operation-id wrappers, per-method docs, domain error fields, the uniform generated stub. Taxonomy in `experiments/benchmark/k14/TAXONOMY.md`. K10 excerpts left untouched. M4 283. `071360c`.
- K15: K14 taxonomy 1-4 became TS-15 (visible signatures), TS-16 (house `@example`), TS-17 (branchable error fields), TS-18 (distinct subclasses). Generator emits named resource signatures, per-method examples, and typed error fields (`code`/`type`/`param`/`retryAfter`/`aborted`). Same excerpt rule and prompt, three reviewers. MB 3/13 → 2/13 (plaid, zendesk). DigitalOcean lost: error-first excerpt cut off the client, vendor fallback auth helper still looks more like a job. Handwritten: 2 of 39 named ours, 25 named the vendor, 12 unsure. Remaining losses: CRUD collapse vs domain verb, seeded example values, numbered type names, `unknown` unions, leftover operation ids. MD 85.8 → 86.9. ME 81 → 82.2 (Cloudflare fails TS-17; every exemplar still >= 70). Number went down. Taxonomy in `experiments/benchmark/k15/TAXONOMY.md`. K14 artifacts left untouched. M4 287. `646ae65`.

### Next gate ranking (after K15)

Ranked by (points the number moves) / (cycles it costs). The K15 MB cycle moved the number the wrong way, so do not spend the next cycle on another taste pass.

1. M3C remaining generator-attributed failures (nasa-apod, assemblyai, deepgram, beehiiv, notion, noaa-weather, attio, DigitalOcean path encoding, Gitea Python syntax). Harness-only leftovers stay labeled as harness. Highest value while four-claim green on real specs is still short of a sellable kit.
2. PKG-01 through PKG-05 and PKG-08, which fail on every scored kit.
3. MB leftovers from the K15 taxonomy (domain verb vs CRUD collapse, seeded examples, numbered types, unknown unions) only after M3C and PKG, or if a paying customer names taste as the block.

## Report campaign

Law: `docs/report-campaign-prompt.md`. Kit campaign law still binds. Kit gates stay paused.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| RS | report-spec sections with claim, measure, source, non-claim, reproduce | unset | 5/5 | 5/5 |
| RF | complete report folders on real targets | 0 | 0 | 3 |
| M4 | `pnpm check` | green (287) | green (291) | green |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| R1 report contract | closed | `docs/report-spec.md`: five sections, each with claim, measure, public source, non-claim, reproduce |
| R2 one command | abandoned | report product was rejected; this campaign does not run those gates |
| R3 IR-derived tasks | abandoned | report product was rejected; this campaign does not run those gates |
| R4 the page | abandoned | report product was rejected; this campaign does not run those gates |
| R5 three real targets | abandoned | report product was rejected; this campaign does not run those gates |
| R6 limits and pitch | abandoned | report product was rejected; this campaign does not run those gates |

### STEERING

- Read this section every cycle. Kit STEERING still binds. Do not resume kit gates until R6 closes.
- Public data only. GET only against live third-party hosts. Agent tasks run on a reference server, never on their production API.
- Do not send anything. Do not draft outreach.
- A number may be missing. Print why. Do not invent it.
- Never tune a measurement after seeing a target's result.

### BLOCKED

- Free versus paid. Options: (1) the page is always free and public-data-only; (2) the page is free and a paid follow-up covers authenticated GET or a larger probe budget; (3) the page itself is paid. Unblocks: the founder picks one. This campaign does not price.
- Whether any report is ever sent, and to whom. Unblocks: the founder decides. This campaign does not draft outreach.
- Opening the repository or publishing to npm. Already blocked on the first campaign. Unblocks: a human decides.

### Attempt

R1: write `docs/report-spec.md` before any report command, with five sections that each name the claim, the measurement, the public source, the non-claim, and how to reproduce it. A parser test must reject a section that drops a field or depends on login.

### Work log

- report-start: appended this section. Kit campaign paused. RS unset. RF 0. R1 open.
- R1: `docs/report-spec.md` written before any report command. Five sections (surface, catalog, tasks, spec-wire, coverage). Each names claim, measure, public source, non-claim, reproduce. No public spec is a finding and stops. Tasks are a reference server, not their production API. Spec truth is GET only, cap 8, no credentials. Coverage runs only with `--sdk`. No composite score. Parser rejects a dropped field and a login-dependent source. Four-claim tests that flake at 20s under load now share Harbor's 40s budget. RS 5/5. RF 0. M4 291. `bba034f`.
- R2–R6 abandoned. The report product was rejected. Open gates that nobody intends to run are closed on this page. Kit ranking stays paused until a human reopens it.

## Semantic campaign

Law: `docs/semantic-campaign-prompt.md`. Kit and report campaigns stay paused. Report R2+ and kit ranking resume after S7.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| MN handwritten | Stripe held-out name agreement | remine (buried) | 107/549 (19.5%) | headline; handwritten family only |
| MN generated | held-out vs other generators | remine (buried) | stainless 16/288 (5.6%); speakeasy 0/19; other 0/1595 | do not imitate Cloudflare `post`/`put` |
| MN blended | all held-out names | 39/2451 (1.6%) after remine | 123/2451 (5.0%) | demoted; mostly other-generator resemblance |
| MNR | held-out role agreement | 1392/2451 (56.8%) after remine | 1468/2451 (59.9%) | measured |
| MB | blind-panel pairs that ship ours | 2/13 | 2/13 (11/13 void) | every pair |
| MD | DX rubric on our output | 86.9 | 86.9 | no regress |
| M3C | four-claim check by size band | 22/24 ≤30; 18/23 31–100; 7/10 first 10 over 100 | same | no regress |
| DET | generate twice, identical bytes | unset | pass | pass |
| M4 | `pnpm check` | green (291) | green (312) | green |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| S1 stratified corpus + baseline | closed | remine: 9801 pairs; handwritten and Stainless on both sides; split rule unchanged |
| S2 role pass | closed | six train-derived roles; residual is action; MNR 1468/2451 |
| S3 naming policy | closed | handwritten held-out 107/549 (19.5%); blended 39/2451 → 123/2451 |
| S4 domain error types | closed | NotFoundError 404, ConflictError 409, live HTTP tests |
| S5 per-method docs | closed | operationId plus @example on every method |
| S6 human overlay | closed | lockstep.yaml naming; DET pass |
| S7 re-measure | closed | honest MB 2/13 after 30+30 rebalance; 11/13 void; see s7/TAXONOMY.md |

### Declared vendor list (frozen before pairing)

Thirty candidates with a public spec URL and a published npm package. Shopify and Linear are recorded skips from K14. Split rule, frozen now: within each provenance family, sort vendor ids alphabetically; first ceil(n/2) train, rest test. Provenance is labeled from package evidence after install, then the split is applied. The split is not chosen by MN.

Train and test must each contain every provenance family when that family has two or more paired vendors. A family of one cannot sit on both sides; that is reported, not papered over.

| id | npm | domain |
| --- | --- | --- |
| adyen | @adyen/api-library | payments |
| anthropic | @anthropic-ai/sdk | AI |
| asana | asana | other |
| assemblyai | assemblyai | AI |
| auth0 | auth0 | other |
| box | box-typescript-sdk-gen | data |
| clerk | @clerk/backend | other |
| cloudflare | cloudflare | infrastructure |
| digitalocean | @digitalocean/dots | infrastructure |
| elevenlabs | @elevenlabs/elevenlabs-js | AI |
| github | @octokit/rest | devtools |
| gitlab | @gitbeaker/rest | devtools |
| intercom | intercom-client | communications |
| mailchimp | @mailchimp/mailchimp_marketing | communications |
| notion | @notionhq/client | data |
| openai | openai | AI |
| pagerduty | @pagerduty/pdjs | other |
| paypal | @paypal/paypal-server-sdk | payments |
| plaid | plaid | data |
| polar | @polar-sh/sdk | payments |
| replicate | replicate | AI |
| resend | resend | communications |
| sendgrid | @sendgrid/client | communications |
| slack | @slack/web-api | communications |
| square | square | payments |
| stripe | stripe | payments |
| twilio | twilio | communications |
| vercel | @vercel/sdk | infrastructure |
| workos | @workos-inc/node | other |
| zendesk | node-zendesk | other |

Skipped a priori: linear (GraphQL only), shopify (no official REST OpenAPI).

### STEERING

- Read kit STEERING. S7 is closed. Compare campaign is next. Kit ranking and report R2+ stay paused until C7.
- DETERMINISM IS A PRODUCT REQUIREMENT. No model in the generation path.
- Learn patterns, never copy vendor source or docs into emitted code.
- Train and test vendors are declared here. Do not re-split after seeing MN.
- Sandbox installs live under `/tmp/lockstep-semantic-<id>` with `--ignore-scripts`. Installing inside the repo is a defect.
- GET only against live hosts. No secrets on disk.
- If the paired corpus is under a few hundred rows, stop at S1.

### BLOCKED

- Any change to what DECISIONS.md calls law.
- Introducing a model into the generation path, even behind a flag.
- Publishing, opening the repository, or adding an execution language.

### Attempt

DONE. S1 remine through S7 are closed. Do not pad.

### Work log

- semantic-start: appended this section. Thirty vendors declared. Split rule declared. MN/MNR unset. S1 open.
- S1: thirty vendor jobs in `/tmp`/`$TMPDIR` with `--ignore-scripts`. Dataset `experiments/semantic/pairs.json` (2399 pairs). Split: within each family, alphabetical, first ceil(n/2) train. Families present: other (18 vendors), speakeasy-generated (polar train, vercel test). Handwritten 0. Stainless 0. DigitalOcean `@digitalocean/dots` is Kiota, not handwritten. Anthropic has no public OpenAPI. Mailchimp parsed to 0 ops. Linear and Shopify remain a-priori skips.
  Per-vendor mapped/ops: adyen 7/28, asana 247/249, assemblyai 10/10, auth0 4/469, box 3/294, clerk 5/212, digitalocean 446/659, elevenlabs 92/387, github 1/1221, gitlab 919/1749, intercom 1/231, notion 2/61, pagerduty 13/465, paypal 3/9, plaid 351/351, polar 186/186, resend 77/101, square 1/334, vercel 18/396, workos 13/217. Zero mapped after install: cloudflare 0/3334, openai 0/288, replicate 0/36, sendgrid 0/3, slack 0/174, stripe 0/621, twilio 0/197, zendesk 0/629.
  Baseline MN overall 50/2399 (2.1%), all 50 on Polar. Held-out MN 0/1398 (0%). Held-out MNR 98/1398 (7.0%). MN vs handwritten is undefined (no pairs). Campaign stops here. S2-S7 not started. Four K14 causes still open.
- S1 remine: declaration extractor in adapt. Stripe 549/621 handwritten, Slack 173/174 handwritten, OpenAI 288/288 Stainless, Cloudflare 3334/3334 Stainless. Split unchanged (slack/cloudflare/polar train; stripe/openai/vercel test). 9801 pairs. Remine held-out MN 39/2451, MNR 1392/2451. Corpus learnable. S2 opened.
- S2: closed roles list/get/create/update/delete/action from train counts. Residual is action. `docs/semantic-spec.md`. Held-out MNR 1468/2451.
- S3: role leaves from handwritten and Polar, not Cloudflare `post`/`put`. Nested join plus trailing-verb actions. Held-out MN 123/2451 (was 39). Stripe test 107/549. Slack train 124/173.
- S4: NotFoundError and ConflictError from 404/409 against a real server.
- S5: every method doc has operationId and an example. Claim 4 still owns example execution.
- S6: `naming` in lockstep.yaml. DET generate twice, identical bytes.
- S7: first score 11/13 is void (errors crowded out the resource). Excerpt rule changed once to 30+30, every pair re-run. Honest MB 2/13 (K14 3/13, K15 2/13). Wins: adyen, resend. Handwritten votes: 1 ours / 30 vendor / 8 unsure. Causes 1 and 2 closed in the product; leftover IR names still lose. Cause 3 partial. Cause 4 open. `pnpm check` 312.

## Compare campaign

Law: `docs/compare-campaign-prompt.md`. Semantic S7 is closed. Kit ranking and report R2+ stay paused until this scorecard exists.

The previous campaigns measured one axis against one opponent: a 30-line excerpt against handwritten SDKs. That panel stayed at 2 or 3 of 13 (11/13 void). This campaign freezes several opponents and several instruments before any new score.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| CF | frozen opponents with artifact, version, command | unset | 18/18 | C1 list, no extras |
| CI | frozen instruments with measure, computation, expected losers | unset | 12/12 | C2 list plus K and L; at least three expected losses |
| CB | B cells with per-task guess counts (or a skip reason) | unset | 18/18 docs-run; K10 slices run; vendor cells NOT COMPARABLE; B-model before 25/27, after 21/27 vs 27/27 | 6 families × 3 docs-run specs, then five K10 slices |
| MB | blind-panel pairs that ship ours | 2/13 (11/13 void) | S7 2/13; C6 1/1, 0/5, 0/2, 2/4 | per family in C6 |
| M4 | `pnpm check` | green (312) | green (353) | green |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| C1 opponent matrix | closed | `docs/compare-spec.md` lists 18 opponents; parser rejects a drop, an add, and an unpinned version |
| C2 instrument list | closed | twelve instruments; A must expect to lose to handwritten-mature; K and L added the same day from STEERING, not from a score |
| C3 task head to head | closed | vendor cells print NOT COMPARABLE; comparable lockstep/raw-fetch/openapi-generator kept, including the two raw-fetch losses; jar unblocks Harbor 7/7 |
| C4 mechanical axes | closed | D, F, G, H, I tables for 18 opponents from `compare-mech` |
| C5 freshness | closed | dated table 2026-08-22; 9 medians; 9 no number; method and limits in `experiments/compare/fresh/` |
| C6 panel per family | closed | MB 1/1, 0/5, 0/2, 2/4; S7 2/13 held; family 1 is Harbor vs openapi-generator-ts |
| C7 scorecard | closed | one page, every cell linked, limitations match |

### STEERING

- Read kit STEERING. The 11/13 panel is void. Honest MB is 2/13.
- Opponent list and instrument list freeze in C1 and C2. Do not add or drop after a result.
- Include axes we expect to lose. A scorecard of only wins is marketing.
- Mechanical selection. Record the rule. Do not curate after a look.
- GET only on live third-party hosts. Writes against a reference server, labeled.
- Do not edit an opponent artifact to make it lose. Documented defaults only.
- C1 and C2 are frozen. Do not add or drop an opponent or an instrument after a result. Do not rewrite an expected loser after a score.
- Expected losses already on the record: A, B, C, G, H to handwritten-mature; C and J to commercial-generator; I to no-sdk and free-generator. D, E, F we expect to win or to mark present/absent.
- C3: B is the surface walker on Harbor, polar-slice, and pokeapi-slice. Family 3 and 4 are skip on that set. A skip is not a win against handwritten SDKs. Do not add a vendor spec after seeing a score. The walker is not a model.

### BLOCKED

- Any change to DECISIONS law.
- A model in the generation path.
- Publishing, opening the repository, or adding an execution language.
- Stopping an axis because we do badly on it.

### Attempt

DONE. C7 is closed. Do not start compare content in a second pass. Parity P1 is next.

### Work log

- compare-start: appended this section. CF unset. C1 open.
- C1: `docs/compare-spec.md` freezes 18 opponents across six families. Versions pinned from already-installed kit/semantic copies where they exist; OpenAPI Generator 7.19.0 documented defaults; raw rule version raw-0.1. Parser rejects a drop, an add, and an unpinned version. Instruments wait for C2. CF 18/18. M4 318.
- C2: ten instruments A-J frozen with measure, computation, and expected losers. A must lose to handwritten-mature. A list that expects to win every axis is rejected. Harbor is the 12-op spec for J; Cloudflare is the large spec. CI 10/10. M4 321.
- C3 walker: B-walker on 6 families × 3 docs-run specs. Harbor: lockstep 7/7 (1 guess), raw-fetch 7/7 (1), openapi-generator-ts 7/7 (5). polar-slice: lockstep 5/5, raw-fetch 5/5, polar published 2/5. pokeapi-slice: lockstep 3/3, raw-fetch 3/3. Family 3 and 4 skip. Generator failed on polar-slice and pokeapi-slice. C2 amended with K and L and the D caveat. C3 stays open for K10 slices and B-model. CB 18/18. M4 329. Hash `40cfe0a`.
- C3 Polar driver: B now resolves vendor methods the way adapt does (declarations first, path+verb). Harness guard fails the cell if B binds under 80 percent of adapt-mapped methods. First Polar walker cell stays on the record: 2/5, 24 guesses, because the walker never drove Polar. Adapt re-run is still 2/5, now 0 guesses: `customers.get` / `list` / `create` were invoked; the three misses are Polar inbound validation against the polar-slice Customer. That is not a missing-method score. K10 slices run against the frozen kit artifacts (stripe 16, polar 16, cloudflare 16, square 16, adyen 12). Cloudflare published is a harness defect (6/16 bound). Adyen 32.0.0 has no documented reference-server URL; live TEST refused. Stripe published reached mapped methods (0/7). B-model subset declared: Stripe K10, lockstep vs stripe@22.5.0, same tasks; not executed, no model key. Hash `2745614`.
- C3 steering and C4: vendor B/G/H cells on a spec-derived reference server print NOT COMPARABLE, not a score, skip, or zero. Polar walker 2/5 and adapt 2/5 stay as history. Comparable lockstep vs raw-fetch kept, losses first: polar 2/5 vs 3/5, square 2/6 vs 3/6; wins stripe 6/7 vs 2/7, cloudflare 3/6 vs 2/6, adyen 4/5 vs 1/5. OpenAPI Generator 7.19.0 runs from the jar, documented defaults. Harbor og 7/7 (5 guesses). polar-slice, pokeapi-slice, and the K10 slices fail the jar on spec validation or emit load; recorded, not emptied. `compare-mech` writes D/F/G/H/I for all 18 opponents. Fair vendor comparison is the audit path. M4 343. Hash `773ef59`.
- B-model: declared subset held (K10 Stripe, lockstep vs stripe@22.5.0, same tasks). Driven with the K14 panel as subagents, not a scripted API call. Client A is stripe, Client B is lockstep (`sha1("stripe")[0] % 2`). Naming only. Lockstep 20/21 (1 wrong guess: opus cursor `customers.listAll`), stripe 21/21 (0). Expected loss to handwritten-mature. Adapt mapped create to `customerSessions.create`; grade used `customers.create` from the excerpt. C4 already closed. Not starting C5. Hash `d768848`.
- listAll key: kept `list`. The task is "Follow the cursor to the next page." The walker calls `list` twice with the cursor. `listAll` walks every page and hides the cursor. That is a different job. Two similar names cost a guess. Stripe was not re-run.
- Slack B-model: declared before the run. Handwritten artifact exists (`@slack/web-api@8.0.0`). K10-style slice, empty prefer, IR order. Client A slack, Client B lockstep (`sha1("slack")[0] % 2`). Two tasks (list-filter, cursor). Lockstep 5/6 (opus cursor `adminAppsApproved.listAll`), slack 6/6. Same key decision. Combined declared sample: lockstep 25/27, handwritten 27/27. Seven Stripe tasks plus two Slack tasks, three agents, names only, no HTTP. Do not widen further.
- C5: `compare-fresh` GET-only. Pair when release notes or version name the change. Fewer than two pairs is no number. Nine medians: polar 0, openai 378.5, cloudflare 0, anthropic 134, stripe 0, slack 43, resend 73, clerk 14, adyen 6. Nine no number: openapi-generator-ts, openapi-generator-py, digitalocean, twilio, octokit, plaid, raw-fetch, raw-requests, lockstep. Lockstep Harbor generate 11ms. Method and limits in `experiments/compare/fresh/`. C6 not started. M4 345. Hash `985bce2`.
- pager rename + C6: corpus first (722 handwritten pairs, 0 pager leaves; slack+octokit `paginate`). Primary is `paginate`; `listAll` deprecated one version. B-model after, same agents/A/B/key: Stripe 17/21 vs 21/21, Slack 4/6 vs 6/6, combined **21/27 vs 27/27** (before **25/27**). Remaining miss: `paginate` on follow-the-cursor, plus two Stripe create-read omissions of `get`. Product changed because of the measurement. C6: family 1 Harbor vs openapi-generator-ts 1/1; S7 slice family 2 0/5, family 3 0/2, family 4 2/4. S7 2/13 held. C7 not started. C5 freshness caution for C7: Stripe/Polar/Cloudflare already same-day; do not print 11ms next to vendor median days. M4 349. Hash `bdcdee8`.
- C7: `experiments/compare/SCORECARD.md`. B-model above the panel with both 25/27 and 21/27. Vendor B/G/H on a spec-derived server print NOT COMPARABLE. Comparable walker losses kept: polar 2/5 vs 3/5, square 2/6 vs 3/6. Freshness keeps no-number cells; lockstep days cell is no number. C, K, L not run. J is Harbor plus the K10 Cloudflare slice, not the 3000-op spec. Honest S7 wins in limitations are adyen and resend. The pager rename stays on the record as a refuted product change; this cycle did not revert it. M4 353. Hash `c2fdebe`.

## Parity campaign

Law: `docs/parity-campaign-prompt.md`. Compare C7 is closed. Kit ranking and report R2+ stay paused. Change the product, never the instrument. Learn patterns, never copy vendor source.

Primary goal: family 2 from 0/5 to at least 3/5. Secondary: report family 3 without chasing it.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| MB2 | panel wins against family 2 | 0/5 | 0/5 latest (P4 was 1/5, did not hold) | at least 3/5 |
| MB3 | panel wins against family 3 | 0/2 | 0/2 | reported, not chased |
| MBHW | decided votes naming ours as handwritten | 1/31 | 0/6 this P6 run; P5 0/3; P4 1/8; S7 1/31 | honest signal |
| MD | DX rubric | no regress | 86.9 (held) | no regress |
| M3C | four claims by size band | no regress | held on fixtures; no 24/23/10 corpus rerun | no regress |
| MN | handwritten naming agreement | no regress | held (held-out agree > 39) | no regress |
| M4 | `pnpm check` | green (349) | green (369) | green |
| DET | generate twice, identical bytes | holds | holds | holds |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| P1 structural diff | closed | twelve dimensions, five vendors, excerpts next to the table, no conclusions |
| P2 hypotheses | closed | ranked falsifiable list in `experiments/parity/HYPOTHESES.md` |
| P3 first cluster | closed | named params, no operationId in docs, no dummy resource examples; P1 table re-run |
| P4 family-2 re-run | closed | MB2 0/5 → 1/5; Polar only; picker not retargeted |
| P5 second cluster | closed | leftover name gone; MB2 0/5; Polar majority did not hold |
| P6 handwritten read | closed | MB3 0/2; stripe 1 ours / 2 vendor; twilio 3 vendor |
| P7 what parity bought | closed | `experiments/parity/REPORT.md`; limitations match |

### STEERING

- Read kit and compare STEERING. The panel stays frozen. Do not change the excerpt rule.
- Parity campaign is closed. MB2 latest 0/5 (P4 1/5 did not hold). MB3 0/2. Do not retarget pickers. Do not start a third cluster. Do not tune for family 3. Page: `experiments/parity/REPORT.md`.
- Vercel is the second Speakeasy, pinned `@vercel/sdk@1.28.21` under `/tmp/lockstep-compare-vercel`. It is not a C1 opponent. Do not substitute DigitalOcean.
- The frozen picker still matches Polar to a model type and Anthropic to a reexport. Record that. Do not retarget after a look.
- Two measured attempts per hypothesis, then stop.

### BLOCKED

- Any change to DECISIONS law, a model in the generation path, publishing, opening the repository, or adding an execution language.
- Abandoning an axis because we do badly on it.
- Any change that trades conformance for aesthetics.

### Attempt

Parity campaign closed. Next work is outside this prompt.

### Work log

- P1: `experiments/parity/DIFF.md`. Same generate path as K14: first alphabetical resource, 30+30, anonymized. First resources: openai `admin-api-keys`, cloudflare `access-application-scoped-policies`, anthropic `ack-beta-true`, polar `benefit-grants`, vercel `access-groups`. Polar file is a model type. Anthropic file is a reexport (fallback). Vercel install was `/tmp/lockstep-compare-vercel` with `--ignore-scripts`. No conclusions. P2 not started. Hash `7596855`.
- P2: `experiments/parity/HYPOTHESES.md`. Ranked before any emitter change. Cluster A (one mechanism): named param types, drop `operationId` from the visible doc, stop dummy examples. Leftover IR names wait. Overloads not observed. Return wrappers and property composition already ours. MB2 still 0/5. P3 not started. Hash `497e3df`.
- P3: cluster A in `generate.ts`. OpenAI param_style now matches the vendor (named). Polar list/paginate/listAll share `BenefitGrantsListParams` and no longer repeat the inline query. Vercel excerpt shows named query/body types; the frozen first-arg classifier still scores that cell as no parameter object because `get` starts with a path string. No `operationId` in resource docs. No dummy `name_1` examples. MD 86.9. Four claims green on Harbor and polar-slice. MN held-out still > 39. DET holds. M3C corpus not re-run (`generation-lab --only` would clobber nothing if used; we did not). MB2 still 0/5 (P4 not started). Hash `5d6430d`.
- P4: family-2 panel, same prompt, opus/sol/grok. MB2 **1/5** (baseline 0/5). Win: polar, all three shipped the paginate surface; the vendor excerpt is still a model type. Losses: openai 3-0 vendor; vercel 3-0 vendor; cloudflare and anthropic 1 vendor / 2 neither. Reviewers still name leftover methods (`ackBetaTrue`, `accessGroups` as update), numbered types, and vendor examples. MBHW this run 1/8 decided (Polar deprecation note). Do not retarget Polar or Anthropic. P5 earned. Hash `d4dcc06`.
- P5: H-idents. Query string stripped from path segments used for naming. Anthropic first resource is `ack`, not `ackBetaTrue`. MN held-out > 39. DET holds. Four claims green. Family 2 re-run same prompt: MB2 **0/5**. Anthropic still lost (header bag vs a reexport). Polar 1 ours / 2 both, not a majority. Reviewers still name numbered types, `accessGroups` as update, and vendor examples. MBHW 0/3. H-idents falsified. No third cluster. Hash `eb5cbae`.
- P6: family 3 once, same prompt, no tuning. stripe and twilio, ours is B both. MB3 **0/2**. Stripe 1 ours (error subclasses) / 2 vendor (AccountLink types and docs). Twilio 3 vendor. MBHW 0/6. Frozen picker matched Stripe to AccountLink while ours is `quotes`. Do not retarget. Hash `279bd49`.
- P7: `experiments/parity/REPORT.md`. Limitations updated. Honest sentence: dump-tells closed, durable family-2 majority not bought. Hash `279bd49`.

## Rival campaign

Law: `docs/rival-campaign-prompt.md`. Compare C7 is closed. Parity is closed. This campaign measures commercial generators on B-model and the mechanical column, then repairs the picker once.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| MU2 | B-model vs commercial generators | unmeasured | mapped 47/48 vs 47/48; raw 53/54 vs 47/54 | measured next to Stripe/Slack |
| MECH2 | C4 mechanical column for family 2 | unread | sourced; Fern and Vercel missing from C4 | every cell sourced |
| MBF | final panel after picker repair | unset | 0/7 comparable; twilio NOT COMPARABLE | recorded once |
| MD / M3C / MN / DET | no regress | held | held | no regress |
| M4 | `pnpm check` | green (369) | green (383) | green |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| R1 provenance including Fern | closed | family-2 roster with cited evidence |
| R2 B-model vs generators | closed | MU2 for every declared pair |
| R3 mechanical column | closed | MECH2 table from C4 files |
| R4 picker repair and final panel | closed | MBF; previous MB annotated |
| R5 rival scorecard | closed | one page; limitations match |
| R6 cheap fixes | closed | only small fixable items from R5 |

### STEERING

- Read kit, compare, and parity STEERING. C7 is closed. Do not retarget C1 opponents.
- Declare subsets before scores. Report losses as loudly as wins.
- Learn patterns. Do not copy vendor source, comments, or example prose.
- Vendor live behaviour on a spec-derived server is NOT COMPARABLE.
- After R4 the panel is closed.

### BLOCKED

- Any change to DECISIONS law, a model in the generation path, publishing, opening the repository, or adding an execution language.
- Dropping an axis or opponent because the result is unflattering.
- Any further panel change after R4.

### Attempt

DONE. Rival gates R1-R6 are closed. Do not pad. The panel is closed.

### Work log

- rival-start: C7 closed (`c2fdebe`). R1 open.
- R1: family-2 roster is Stainless (openai, cloudflare, anthropic), Speakeasy (polar, vercel), Fern (elevenlabs). DigitalOcean is Kiota. Adyen is not Fern. Evidence in `experiments/rival/PROVENANCE.md`. Hash `e838fe4`.
- R2: declared Cloudflare Stainless, Polar Speakeasy, ElevenLabs Fern. Mapped MU2 **47/48 vs 47/48**. Raw 53/54 vs 47/54 includes empty vendor nested keys. Lockstep cursor miss: opus `paginate` on Fern. Generator miss: grok Fern create-read. Hash `9b0f5fe`.
- R3: MECH2 sourced from C4. Nothing new was run. Fern and Vercel missing from C4. Vendor G/H stay NOT COMPARABLE. D is a fact. Hash `b4c3e83`.
- R4: picker is first shared resource. DECLARE before scores. MBF **0/7**. Twilio NOT COMPARABLE. Stripe is `account` on both sides, not `accept` vs AccountLink. Previous MB annotated as mismatched-picker. Panel closed. Hash `a55dde0`.
- R5: `experiments/rival/SCORECARD.md`. Wins: four claims, Harbor weight, C6 1/1 vs openapi-ts. Losses: MBF 0/7, handwritten B 21/27, one Fern `paginate` miss. MU2 mapped is a tie. Hash `dc10256`.
- R6: nothing cheap. Cursor rename already refuted. Binary returns and Twilio names stay future work. Hash `dc10256`.

## Polish campaign

Law: `docs/polish-campaign-prompt.md`. Rival R6 is closed. The blind aesthetic panel stays closed. This campaign measures spec richness, tests three untested additions, and freezes names and prose in `lockstep.lock`.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| MR | spec richness (desc / param desc / schema example) | unmeasured | corpus 74.1% / 78.2% / 6.6% (n=98) | measured per spec |
| MQ | generated doc completeness | unmeasured | all-four 0.0% (returns 0.0%, example 50.1%) | measured per kit |
| MDLT | three addition hypotheses | unmeasured | fullDocs kept (MQ 0→64.3%); order and rhythm reverted | keep what moves MQ or MD |
| MPOL | polish vs W4 instrument and MQ | W4 ours 4/4/4 mean 4.0 | W4 0/1/2 mean 1.0; MQ unchanged | reported |
| MSTAB | names and doc keys after a naming bump | unmeasured | 100% with lockfile; lower without | 100% with lockfile |
| MU2 / MN / MD / M3C / MI / DET / M4 | no regress | held | MD 98.8 (was 86.9; PKG auto-pass, TS source-only); others held | no regress |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| W0 DECISIONS freeze | closed | amendment and lockfile contract test |
| W1 input richness | closed | RICHNESS.md with MR, MQ, and the relationship |
| W2 three additions | closed | three measured results, kept set named |
| W3 lockfile without a model | closed | MSTAB 100% with lockfile, lower without |
| W4 new instrument | closed | polish-spec.md and a baseline |
| W5 polish step | closed | Harbor plus two specs, rejection tests, DET |
| W6 measure polish | closed | MPOL and a keep-or-drop call |
| W7 regression and honest page | closed | nothing regressed, knobs documented |
| W8 package metadata and upgrade | closed | PKG re-scored, upgrade demonstrated |

### STEERING

- Read kit, compare, parity, and rival STEERING. The panel stays closed. Do not rebuild it.
- A model never runs in generate. It writes the lockfile once. Generate reads the lockfile.
- The model may change prose only. Names come from the naming policy and the lockfile, not the model.
- No competitor source, comments, or doc prose in a prompt or in emitted output.
- Declare every measurement subset before it runs.
- Two measured attempts maximum per hypothesis.
- One writer for this file. Subagents return data.

### BLOCKED

- Publishing, opening the repository, adding an execution language.
- Letting the model touch anything but prose.
- Re-running or rebuilding the closed aesthetic panel.
- Any change that trades a conformance claim for prose quality.

### Attempt

W8 is closed. The polish campaign is complete.

### Work log

- polish-start: Rival closed. W0 opens the lockfile contract before any polish code.
- W0: DECISIONS polish freeze. `src/lockfile.ts` contract. No polish module. Hash `7bdb60d`.
- W1: declared 98 corpus specs plus C1; anthropic skipped (no local OpenAPI). MR ops 74.1%, params 78.2%, schema examples 6.6%. Vendor-authored 85.4% vs community 48.0%. MQ all-four 0.0% on n=98 because returns are never emitted. Ceiling: output first. Hash `f668aa9`.
- W2: fullDocs kept, default on. MQ all-four 0.0% → 64.3% on the declared seven. MD stayed 86.9. conventionalOrder and blankLineRhythm moved neither MQ nor MD and stay off. DET held. Hash `ea52276`.
- W3: `lockstep.lock` freezes names and doc keys. Harbor MSTAB 100% with the lockfile after a get→retrieve bump (17/17); without the lockfile 16/17 and `get` becomes `retrieve`. DET holds with the lockfile. Hash `8d06052`.
- W4: new instrument in `docs/polish-spec.md` (no opponent, no ship vote). Declared harbor, polar-slice, pokeapi-slice plus one frozen vendor file for calibration. Ours 4, 4, 4 unanswered of 7. Vendor cal 6. Hash `faebcd3`.
- W5: `lockstep polish` writes IR-only prose into the lockfile. Harbor 12, polar-slice 13, pokeapi-slice 2 accepted. Rejection tests cover extra keys, unknown terms, vendor phrases, and signature drift. DET holds. Hash `48d7ee0`.
- W6: W4 instrument 4/4/4 → 0/1/2. MQ unchanged (fullDocs ceiling). Names identical. Keep polish. Hash `0c51236`.
- W7: MD 86.9, MI 60/60, four claims green, M3C cited not re-labbed. PKG-01..05 and PKG-08 still fail. Knobs documented. Hash `7c23047`.
- W8: PKG-01 through PKG-08 auto-checkers pass on the frozen DX set. MD 86.9 → 98.8. TypeScript `exports` points at `./sdk.ts` (source-only; no dist). SSE still fails TS-07, PY-03, PY-05. Harbor get stays get without accept and becomes retrieve with `--accept`. Hash `718c031`.

## Dogfood campaign

Law: `docs/dogfood-campaign-prompt.md`. Polish W8 is closed. This campaign uses Lockstep on APIs this machine already owns. The deliverable is a friction log, not a green run. Never modify another repository.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| DFK | minutes and interventions to a kit the owner would import | unmeasured | before 15 min / 8 / unreached; after 1 min / 0 / importable | recorded |
| DFM | audit findings split client / spec / harness | unmeasured | client 0 / spec 4 / harness 9 | recorded |
| FRIC | distinct frictions by class | unmeasured | 29 (13 blocker / 4 workaround / 12 annoyance) | counted |
| FIXED | share of blockers closed | unmeasured | 5/13 | reported |
| Four claims / M3C / MD / MN / MU2 / MSTAB / DET | no regress | held | held | no regress |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| D1 inventory | closed | every candidate directory accounted for |
| D2 declare then pick | closed | two targets, criteria first |
| D3 kit dogfood | closed | DFK and a scratch kit |
| D4 maintenance dogfood | closed | DFM split and uncovered languages |
| D5 friction log | closed | FRIC counted, nothing tidied away |
| D6 fix blockers | closed | FIXED and DFK again |
| D7 language costing | closed | LANGUAGE.md and a founder BLOCKED |
| D8 report | closed | REPORT.md, limitations, ranked backlog |

### STEERING

- Read kit, compare, parity, rival, and polish STEERING. The panel stays closed.
- Never modify another repository. Generate into scratch outside it.
- No secrets on disk. GET only against live hosts. Prefer a reference server.
- Declare selection criteria before scoring candidates.
- Record friction verbatim.
- One writer for this file. Subagents return data.

### BLOCKED

- Modifying any repository other than this one.
- Adding an execution language, publishing, or opening the repository.
- Any live write to a first-party or third-party API.
- Adding an execution language. Costed in `experiments/dogfood/LANGUAGE.md`. Founder's decision.

### Attempt

Dogfood D1–D8 is closed. Do not reopen the aesthetic panel.

### Work log

- dogfood-start: Polish closed. D1 opens the inventory before any target is named.
- D1: `experiments/dogfood/INVENTORY.md`. pay-kit is the only multi-language shipped-SDK hit. No clean founder OpenAPI without an SDK. OSP, FIDES, OAPS, Switchboard, Aspendos have no checkout. Hash `9c9652a`.
- D2: criteria first in `experiments/dogfood/TARGETS.md`. Kit: Grain commerce seed (5 ops). Maintenance: pay-kit. Hash `ae9bd52`.
- D3: Grain scratch kit used, not just generated. DFK unreached (15 min, 8 interventions). Node cannot import `sdk.ts`. Check fails on dotted Python ids. Hash `67d4cb2`.
- D4: pay-kit adapt/check/trust/audit in scratch. DFM client 0 / spec 4 / harness 9. NOT COVERED 7. Hash `28e0d52`.
- D5: `experiments/dogfood/FRICTION.md`. FRIC 29. Hash `0ece5f0`.
- D6: F01 F02 F03 F05 F08. DFK after 1 min / 0 interventions. Check green. Hash `38fcb64`.
- D7: `experiments/dogfood/LANGUAGE.md`. Go cheapest execute, Rust most valuable. Implement nothing. Hash `bfbb9c4`.
- D8: `experiments/dogfood/REPORT.md`. FIXED 5/13. Would not use it tomorrow: no product API, and Grain names are unshippable. Hash `fbcd61a`.

## Friction campaign

Law: `docs/friction-campaign-prompt.md`. Dogfood D1–D8 is closed. This campaign fixes the 29 frictions by cluster. Cluster table before any product code. One writer for this file.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| FRIC2 | dogfood flow re-run, same counting | 29 (13/4/12) | 7 (5/1/1) at F5 | every blocker gone; new friction is new |
| DFK2 | cold start minutes + interventions, three specs | after D6: 1 min / 0 / one spec | Harbor 0.16 PASS / Grain 0.09 FAIL / apple-asc 0.36 PASS; 0 interventions; import ok | measured on Harbor, Grain, one >100-op |
| DFM2 | audit findings client / spec / harness | 0 / 4 / 9 | 0 / 0 / 10 honest empty adapters | harness column honest |
| FRESH | first-time subagent, docs only | unset | 5 (1/1/3) | counted and classified |
| Four claims / M3C / MD / MN / MU2 / MSTAB / MI / DET | no regress | held | held | no regress |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| F1 cluster | closed | 29 ids, 13 clusters, arithmetic shown |
| F2 false-mapping | closed | C7; DFM2 0/0/10; F18 not emitted |
| F3 naming | closed | C4; Grain productCatalog; MN 125/2451 |
| F4 remaining | closed | C2 C3 C5 C6 C8 C9 C10 C11 C12; two DECISIONS |
| F5 re-run | closed | FRIC2 7; DFK2 three specs; survivors named |
| F6 fresh eyes | closed | FRESH 5; blocker is N02 |
| F7 report | closed | `experiments/friction/REPORT.md`, limitations, cli.md |

### STEERING

- Read kit STEERING. Adapt false-maps first, naming second. The panel stays closed. Do not quote MB as a goal.
- Cluster before code. This page's F1 row closed only after `experiments/friction/CLUSTERS.md` exists.
- Every fix lands with a test that fails when the fix is removed.
- `pnpm check` after every cluster.
- Never modify another repository. Scratch only. GET only. No secrets.
- One writer for this file. Subagents return data.

### BLOCKED

- Modifying any repository other than this one.
- Adding an execution language, publishing, or opening the repository.
- Any live write to any API.

### Attempt

DONE. F1–F7 closed. N02 closed. Grain check PASS. F23 and F29 remain. Do not pad.

### Work log

- friction-start: F1. `experiments/friction/CLUSTERS.md`. 13 clusters. 2+3+3+4+1+2+3+3+1+4+1+1+1 = 29. Differs from the prompt hint as written there. Hash `27a012d`.
- F2: C7. Path/verb-only maps are `low` suggestions, never written. Audit classifies client/spec/harness. Never-drove run prints "harness could not drive this client". DFM2 tool 0/0/10. F18 fortune→store.list not emitted. Honest 0/5 held. Hash `add5e5c`.
- F3: C4. Shared shape pass peels verb leaves and skips group prefixes. Grain is productCatalog/checkout. MN held-out 125/2451 held. Fixture `test/fixtures/grain-commerce.openapi.json`. F29 leftover: fortune stays kind list. Hash `796b611`.
- F4: remaining clusters. Init writes a kit yaml. Trust reads --registry. 402 is payment required. Propose uses schema examples. Check names itself not an audit. Adapt load uses declarations and uv. Source-only TS and import `sdk` decided. MCP catalog has body fields. CI is `lockstep check`, not `pnpm lockstep`. F14 host 404 written. F27 gitignore exception. Hash `71d09f6`.
- F5: Harbor, Grain, apple-asc (252). FRIC2 7 (N01 N02 F02 F08 F20 F23 F29). DFK2 under 1 min, 0 interventions, import ok, check FAIL on all three. DFM2 0/0/10. Notes `experiments/friction/F5-NOTES.md`.
- F6: docs-only subagent on Grain. FRESH 5. Blocker is N02. Notes `experiments/friction/F6-NOTES.md`.
- leftover: N01 empty-token Python; F02 invocation `--out`; F08 hyphen pick; F20 classless harness. Tests land with the fixes. N02 F23 F29 written. Hash `2c52ed6`.
- F7: `experiments/friction/REPORT.md`. limitations and cli.md match. Would not use it tomorrow: Grain check still red. Hash `fab4368`.
- DFK2 remasure after `2c52ed6`: Harbor PASS 0.16 min, Grain FAIL 0.09 min (N02), apple-asc PASS 0.36 min (`--limit 5`). F5 "check FAIL on all three" is stale. N02 is case 3: action fallback `{ok: true}`, not missing synthesis. `experiments/friction/N02-DIAG.md`.
- N02: action fallback shapes from the declared success schema. Kinds-loop guard in `test/serve.test.ts`. Grain check PASS 0.07 min. Harbor and apple-asc stay PASS. Founder single-blocker sentence updated.

## Outside campaign

Law: `docs/outside-campaign-prompt.md`. The oracle changes three times. Same gate discipline. GET only. No credentials. Declare before measure.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| MLIE | live third-party spec vs wire, classified | unset | 1 confirmed / 0 refuted | counted, each proven |
| MHARD | convention vs authored operationId (`namesAgree`) | unset | NOT MEASURED (httpbin); 0/465 convention (pagerduty) | reported, not a quality score |
| MHARD-role | oursKind vs impliedRoleFromMethod | unset | 349/465 | the number that leg earned |
| Hard-spec name quality | would an owner ship the name | unset | unanswered | no instrument |
| FRESH2 | blind cold install, no net beyond registry, no token | FRESH 5 | 6 | counted |
| MU3 | blind B-model on a spec we do not own | MU2 47/48 | 7/9 | next to MU2 / Stripe / Slack |
| Four claims / M3C / MD / MN / MU2 / MSTAB / MI / DET | no regress | held | held (`pnpm check` 461 passed, 3 skipped) | re-measured at O6; suite re-run after this correction |

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| O0 criteria and housekeeping | closed | criterion and table published; R2–R6 abandoned; PokeAPI gated; F23/F29 costed; offline `pnpm check` green |
| O1 live oracle | closed | MLIE counted with request, response, spec line |
| O2 refute | closed | MLIE split confirmed / refuted |
| O3 hard input | closed | convention and role reported; quality unanswered; spec stays off git if uncleared |
| O4 blind cold install | closed | FRESH2 vs FRESH |
| O5 blind usability | closed | MU3 next to MU2 |
| O6 report | closed | `experiments/outside/REPORT.md` |

### STEERING

- Read kit STEERING. GET only. No credentials. Cached fetcher before the first live request.
- Declare every slice before it runs. Do not retune the O0 criterion to pick GitHub. GitHub is the O1 host. httpbin is the O3 input.
- One writer for this file. Subagents return data.
- Blind O4 and O5 agents do not read this brief.

### BLOCKED

- Any write to a third-party API.
- Any credential, including one already on the machine.
- Publishing, opening the repository, or adding an execution language.
- Committing a spec the founder has not cleared.

### Attempt

O6 closed. Report corrected again: pagerduty 0/465 is convention, zero by construction. Role 349/465 is the earned cell. Hard-spec name quality is unanswered. `namesAgree` was not retuned.

### Work log

- outside-start: this section. Criterion written before the score.
- O0: `experiments/outside/CRITERION.md` then `SCORING.md`. 117 unique files. One row meets all four: httpbin (73 ops, 0 schemas, mash 100%, desc 15.5%, hardness 2.991). Attio is second and misses few-schemas (20 > 15). GitHub does not meet (1220 ops, 969 schemas, mash 8.2%). R2-R6 abandoned. Live PokeAPI tests skip when the host is unreachable and print one line. F23 still hours (one playground field). F29 still a week if kind comes from content-type. Offline `pnpm check` 451 passed, 2 skipped. N02 code hash `67d2ecb`. Criterion commit `e7e1404`.
- O1: slice in `experiments/outside/SLICE.md` before the first live request. Cached fetcher in `src/cached-fetch.ts`. Sixteen GETs, sixteen cache files. MLIE 1/16: `GET /orgs/github` returns `company: null` and `email: null` against `organization-full` `type: string` without `nullable`. `twitter_username` is nullable and correctly not a candidate. Hash `70368a2`.
- O2: five disqualifiers applied. Parser kept `twitter_username` nullable so that null is not a finding. Request is the documented GET. Fields are present as null, not absent. Accept was `application/vnd.github+json`. Account state does not make `type: string` accept null. Confirmed 1, refuted 0. Offline test `test/outside-o2.test.ts` uses ceiling 0 and a fetch that throws. Hash `902a3d3`.
- O3: declaration first (`MHARD-DECLARE.md`). First cell 0/73 on httpbin was a null measurement (no authored ids; compared to parser fallbacks). Retracted. Hash `a5fa388`.
- O3 correction: MHARD requires authored operationIds. Httpbin NOT MEASURED. Attio ineligible (0 ids). Pagerduty declared from the published table, then scored 0/465, role 349/465. Public aliases no longer take collision integers (`test/fixtures/collision-widgets.yaml`). `anything.anything` and `delete_.delete` left as artifacts. Specs stay off git.
- O5: declaration first (`MU3-DECLARE.md`). Three derived tasks, three models, naming only. MU3 7/9. Grok missed `cookiesSet.list` and the create-read get. Sol hit all three. Opus listed the truth names and still marked two tasks incomplete because the methods cannot do the English job. The mapped key counts those as complete. Hash `0624bff`.
- O4: tarball plus Grain spec, no token. Import yes. Check PASS. FRESH2 6 (0 / 2 / 4) vs FRESH 5. N02 blocker gone. New items: pnpm `devEngines` range (not ours); init stub when the spec is outside the project dir; repo-first docs; token hint when auth is none. Costs written, not fixed.
- O6: `experiments/outside/REPORT.md`. limitations updated. Sweep is the suite, not a new M3C corpus run. Sentence: the GitHub finding and the tarball Grain check do not depend on us choosing the judge. Hash `5586571`.
- O6 correction: opening sentence drops 0/73 and states the MU3 denominator next to MU2. Seventh measurement defect recorded: the first six flattered us; this one damned us. Hash `1636901`.
- O6 relabel: 0/465 is convention agreement, zero because `normalizeName` does not fold word order. Role 349/465 promoted. Name quality unanswered. `namesAgree` unchanged. Recurring shape named (pager rename, MN blended denominator, httpbin MHARD, pagerduty MHARD).

## Scale campaign

Law: `docs/scale-campaign-prompt.md`. Size may be a proxy for features. Test that before fixing. Generator, harness, and spec columns stay separate.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| M3CFULL | four claims on every corpus spec over 100 ops | 7/10 sample (41 unrun) | 38/51 | reported over 51 |
| MCLASS | failures split generator / harness / spec | unset | 14 / 6 / 0 | three counts before any fix |
| MFEAT | failure rate by declared feature axis vs size | unset | features, with caveat | a sentence naming which explains more |
| MCOST | generate and check wall clock and peak memory | unset | cloudflare 115s / 1.9GB; no cutoff below 3334 | curve plus a working limit |
| Four claims / M3C / MD / MN / MU2 / MSTAB / MI / DET | no regress | held | held | re-measured at S6 |

M3CFULL stands in for: the generated kit passes four claims against a reference server from this spec. Looks wrong if a timeout or a seed miss is counted as a product miss.

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| S1 run the forty-one | closed | M3CFULL 31/51; cannot-run 0; old sample re-run 6/10 |
| S2 classify | closed | 14 generator / 6 harness / 0 spec; largest cluster G-interface-union n=11 |
| S3 test the proxy | closed | features explain more than size; oneOf 11/28 vs 3/23 generator; 601+ is not sufficient |
| S4 largest generator cluster | closed | G-interface-union fixed; M3CFULL 31/51 to 38/51; generator 14 to 5 |
| S5 cost | closed | MCOST.md; usable through 3334 ops; no smaller cutoff |
| S6 report | closed | experiments/scale/REPORT.md; limitations and getting-started quote 38/51 |

### STEERING

- Read kit STEERING. No live third-party traffic. No credentials.
- Declare every subset before it runs. The 51 ids are in `experiments/scale/DECLARE.json`.
- Classify before any fix. A harness fix is not a product gain.
- Do not retune `namesAgree`.
- One writer for this file. Subagents return data.
- Every instrument states the judgement and how it looks wrong.

### BLOCKED

- Publishing, opening the repository, or adding an execution language.
- Any live third-party traffic or any credential.
- Dropping a spec from the denominator because it fails badly.
- Reporting a harness fix as evidence about the generated client.

### Attempt

Scale campaign closed. Do not reopen S1-S6. Remaining generator names are pagerduty, square, gitea, and DigitalOcean path encoding.

### Work log

- scale-start: this section. 51 ids declared from `results.json` operation_count > 100 before any check. Old 7/10 annotated as the first ten in corpus-index order. Axes declared in `FEATURES.md`. Local files only.
- S1: M3CFULL 31/51. Local snapshots only. No fetch. Every declared id has a row in `experiments/scale/s1.json`. Old sample on this run is 6/10 (cloudflare now fails TypeScript compile). posthog 1945, gitlab 1752, and kubernetes 1190 passed.
- S2: 14 generator / 6 harness / 0 spec. Largest generator cluster is G-interface-union (11). Page: `experiments/scale/CLASS.md`. No fix yet.
- S3: Features explain more than size. oneof_anyof_response generator fail 11/28 vs 3/23. Size 601+ is 6/12 but posthog 1945 passed. No axis added after the score.
- S4: `export interface` only for a pure object type. Test: `test/union-interface.test.ts`. Cluster 11: 7 now pass, 2 path-encode, 2 harness adapter. M3CFULL 38/51. Generator 5. Harness fixes not in this commit.
- S5: MCOST from s4.json. Cloudflare 3334: 115 s, 1.9 GB. Stripe peak 2.1 GB. No exhaustion. Limit: usable through 3334 ops.
- S6: `experiments/scale/REPORT.md`. Public copy now quotes 38/51 and names 7/10 as the old sample.

## Cleanup campaign

Law: `docs/cleanup-campaign-prompt.md`. This campaign measures no new target. It closes or explicitly accepts every known defect.

### Metrics

| Id | Metric | Baseline | Now | Target |
| --- | --- | --- | --- | --- |
| KNOWN | sourced open Lockstep defects | 29 | 1 | zero, or every survivor has a reason and size |
| M3C small / mid | four claims on corpus specs through 100 ops | 22/24 / 18/23 | 24/24 / 23/23 | no known failed row |
| M3CFULL | four claims on every corpus spec over 100 ops | 38/51 | 51/51 | re-measured with generator and harness contributions separate |
| MD | generated-kit DX rubric | 98.8 | 100 | SSE rules pass or carry a written scope decision |
| Four claims / MN / MU2 / MSTAB / MI / DET | no regress | pass; 125/2451; 47/48 tie; 100%; 60/60 and 10/10; pass | held | re-measured at C6 |

KNOWN stands in for an unfixed Lockstep defect already named by a campaign. It looks wrong if duplicate corpus rows are silently collapsed after a fix, or if an external defect is counted as ours.

### Gates

| Gate | Status | Exit |
| --- | --- | --- |
| C1 inventory | corrected | delayed source audit recovered seven omitted pre-C1 rows; KNOWN baseline 29, not-ours 3 |
| C2 harness eight | closed | nine harness rows closed; HAR-09 assigned to C5; seven blocked specs now pass |
| C3 generator defects | closed | six generator rows closed; HAR-12 found and closed; M3CFULL 51/51 |
| C4 SSE DX | closed | TS-07, PY-03, and PY-05 pass; MD 100 |
| C5 cold install and friction | closed | five rows fixed; GEN-09 declined with reason and size; no-token Grain path passes |
| C6 zero state | closed with follow-up | full regression sweep and report; all three size bands pass; pushed `v0.2.0` predates the delayed correction |

### STEERING

- Read every prior STEERING section. No live third-party traffic. No credentials. No other repository.
- Every change traces to an inventory row and lands with a test that fails without it.
- Never weaken a check to close a row.
- Keep generator, harness, docs, and not-ours separate.
- Run `pnpm check` before every commit. Commit and push every cluster.
- One writer for this file. Subagents return data.

### BLOCKED

- Publishing, opening the repository, or adding an execution language.
- Any live third-party traffic, credential, or other repository.
- Closing a row by weakening its check.
- Adding capability no inventory row requests. That bound this closed campaign. Later owner-requested capability is recorded in `DECISIONS.md`; webhooks in the IR, dated 2026-08-24, is the first.

### Attempt

Cleanup campaign closed after correcting the delayed source-audit omission. Next work is outside this prompt.

### Work log

- cleanup-start / C1: first pass sourced 22 Lockstep defects and 3 not-ours rows before any fix. A delayed audit found seven pre-C1 small and mid-band rows missing from that count. Corrected baseline: 29. Test: `test/cleanup-inventory.test.ts`.
- C2 adapter lookup: `routesFromIr` now uses the same semantic resource and method names as generated clients, with legacy names as fallbacks. HAR-03, HAR-07, and HAR-08 no longer fail as `no adapter`. Exact reruns exposed wrong Python dispatch paths on incident-io, github, and zoom; GitHub request content-type drift; and a Zoom CLI `accounts` collision. These remain open and are not product gains.
- C2 pagination: HAR-01 and HAR-05 closed. OpenAPI 3.1 null union members remain nullable in IR without widening other values. Union item shaping keeps stored ids across pages. Buttondown and Polar now pass all four claims. These are harness contributions.
- C2 docs: HAR-02 closed. Claim 4 runs only generated example fences, while the unlabeled generated-Go guard remains strict. Hetzner now passes all four claims. This is a harness contribution.
- C2 replay and request shape: HAR-04 and HAR-06 closed. Every client replay starts from the same seeded server state. GET proposals omit JSON bodies, and nullable nested examples stay null. Mastodon and Stripe now pass all four claims.
- C2 dispatch: HAR-10 closed by carrying exact generated method ids in adapter routes. Incident.io and GitHub now pass all four claims. The apparent HAR-11 content-type mismatch was wrong-operation fallout and was removed, not counted as a separate fix. Zoom now reaches the kit and remains GEN-11. Harness contribution: seven rows, M3CFULL 38/51 to 45/51.
- C3 generator: GEN-01 through GEN-05 and GEN-11 closed. Python encodes literal angle-bracket paths, keeps auth separate from resource namespaces, and falls back to dictionary types for refs absent from the emitted schema table. Method ids reserve resource namespaces. DigitalOcean, its split duplicate, Gitea, PagerDuty, Square, and Zoom pass all four claims. Generator contribution: six rows, M3CFULL 45/51 to 51/51.
- C3 exposed harness row HAR-12: list shaping chose a metadata object before the actual item array. Array fields now win. PagerDuty's post-generator rerun passes. This closure is recorded separately from generator progress.
- C4 SSE DX: generated TypeScript exposes an `AsyncIterable` stream iterator. Generated Python exposes sync and async item iteration plus context-managed stream helpers. TS-07, PY-03, and PY-05 pass on the frozen SSE kit. MD 98.8 to 100; ME remains 82.2.
- C5 cold install and friction: HAR-09, GEN-10, and DOC-01 through DOC-03 closed. The original F23 proposal is 5/5 runnable with no `TODO_*`. Init finds a parent spec, auth-free docs omit token instructions, consumer docs lead and ship in the tarball. A no-token Grain install reached import and all four claims in 7.816 seconds with zero interventions. GEN-09 survives by written decision: one week of naming work for an annoyance was declined. EXT-01 is documented as pnpm-owned.
- C6 regression sweep: HAR-13 through HAR-16 were found and closed with failing-before-fix tests. Appwrite no longer treats `$id` resources as envelopes. Asana accepts null through a nullable union member. Hetzner distinguishes nested schemas that share a name. DOC-01 now checks the real auth contract instead of requiring a fake token from auth-free kits.
- C6 delayed follow-up: recovered NASA APOD, AssemblyAI, Deepgram, Beehiiv, Notion, NOAA Weather, and Attio from the pre-C1 small and mid-band reports. AssemblyAI and Notion were already green after shared repairs. The other five reproduced and received failing-before-fix tests. Attio then exposed one nested-cursor defect. Small moves 22/24 to 24/24; mid moves 18/23 to 23/23.
- C6 corrected final state: KNOWN 29 to 1, with 12 defects discovered after C1 and 40 of 41 tracked Lockstep defects closed. M3C small 24/24; mid 23/23; M3CFULL 51/51. MD 100; MN 125/2451; mapped MU2 47/48 vs 47/48; MSTAB 100%; MI 60/60 incidents and 10/10 rules; DET pass. The no-token Grain cold start passed in 11.233 seconds with zero interventions. Adversarial review closed four follow-up harness regressions before the final band rerun. Report: `experiments/cleanup/REPORT.md`. The pushed `v0.2.0` tag predates the delayed correction.

