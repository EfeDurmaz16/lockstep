# Writing a bench criterion

A criterion turns one rubric row into a verdict for one subject. This page is for the agents who
write criteria: what a criterion is, the helper API, how to run one area, and the id scheme. Read
`bench/criteria/ts-sdk/a1.ts`, `p1.ts` and `e1.ts` first: they are the pattern for surface rows.
`bench/criteria/architecture/kernel.ts` is the pattern for system rows.

## The rules that do not bend

1. The denominator is the rubric file. Every row in `bench/data/rubrics/<area>.json` counts. A row
   with no criterion is `unknown`, and `unknown` is not passed.
2. A criterion never names an operation. It asks for a role (`list`, `get`, `create`, `update`,
   `delete`, `stream`) and uses the operation, arguments and responses the role gives. That is how
   one criterion runs on a Lockstep kit and on `openai-node`.
3. A criterion never sees who made the subject. Do not branch on Lockstep file names. If a check
   needs a generator name, look for every known generator (see `n5.ts`).
4. HTTP is the oracle. Behavior rows call the SDK through a wirekit host against the recording
   server and read the wire. Never mock HTTP.
5. Every machine criterion has at least one red fixture: a subject on which `run()` must return
   `fail`. A fixture mutates a copy of a real kit, or writes a small fake tree, or replays canned
   tool output. A mutation that changes nothing throws; it never passes silently.
6. Unknown is honest. A missing toolchain, a missing data set, a host that crashed, a spec that is
   not pinned: return `ctx.unknown(...)`, never `pass` and never `not-applicable`.
7. Not-applicable only when the subject has no operation for the role the row needs, or no such
   surface. `applies()` returns `{ na: "reason" }`.
8. No model call anywhere in a verdict path. A judged row reads a result file; without one it is
   `unknown`.
9. Never edit a row's rule, owner or buyer-first flag, and never edit a criterion in place after
   PR 1 merges: bump `version` and add a `criterion-change` ledger entry (`bench guard` checks, per
   criterion: each `export const x = defineCriterion({` up to its `});` is one criterion with its own
   version). Changed helper code (support files, code outside the criterion calls, data and red
   fixtures) needs a `stick-change` entry: `pnpm bench ledger stick-change --base <ref> --why .. --by ..`.
10. The spec is the truth, read by bench (`bench/core/spec.ts`), never the subject's model. Roles carry
   `spec`, the spec's own reading of their operation. Every call a criterion makes through
   `ctx.worker()` on a spec operation is checked against the spec (method, path, declared content type,
   the query values the caller passed), and a role the spec has but the subject lost is still handed
   out, with the spec's operation key. A mismatch, or a spec operation the subject does not serve,
   fails the criterion whatever it concluded. Adapter and probe bindings (`probe:call`) are bench's own
   and are not checked. `ctx.spec()` gives the model; it is undefined for fixtures and for an exemplar
   whose lock pins no spec. Read what the API declares (schemes, webhooks, deprecations, enum and
   nullable fields, paging parameters) from `ctx.spec()`, never from the subject's `ir.json`.

## Ids

`<area>/<ROW>`. Surface areas keep the rubric's own id (`ts-sdk/N1`, `cli/NAM-3`, `docs/DOC1`).
System areas use the ids of design-pr1.md 6.4 (`check-engine/CE-01`, `architecture/AR-04`). An id
is never reused or renamed. `defineCriterion` throws when the id has no row, or when `owner`,
`buyerFirst` or `mode` disagree with the row.

## A criterion file

```ts
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";

export const x1 = defineCriterion({
  id: "ts-sdk/X1",            // must exist in bench/data/rubrics/ts-sdk.json
  area: "ts-sdk",
  version: 1,
  owner: 6,                   // copied from the row
  mode: "machine",
  buyerFirst: false,          // copied from the row
  tier: "stage",              // cheapest tier: stage (5 min), merge (20 min), nightly
  subjectKinds: ["kit", "exemplar"],   // surface rows; system rows use ["tool", "fixture"]
  exemplarRefs: [{ repo: "openai/openai-node", sha: "4517ca8...", path: "src/client.ts", line: 632 }],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return ctx.role("get") ? true : { na: "the API has no get operation" };
  },
  async run(ctx) {
    const get = ctx.role("get")!;
    const worker = await ctx.worker("ts");
    const result = await worker.call(get.opKey, get.args, "call", { script: { steps: [{ match: get.match, respond: [get.ok()] }] } });
    if (result.outcome.kind !== "value") return ctx.fail(`the get call failed: ${result.outcome.error.message}`);
    return ctx.pass("...", [{ kind: "wire", summary: `${result.wire.length} requests` }]);
  },
  redFixtures: [
    {
      id: "short-name",
      describe: "what was broken, one line",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("dist/sdk/core/errors.mjs", "if (status === 404) {", "if (status === -404) {", "404 falls to the base"));
      },
    },
  ],
});
```

Add the export to `bench/criteria/<area>/index.ts`. One file per rubric section (about 10 criteria)
is fine; the ten TypeScript buyer-first rows are one file each because they are the pattern.

## The helper API

`RunContext` (`bench/core/criterion.ts`), handed to `run()`:

| Member | What it gives |
|---|---|
| `subject` | `{ id, kind, root, real, manifest?, lockstepCli?, hosts? }`. `manifest` is the surface manifest v2: per operation key the binding on ts, python, go, cli and mcp, plus `env` and `packages`. |
| `has(target)` | the subject has that surface (`ts`, `python`, `python-async`, `go`, `cli`, `mcp`). |
| `role(name)` | a `RoleBinding`: `opKey`, `args`, `match` (a `StepMatch`), `ok()` (one 2xx `Respond`), `error(status, { requestId, retryAfterS })`, and for a pageable list `pagesScript(pages, perPage)`, `pagination`, `item()`; for a stream `event()` and `streamJson`; `idempotencyHeader` when declared. |
| `server()` | the recording server for this run (one per criterion and subject; closed for you). |
| `worker(target, overrides?)` | a wirekit host loaded with the manifest bindings and default credentials. Overrides: `credentials`, `env` (a name to a value, or null to unset), `client`, `adapter`, `bindings`. Closed for you. |
| `worker.call(opKey, args, mode, { script, limit, options })` | runs one call: `mode` is `call`, `iterate` (the SDK's own auto-pager), `stream` or `raw`; `script` is loaded on the server first; returns `{ outcome, wire }` where `wire` is every `Exchange` the call caused. |
| `(ctx as OwnedRunContext).loadSpec(target, overrides)` | the load spec `worker()` would use, for `worker.load(...)` when one host must be reloaded many times (see `a1.ts`). |
| `tool.run(name, args, { cwd, env, timeoutMs, measureRss })` | runs `node <lockstepCli> name ...args` of the build under test with an allowlisted env; a fixture subject replays `<root>/tool/<name>.json` (`{ exit, stdout, stderr }`). |
| `tool.findings(tool, result)` | kernel `Finding`s through the legacy adapters (audit, check, fleet, docs-check, diff, pr-check, trust, verify). |
| `kit(specId, flags?)` | another kit from the same build (system rows). |
| `fact(id)` | a cross-surface fact, read once per subject (`credential.env` today). |
| `labels(datasetId)` | a committed label file under `bench/data/labels/`, or undefined (then return unknown). |
| `dataPath(relative)`, `cacheDir`, `scratch`, `deadline` | data files, the bench cache, a fresh dir, the epoch ms the runner gives up. |
| `pass / partial / fail / unknown(note, evidence?)` | the verdict. `note` is one line a reader can check. Evidence items are `{ kind, summary, path?, data? }`, no secrets. |

Readers in `bench/core/wire.ts` (`wireCarries`, `requestHeader`, `describeRequest`, `queryParams`)
and the kernel's `header`, `bodyText`, `bodyJson` (`src/wirekit`). TypeScript helpers in
`bench/criteria/ts-sdk/support.ts`: `writeProbeAdapter` (see what an SDK threw, with its class
chain), `tscCheck` (strict tsc over a consumer file against the shipped declarations),
`declarationFiles`, `examplesOf`, `tsPackage`. Architecture helpers in
`bench/criteria/architecture/support.ts`: `sourceFiles`, `valueImports`, `importCycles`, `fakeTree`.

`FixtureContext`, handed to a red fixture's `build()`:

| Member | What it gives |
|---|---|
| `base(spec)` | a subject (cached): `{ kind: "kit", specId: "harbor" }`, `"widget"`, `"trap:title-api"`, `"file:bench/criteria/<area>/red/x.yaml"`, or a corpus gate id such as `"resend"`. |
| `mutate(subject, ...mutations)` | a private copy with every mutation applied; throws `MutationNotApplied` when one changed nothing. |
| `copy(subject)`, `canned(dir)`, `scratch` | a plain copy; a fixture subject from a dir; a fresh dir. |

Mutations (`bench/core/mutation.ts`): `replaceInFile(file, find, replace, describe)`,
`replaceInFiles(globs, ...)`, `writeFile(file, content, describe)`, `editJson(file, edit, describe)`.
A mutation targets what the host loads (for TypeScript: `dist/sdk/**/*.mjs`, and `*.d.mts` for
type rows). Prefer a mutation that breaks exactly the property the row names, so the fixture stays
red when the generator gets better.

Verdict shape. `pass` only when every part of the rule holds and was measured. `partial` when the
core holds and a named part does not. `fail` when the core does not hold, or the capability is
absent (a command or flag that does not exist: exit 2 with unknown command). Say in the note which
part failed.

## Patterns the first criteria settled on

- Fake build. For a system row whose red case is "the tool does X wrong", write a small Node script
  that plays the one broken command and return `fx.base({ kind: "tool", lockstepCli: "<fixture>/cli.js",
  repoRoot: "<fixture>" })` (see `bench/criteria/security/support.ts` `fakeBuild`). For a kit row that
  runs the subject's generator (`docs/V2`, `mcp/V3` style), copy the kit and return
  `{ ...copy, lockstepCli: "<stand-in script>" }`: `ctx.tool` and `regenerate()` then run the stand-in.
- Canned output. `fx.canned(dir)` replays `<dir>/tool/<name>.json` (`{ exit, stdout, stderr }`); give exit
  134 for a crash, not null. One answer per command name.
- Data files. Specs, project files and fixture trees under `bench/criteria/<area>/data|red|fixtures` are
  not compiled. Read them through `repoRoot()` or `benchPath()`, which resolve to the source tree from
  both `src` and `dist/bench`. A file TypeScript would compile (a `.ts` adapter, a `.d.ts`) is stored as
  `.txt` and renamed when copied.
- Idempotency rows use `idempotentCreate(ctx)` from `bench/core/roles.ts`, not `role("create")`: it is the
  POST that declares an idempotency header when the API has one (Resend: `POST /emails`), else the create role.
- Judged rows use `judgedCriterion` from `bench/core/judged.ts`. The result is
  `bench/data/judged/<area>/<ROW>.json` (`schema: "bench.judged/v1"`, at most 90 days old, and only while
  src, examples, scripts and action are unchanged from its commit); without it the row is unknown and the
  note prints the procedure.
- Wire correctness has its own row in each SDK area (`<area>/W1`, `bench/criteria/wire-correctness.ts`):
  every role is called with each optional scalar query parameter at its falsy value (0, false) where the
  schema allows it, and the request and the returned value are compared with the spec and the script.
- A kit whose generate failed is a subject: every criterion of its area fails on it without running,
  and `kit.compiles` runs on it. Only a spec that is not pinned or not fetched is unresolved, and an
  unresolved subject blocks `--record`.
- A temp-dir row measures its own commands with `TMPDIR` in its scratch (`architecture/AR-13`), never the
  shared system temp dir, which other processes and other criteria write to.
- Wire timing. Node's fetch sends a request on an idle keep-alive socket late (measured on Node 26.7.0:
  lag = server keepAliveTimeout minus idle time minus 2 s, so 2 s after 1 s idle with the default 5 s).
  A row that reads gaps between attempts answers with `connection: close`, or reads the SDK's own timers
  (`ts-sdk/probe.ts`), and keeps wire gaps as evidence only.
- Compiled hosts of a red-fixture copy cache inside that selftest or run dir and go away with it; only
  stable cache kits share `<cache>/hosts`.
- A rubric row with no criterion is listed in `bench/criteria/pending-rows.json` with its owner and a
  reason; `bench/test/criteria-coverage.test.ts` fails when the list and the registry disagree, and when a
  row PR 1 requires has no criterion. Writing a criterion means removing its row from that file.
- A double that needs state (a GitHub REST fake) or a proxy that forwards and counts is the `responder`
  of `startRecordingServer` (src/wirekit/server.ts), never a second `createServer`: its requests are
  recorded as exchanges with `stepIndex` -2. `bench lint` (rule one-server) enforces it.
- A row that must judge an operation with a property (an enum field, a date field, a get of the list's
  own items) asks `roleWhere(ctx, role, test)` from `bench/core/roles.ts`, never only `ctx.role(...)`:
  policy rule 6 allows not-applicable only when no operation of the API has the property.
- A criterion whose rule needs longer than its tier's per-criterion deadline (a full check of a large
  spec) sets `timeoutMs` (`check-engine/CE-01`: 12 minutes).
- A row defined "when the prerequisites are installed" provisions them through `bench/core/toolchain.ts`
  (one venv in the bench cache made with uv: build 1.3.0 and twine 6.2.0), so it is judged on any
  machine with uv instead of coming back unknown (`cold-start/CS-04`, the journeys' release step).

## Running

```sh
pnpm build && pnpm build:bench                 # bench drives dist/src/cli.js and the compiled wirekit hosts
export BENCH_CACHE=/tmp/<you>/bench-cache       # kits, fetched specs and hosts are cached here
pnpm bench selftest --id ts-sdk/A1              # this criterion's red fixtures, and its verdict on their base
pnpm bench selftest --area ts-sdk               # one area
pnpm bench grade --area ts-sdk                  # the area's rows on the stage kits, with every row's status
pnpm bench stage                                # every stage-tier criterion and every fact; prints the scorecard
pnpm bench stage --owner 6                      # only the rows PR 6 owns (reported, never graded)
pnpm bench merge --record                       # merge tier; appends a run entry if the ratchet holds
                                                # (clean tree, the repo's fresh build, full plan, every subject)
pnpm bench lint && pnpm bench ledger verify && pnpm bench guard --base <ref>
pnpm exec vitest run --project bench            # bench's own tests
```

The package scripts `pnpm bench:stage`, `pnpm bench:merge`, `pnpm bench:selftest` and
`pnpm bench:grade --area <a>` build `dist/bench` first and then run the same commands.

Exemplars. An exemplar subject comes from `bench/data/exemplars/exemplars.lock.json` (pinned
registry version and integrity). `composite: true` also fetches the source repo at `source.sha` into
the subject root next to the unpacked artifact (npm: `package/`), so a repo row reads the real repo; a
package-only exemplar says unknown for repo rows (repo scope). `spec: "<gate id>"` pins the API's own
spec, so `ctx.spec()` and every role's `spec` are defined on that exemplar too (the wire spec check of
rule 10 stays a kit rule). `alsoAreas` runs the same subject as the gold exemplar of another area.
A public repo at a pinned commit for a tool (fleet sources) comes from `core/sources.ts`
(`pinnedSource`, fetched once into `<cache>/sources`): never pass `github:org/repo#<sha>`, which
fleet's clone refuses. Its bindings are `bench/data/exemplars/<id>/bindings.json` in the
surface manifest v2 shape and its roles are `roles.json` (`schema: "bench.roles/v1"`). A criterion
that fails on a gold exemplar is wrong until shown otherwise: fix it (version bump) or rule it in
writing. A settlement in `data/calibration/settlements.json` stores the bench note it rules on
(`note`): it settles the verdict only while the note still says the same (numbers aside), so a ruling
written for an earlier note shows as stale in `bench exemplars` and must be ruled again. An `open`
ruling never settles.

The exemplar control (founder decision, 2026-11-23). No exemplar has to score A: the rubric asks more
than the best public SDKs deliver and stays that strict. `bench exemplars` passes for an exemplar when
both hold, and exits 1 otherwise:

- every row below pass (fail, partial, unknown) has a current ruling: 0 with no ruling, 0 stale, 0 open;
- rows ruled `instrument-gap` are at most 10 percent of the exemplar's applicable rows
  (`INSTRUMENT_GAP_CEILING` in `bench/calibrate/control.ts`).

What this means when you write or change a criterion:

- Never tune a criterion until an exemplar passes. Change it only when it is wrong about the rule (it
  assumed a layout, a name or a Lockstep-only feature): version bump and a `criterion-change` entry.
- If the exemplar really breaks the rule, the row stays failed. Rule it `exemplar-fails` and put the
  evidence in `why`: the file and line in the exemplar.
- `instrument-gap` means bench cannot read that SDK on this row (no host, no binding, a call that
  cannot be run here). It is debt, capped at 10 percent per exemplar: close the gap in the driver or
  the bindings instead of ruling one more row a gap. A row that cannot be run stays unknown.
- A ruling is written against the verdict's note (`note` in the settlement). Change the note and the
  ruling is stale until it is ruled again.
- The exemplar's score is the area's reference line ("best public SDK scores X on this rubric"),
  stored by `bench exemplars --write` in `bench/data/exemplars/reference.json` and printed by
  `bench grade`. Rerun it after a criterion or a ruling changes; `reference.json` is a measuring file,
  so its change needs a `stick-change` entry.
