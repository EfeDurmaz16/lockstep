// Help text for the lab instruments that moved out of the lockstep CLI. Run them as
// `pnpm bench lab <command>` after `pnpm build:bench`.

export const LAB_HELP: Record<string, string> = {
  patrol: `pnpm bench lab patrol [--date YYYY-MM-DD] [--out dir] [--only id]

GET-only loop over Polar, Jikan, Whop, Open Food Facts, and PokeAPI slices.
Writes dated folders under experiments/patrol/. Redacts tokens. Compares
the new run to the previous dated folder.
`,
  "ci-proof": `pnpm bench lab ci-proof [--out dir]

Run the leftover audit workflow against Harbor: injected Python lie fails,
fixed Python passes. Writes experiments/ci/.
`,
  "mcp-bakeoff": `pnpm bench lab mcp-bakeoff

Run the 20 Harbor tasks and 10 polar-slice tasks through generated
search and execute. Writes experiments/agents/mcp-session.json and
polar-slice-session.json.
`,
  "mcp-eval": `pnpm bench lab mcp-eval [spec] [--mode tools|search|both] [--limit N] [--tasks file] [--json]

Generate the kit, start the reference server, spawn the kit's own MCP
server over stdio and run agent tasks through the protocol: call each
sampled operation, follow a paged list to the end, recover from a 404
using the server's hint, and fix an argument the server rejected. Scores
tasks passed, right operation chosen, MCP result equal to the SDK result,
and tokens used. The driver is scripted; no model is run. Derived tasks
are worded with each operation's own summary, so "right operation" is
close to a lookup; --tasks takes a JSON array of { intent, operation,
values } worded independently of the tool text. A failed task exits 1.
`,
  "docs-run": `pnpm bench lab docs-run

Compile and run generated README examples against the reference server.
Compares printed JSON to the documented output. A mismatch exits 1.
Writes experiments/docs/REPORT.md.
`,
  "kit-benchmark": `pnpm bench lab kit-benchmark

Score generated kits from the Stripe, Polar, Cloudflare, Square, and
Adyen public specs against the installed packages. Runs the sampled checks
on a 16-operation slice. Writes experiments/benchmark/REPORT.md.
`,
  "kit-panel": `pnpm bench lab kit-panel [--dir experiments/benchmark/k14]

Prepare the frozen fifteen-pair blind panel. Mechanical excerpt: first IR
resource in alphabetical order plus the error type, same line count.
Default writes experiments/benchmark/k14/. --dir writes a rerun folder.
Does not rewrite the K10 excerpts.
`,
  "compare-raw": `pnpm bench lab compare-raw --lang ts|py [--spec file] [--out dir]

Emit one raw function per operation. Name is HTTP method plus sanitized path.
No resource object, no retries, no typed errors. Emitter for
instrument B family 5.
`,
  "compare-b": `pnpm bench lab compare-b [--out dir] [--no-generator] [--spec id] [--opponent id] [--k10]

Run instrument B on the three docs-run specs, or --k10 for the five
frozen K10 vendor slices. Those slices were frozen before this campaign.
Vendor cells on a spec-derived reference server print NOT COMPARABLE.
Comparable cells are lockstep, raw-fetch, and openapi-generator from
the 7.19.0 jar.
`,
  "compare-mech": `pnpm bench lab compare-mech [--out dir] [--opponent id] [--no-generator] [--no-install]

Run instruments D, F, G, H, and I for every frozen opponent. One
command. Writes experiments/compare/mech/REPORT.md. Vendor G and H
cells on a spec-derived reference server are NOT COMPARABLE. D is a
fact, not a win. F is present or absent.
`,
  "compare-fresh": `pnpm bench lab compare-fresh [--out dir]

Run instrument E for every frozen opponent. Public changelog dates
versus registry or GitHub release dates. Pair only when the release
names the change. Unmappable vendors print no number. Lockstep lag
is Harbor generate wall-clock. Writes experiments/compare/fresh/.
GET only.
`,
  "incident-rules": `pnpm bench lab incident-rules [--out dir]

Score generated Harbor output against the incident rules.
Writes experiments/incidents/MI.md.
`,
  "dx-score": `pnpm bench lab dx-score <dir> [--json]
pnpm bench lab dx-score --baseline [--out dir]

Score a generated kit or an installed SDK against bench/lab/docs/dx-spec.md.
Prints per-surface and total scores plus failing rule ids.
--baseline generates the local scoring set, scores the five exemplar
packages if present under experiments/dx-score/vendor, and writes
experiments/dx-score/REPORT.md.
`,
  "learning-score": `pnpm bench lab learning-score <campaign.json> --evidence producer.json --validator validator.json --blind-bundle dir [--source-root dir]

Verify producer and blind-validator evidence against the digests the campaign
froze, for the exact same case set. Classify found, missed, false-positive,
clean-control, and unscored cases without writing files. A pass means the two
runs are internally consistent for the case set the coordinator declared, not
that the coordinator declared every case it ran. Coordinator-declared,
content-addressed runs are credential-free, read-only, and measurement-only.
No result can promote a generator change.
`,
};
