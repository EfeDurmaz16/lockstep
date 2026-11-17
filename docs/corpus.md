# Corpus gate

The corpus gate answers one question every night and on every compiler pull request:
did Lockstep get worse at accepting real public OpenAPI specs?

It exists because it already happened once. Between 2026-08-30 and 2026-09-02, four
commits made the compiler fail closed on real specs, and no check noticed:

| Commit | What broke on the pinned corpus |
| --- | --- |
| `ba0d56e` | Stripe went from 703 kept and 0 omitted operations to 430 kept and 273 omitted (every GET with a form body). GitHub, PagerDuty and Ramp each lost one operation. |
| `d6b0082` | Cloudflare, Square, Sentry and Snyk stopped parsing (unknown or unsupported security schemes). |
| `8f6d590` | OpenAI omitted 14 operations, including `POST /responses`. Box went from 3 to 16 omitted. |
| `7cfa7d9` | Ably went from 22 kept operations to 2. Cloudflare and Ramp omitted more. |

Each row above is a measurement on the pinned corpus, made by running `inspect` with a
build of the commit and of its parent. The gate replays these commits red (see "Replay a
commit" below).

## What runs

`corpus/gate/manifest.json` holds 100 public specs. For each spec the runner drives a
built `lockstep` CLI as a black box, in a clean working directory with no `lockstep.yaml`:

| Stage | Command | Pass means |
| --- | --- | --- |
| input | fetch by URL, or read the cache | the bytes hash to the pinned sha256 |
| parse | `lockstep inspect <spec>` | exit 0 and a summary line; kept and omitted operations are recorded |
| generate | `lockstep generate <spec> --out <kit>` | a kit was written (a kit that only fails its own strict compile still counts as generated) |
| typecheck | `tsc --noEmit --strict` over `sdk.ts`, `cli.ts`, `mcp.ts` | all three files exist and compile with zero errors; the gate runs its own tsc and does not trust generate's report |
| python | load `sdk.py` by path and resolve the type hints of every class it defines | the probe prints `ok` and finds at least one class |
| check | `lockstep check <spec> --limit 5` | `Result: PASS` |

A failed parse blocks generate, typecheck and python. `check` regenerates its own surfaces,
so it runs whenever parse passed.

The runner never imports compiler code. `--cli` can point at any build, which is what makes
replaying an old commit possible. Every child gets an allowlisted environment (`PATH`, `HOME`,
temp dirs, locale, `XDG_*`, `UV_*`, CA bundle paths), because the children run code generated
from third-party specs: `AWS_ACCESS_KEY_ID`, `GH_PAT` or `DATABASE_URL` never reach them.

Specs run largest first in a pool of `--jobs` slots. A huge spec (5 MB or more) takes every
slot, a large one (1 to 5 MB) half of them, so two huge specs never share a CI runner's
memory. Stage timeouts scale with the size band. `--budget-minutes` stops new specs from
starting; a spec the budget never reached is recorded as unmeasured, never dropped.

## The corpus

100 specs: 70 pinned by commit, 26 by archive capture, 4 by content hash only.

- Commit pins point at `raw.githubusercontent.com` or `gitlab.com` URLs that embed a 40-hex
  commit, resolved with `git ls-remote` against the exact branch name. They never move.
- Archive pins are vendor URLs with no repository behind them (Vercel, ElevenLabs, Zendesk,
  Jira, PostHog, Notion and others), frozen as a raw Wayback Machine capture:
  `https://web.archive.org/web/<14-digit timestamp>id_/<vendor url>`. A fixed timestamp with
  `id_` serves the original response bytes of that one capture, so the pin never moves. The
  vendor URL is kept as `source`. A capture can be older than the live spec: the newest
  captures range from 2024-02 (Confluence, Bitbucket, Ramp) to 2026-11.
- Content pins are the 4 vendor URLs with no capture at all: Polar, beehiiv, Customer.io
  Track and Snyk. If the vendor changes the bytes, the input stage fails with `input-hash`
  and names the new hash, and the spec is not compared. Nothing silently runs a different
  spec. A test keeps the number of content pins within the full run's allowance (5), so
  vendor drift alone can never turn the nightly red.
- Why archive pins exist: the first manifest held 30 content pins, and within hours four
  of them (Vercel, Notion, AssemblyAI, PostHog) served different bytes. Their pinned bytes
  were kept nowhere reproducible, so those four inputs were simply gone. `pin --archive`
  moved every content pin that has a capture to its newest capture.
- 65 specs come from vendor repositories and vendor URLs, 35 from the APIs.guru
  `openapi-directory` at one pinned commit.
- Size bands: 28 small (under 100 KB), 37 medium, 27 large, 8 huge.
- Every entry carries a license note: the `info.license` the spec declares, and the license
  file of the repository at the pinned commit. Specs are fetched and cached by hash, never
  committed to this repository.

`corpus/gate/candidates.json` is the human-edited source list. `pnpm corpus:gate:pin`
resolves it into the manifest. Entries already pinned stay frozen unless their source URL
changes, so re-running `pin` is a no-op.

Fifteen specs carry `"smoke": true`. All fifteen are pinned by commit, so a vendor
republishing a spec can never block an unrelated pull request. They are small to large,
they include positive controls that pass every stage, and they include at least one spec
each of the four regression commits above breaks (PagerDuty for `ba0d56e`, Square for
`d6b0082`, Box for `8f6d590`, Ably for `7cfa7d9`).

## Run it

```sh
pnpm build
pnpm corpus:gate:smoke                      # 15 specs, a few minutes
pnpm corpus:gate --jobs 6                   # all 100, writes corpus/gate/results/<date>-<sha7>.{json,md}
pnpm corpus:gate --only stripe,polar        # any subset
pnpm corpus:gate --shard 2/4 --baseline none --out /tmp/shard-2
node dist/src/corpus-gate/main.js merge /tmp/shard-*.json --out /tmp/merged
node dist/src/corpus-gate/main.js fetch     # fill the cache only, report what is unavailable
```

Specs are cached in `~/.cache/lockstep/corpus-gate` by sha256 (`--cache` to move it). Python
runs through `uv run --python 3.9` with the generated SDK's runtime dependencies, the same
launcher `check` uses; pass `--python "<command> <args>"` to use another one.

Exit status: 0 green or baseline, 1 when any spec got worse, 2 for a usage or environment
error: no usable Python, an unknown flag, an empty selection, a table measured with a
different `check --limit` than its baseline, or no committed bar under `--require-baseline`
(CI always passes it).

## Read the table

Each run writes a JSON table and its Markdown twin. The Markdown starts with the verdict,
then passes per stage, regressions and improvements against the baseline, the first-failure
classes, one row per spec, and the first failure per spec with the CLI's own words.

Failure classes are read from the CLI output:

| Class | Meaning |
| --- | --- |
| `input-fetch`, `input-hash` | the pinned bytes could not be fetched, or upstream changed them |
| `parse-auth`, `parse-ref`, `parse-syntax`, `parse-error` | `inspect` refused the spec, and why |
| `generate-error`, `*-crash-string-length`, `*-crash-oom` | generate failed, or the runtime gave up (Stripe's IR hits V8's string limit) |
| `typecheck-errors` | strict TypeScript errors in the kit; the count and top codes are in the row |
| `typecheck-missing` | the kit lacks `sdk.ts`, `cli.ts` or `mcp.ts` |
| `python-<Exception>` | `sdk.py` did not import or its type hints did not resolve |
| `python-missing`, `python-empty` | the kit has no `sdk.py`, or `sdk.py` defines no class |
| `check-refused-omissions` | `check` would not run because the compiler omitted operations |
| `check-claim-N`, `check-inconclusive` | a sampled claim failed, or the check could not decide |
| `<stage>-timeout` | the stage was killed at its timeout |
| `budget`, `missing` | never measured: the budget ran out, or no shard reported it |

Omitted operations are classed from their printed reason: `get-body`, `twin`, `form-body`,
`auth`, `media-type`, `response`, `parameter`.

## How the comparison works

The baseline is the newest table under `corpus/gate/results/` that earned its verdict. Its
own verdict is not trusted: a green table counts only when comparing it again with the table
it names as its baseline, in the same directory, is still green; a table with the `baseline`
verdict counts only when no older full table could have been its baseline. Smoke, shard and
red tables never count. So a verdict edited by hand, or a table stamped with
`--baseline none`, never becomes the bar. `--baseline <file>` overrides the choice,
`--baseline none` disables it, and `--require-baseline` (CI) makes "no bar found" exit 2.

Tables compare only at the same `check --limit`; anything else exits 2.

Specs are matched by id. A spec is worse when:

- a stage that passed now fails, times out, or is skipped behind another stage that broke
  (only the first broken stage is reported, so a broken parse counts once);
- a stage that already failed now crashes or times out (`class`);
- the same check claim fails with more findings (`findings`);
- it keeps fewer operations, or omits more;
- both kits failed the strict typecheck and the new one has more errors;
- it was measured in the baseline and is unmeasured now;
- the baseline measured it and this run no longer holds it (`removed`): a full table must
  hold every baseline spec, no run may lose a spec from the manifest, and a smoke run must
  hold the baseline's smoke subset (tables record the manifest's ids and smoke subset).

A failed stage that fails differently at the same severity is listed under "Failing
differently" and not counted. A check that refused because of omissions and now fails a
claim is the usual case: the fix that removed the omissions is what let the claim run.

A spec is not compared when it is new, when the baseline never measured it, when its pinned
sha256 differs from the baseline's (re-pinned), or when its pinned bytes could not be fetched
in this run. The last two cost coverage of the bar: more of them than 5% of the selection
(5 of 100, 1 of the 15 smoke specs; `--max-uncompared` overrides it) turn the run red on
their own, so the corpus cannot pass by shrinking, rotting or being re-pinned wholesale.

A regression that is meant, such as retiring a spec, is recorded with `--accept <id,...>`:
the verdict lists it under "Accepted on purpose" and does not count it. Commit the resulting
full table, and it becomes the bar.

A red table never overwrites a green or baseline table at the same path; it is written to
`<stem>-red` instead.

The gate is a ratchet, not an absolute bar. The first committed table says what main does
today, failures included. The gate only promises that no spec gets worse than that.

## The current bar

`corpus/gate/results/2026-11-17-fa44b9b.{json,md}` is the first table: main at `fa44b9b`
over corpus `2026-11-17.2`, run locally on 2026-11-17 by the gate runner of this branch
(Node 22.23.2, darwin-arm64, 6 jobs, `--timeout-scale 2`, 698 s wall). The subject commit is
asserted with `--subject-commit` (the build came from `git archive`), and the table records
that as `subject.asserted`.

| Stage | Specs passing |
| --- | ---: |
| parse | 96/100 |
| generate | 95/100 |
| strict typecheck | 91/100 |
| Python import | 89/100 |
| `check --limit 5` | 47/100 |

19511 operations kept, 415 omitted. The largest first-failure classes: `check` refused to
run because of omissions on 22 specs, check claim 1 failed on 14, and Cloudflare, Sentry,
Snyk and Square do not parse (`parse-auth`). Stripe keeps 430 operations and omits 273 GETs
with a form body, and its generate step hits V8's string length limit.

An earlier table of the same build over corpus `2026-11-17` (before the archive re-pin)
compares green with this one: the 79 specs whose bytes did not change have the same stage
outcomes, failure classes, operation counts and check findings counts, so the table is not
a product of timing or load, and the findings comparison is deterministic. The 21 re-pinned
specs differ because their inputs differ: PostHog's 2025-11 capture keeps 815 operations
instead of 2745 and now passes `check`; Ramp's 2024-09 capture keeps 93 instead of 276.

## Raise the bar

Nightly runs upload the merged table as the `corpus-gate-table` artifact. When a run is green
and better than the committed table, commit it:

```sh
gh run download <run-id> -n corpus-gate-table -D corpus/gate/results
git add corpus/gate/results && git commit -m "chore(corpus): record the <date> gate table"
```

From then on it is the baseline. A table is never edited by hand.

## Change the corpus

Add or replace a source in `corpus/gate/candidates.json`, bump the version with
`pnpm corpus:gate:pin --archive --version <date>`, and commit both files. `--archive` pins a
vendor URL with no repository to its newest Wayback capture; `--repin a,b` pins named
entries again from scratch. A re-pinned spec is reported as "not compared" until the next
committed table includes it, and more re-pins than the allowance turn the run red, so a
large re-pin ships with a new full table.

## Replay a commit

The runner can drive any older build. Export the commit without touching the checkout, build
it, and run the gate against it with the parent's table as the baseline:

```sh
git archive <parent> | tar -x -C /tmp/parent && ln -s "$PWD/node_modules" /tmp/parent/node_modules
(cd /tmp/parent && node ../path/to/typescript/bin/tsc -p tsconfig.build.json)
# same for the commit itself into /tmp/commit, then:
pnpm corpus:gate --smoke --cli /tmp/parent/dist/src/cli.js --subject-commit <parent> --baseline none --out /tmp/before
pnpm corpus:gate --smoke --cli /tmp/commit/dist/src/cli.js --subject-commit <commit> --baseline /tmp/before.json --out /tmp/after
```

The second run exits 1 and names each spec that got worse.

Replayed on 2026-11-17 with the smoke subset as it stood at commit `d9de21d` (that subset
still held Polar and Ramp, since swapped for commit-pinned specs), every commit turned the
gate red:

| Commit | Smoke verdict against its parent |
| --- | --- |
| `ba0d56e` | RED, 4 regressions: PagerDuty 473 to 472 kept, 0 to 1 omitted; Ramp 277 to 276 kept, 1 to 2 omitted |
| `d6b0082` | RED, 5 regressions: Square parse now fails (`oauth2 must list scopes as an array`); Deepgram, JSONPlaceholder, Braze and 1Password Connect fail check claim 1 (the generated client sends an `authorization` header the spec does not declare) |
| `8f6d590` | RED, 1 regression: Box omits 16 operations instead of 3 (13 beta twins) |
| `7cfa7d9` | RED, 9 regressions: check refuses Box, Petstore, Polar, Ramp and Ably because of omissions; Ably keeps 2 operations instead of 22 |

The `d6b0082` check failures were not in the 2026-11-17 audit. The gate found them.

`d6b0082` was replayed again with the current smoke subset and the current runner, with the
same five regressions (before: 156 s, after: 75 s, two jobs, `--timeout-scale 2`):

```
corpus gate: RED against .../d6b0082-before.json: 5 regressions, 0 improvements, 0 not compared
  worse  square: parse pass -> fail (parse-auth). POST /oauth2/revoke: security requirement oauth2 must list scopes as an array
  worse  deepgram: check pass -> fail (check-claim-1). 3 findings; ... authorization: expected absent, observed <observed:string>
  worse  jsonplaceholder: check pass -> fail (check-claim-1). 21 findings; ... authorization: expected absent, ...
  worse  braze: check pass -> fail (check-claim-1). 60 findings; ... authorization: expected absent, ...
  worse  1password-connect: check pass -> fail (check-claim-1). 3 findings; ... authorization: expected absent, ...
```

## Limits

- The reference server `check` uses is derived from the same spec, so the gate measures
  acceptance and self-consistency, not truth against the live API.
- `check --limit 5` samples. A pass is not a proof that every operation works.
- Timeouts are generous but load-sensitive. A spec that times out where it passed before is
  reported as worse; rerun it alone before trusting that row.
- The 4 content-pinned vendor URLs drift, and the Wayback Machine is now a dependency of the
  26 archive pins. CI fetches every spec once per manifest version into one cache that the
  shards and pull requests restore, so a cached spec keeps running when either source is
  down; a cold cache reports `input-fetch` or `input-hash` and the spec is not compared.
- No copy of the pinned bytes is kept under this project's control. A release or data branch
  holding them would be the durable home, but it redistributes vendor specs whose terms say
  "provider terms", so that is the owner's decision, not the gate's.
- The older `corpus` workflow and `corpus/manifest.json` (192 specs, mostly APIs.guru A to C,
  with evidence attestation) are untouched. Neither corpus held Stripe, Cloudflare, OpenAI,
  Square, Sentry, Snyk, Vercel or Polar before this gate.
