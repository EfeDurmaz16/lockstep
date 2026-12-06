# Judged fleet labels (claim-keyed)

These files hold rulings on claims about the pinned world, not on one build's output. A row says "at the
shas pinned in `bench/data/corpus/fleets.lock.json`, SDK X does not send operation Y, and that is a defect"
(or true-not-defect, or false). Because a row is keyed by the claim, it keeps matching when the engine
that makes the finding changes. Design PR 10, section 7.4.

## Classes

- `defect`: the statement is true at the pinned shas, and a maintainer of the blamed artifact would change it.
- `true-not-defect`: the statement is true and the artifact is left as it is on purpose. The `note` gives the
  reason, in words a maintainer would accept (for example "the SDK omits admin endpoints by design, see
  README line 40").
- `false`: the statement is not true. A statement that is true for a different surface than the one it names
  is false.

## Key

Each judged row has `match`, a `FindingMatch` (`bench/truth/types.ts`), compared by `bench/truth/match.ts`:

- `kind`: the producer kind (`missing-in-sdk`, `verb-drift`, `path-drift`, `prefix-drift`, `param-drift`,
  `undocumented`, `sdk-only`, ...), not the judged kind.
- `subject`: `<owner>/<repo>` of the pinned source the claim is about, with `#<dir>` when the lock pins a
  folder. A finding whose subject is `docs` or `spec` stands for the surface it was seen in (its
  `seen-in:<surface>` anchor).
- `operationKey`: `VERB /path` with every path hole written `{}`.

Bench maps a finding to this key before it compares (`bench/truth/tools/org-judged.ts`, `claimOf`).

## Files

- `<judged kind>.json`, one per judged kind (`src/org/judged/kinds.ts`; the list is `JUDGED_KINDS` in
  `bench/truth/tools/org-judged.ts`): `bench.labels/v1`, `cases[]`, each case with `org`, `input`
  (`{ kind: "org", ref: "bench/data/corpus/fleets.lock.json <org>" }`), `judged[]`, `stratum` and `heldOut`.
  Stratum and held-out are read from the lock when the org is pinned there.
- Carried cases: `bench/truth/import/fleet-judged.mjs` restates every row of `../findings.json` that names
  exactly one SDK surface and one operation (75 of 200). A verb-drift row names two operations of one path and
  is keyed by the reference operation. `carriedFrom` names the old row; the old file is not edited.
- Sampled cases (stage l1, ids `l1/<org>/<nn>`, labeled 2026-12-06 by the PR 10 agent for founder review): drawn
  with `stratifiedSample` over orgs from the claims of `read <clone> --claims` on every judged source of the lock,
  against the pinned spec or the org's docs snapshot, plus consensus candidates for held-out orgs with no pinned
  reference. Each kind file's `additions` entry holds the seeds, the draw per org and the class counts. Each case
  adds `evidence` (the pinned source sha, the file and line or the search that settles it, the reference pointer)
  and `sampled` (seed and part). They have no `carriedFrom`, so `bench/truth/import/fleet-judged.mjs` refuses to
  rewrite a kind file that holds them.
- `five-orgs.json` (G10-04): same shape as a kind file. Every endpoint candidate on Stripe, Twilio, GitHub,
  Cloudflare and OpenAI, with the ruling, and in `note` the vendor source that settles it (for Stripe,
  `openapi.spec3.sdk.json`).
- `known-drift-artifacts.json` (G10-06): `{ "items": [{ "id", "artifact": { "role", "surface" }, "kind" }] }`,
  one per known-drift item that has an operation (`../known-drift.json`, 53). `id` is the known-drift id;
  `artifact.role` is `sdk`, `docs`, `spec`, `cli` or `mcp`; `artifact.surface` is `<owner>/<repo>[#dir]`,
  `docs` or `spec`, the artifact a correct report names as behind; `kind` is the judged kind.
- `abstain-orgs.json` (G10-07): `{ "orgs": [{ "org", "codes": ["<NotJudgedCode>", ...] }] }`, orgs with no SDK or
  no readable source, and the not-judged codes a correct report gives as its reason.
- `founder-sample.json`: not a label file. `{ "rows": [...], "flagged": [...] }`, 50 PR 10 label rows drawn with
  `stratifiedSample` across judged kinds for the founder to read, each with `signed: false` and `by` naming the
  agent that drew it; `flagged` lists the rows the skeptic pass disagreed on. Only the founder sets `signed`.

## Who labels

Labeling agents write new cases from candidates drawn by `stratifiedSample` over orgs, shown or hidden. A second
agent re-derives 20 percent of every file without seeing the first labels and writes what it found in the
file's top-level `skeptic` record (seed, sample ids, disagreements per kind and part, how each was resolved, the
action); a file or kind over 10 percent is re-derived in full. The founder signs a sample of 50.
A row written by an agent says so in `labeledBy` ("PR 10 agent, for founder review"); no row is attributed to
the founder unless the founder wrote it.
