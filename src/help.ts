import { DASHBOARD_FLAGS, FIX_FLAGS, FLEET_FLAGS } from "./commands/index.js";
import { ORG_FLAGS } from "./commands/org.js";
import type { FlagSpec } from "./commands/registry.js";
import { DOCS_CHECK_HELP } from "./docs/help-text.js";

const PRODUCT = `lockstep <command>

Two sides, one machine. Providers check their spec and shipped clients against HTTP.
Integrators ask whether the spec and a published SDK are safe to trust.

lockstep.yaml is the project file. After lockstep init, most commands can omit the spec path.

Provider loop
  inspect [spec]                            read the model
  names [spec] [--why] [--json|--md]        every operation, its name, the rule that chose it
  generate [spec] [--out dir]               kit: SDKs, CLI, MCP server, docs, CI, project file
  verify [spec] [--out dir] [--report dir]  drift gate: fail when the committed kit is stale
  publish [dir] [--npm|--pypi] [--live]     prove then upload; dry run unless --live
  polish [spec] [--out dir] [--review]      prose-only docs into lockstep.lock
  upgrade [spec] [--out dir] [--accept key] apply a frozen naming bump
  check [spec] [--base-url url]             kit, CLI and MCP calls judged against the spec on real HTTP
  explain <code>                            what a finding code means, how to confirm it, how to fix it
  replay <caseId> [--subject id] [--run dir] one case again: expected request, observed request, findings
  propose [spec] [--out scenarios.yaml]     high-signal scenarios
  serve [spec] [--port N]                   reference server from the model
  diff [old] [new] [--observe] [--base-url url] [--files]
  regenerate [old] [new]                    which generated files change
  pr-check [spec] --base <ref> [--write]    spec pull request: impact comment and check
  bump [spec] --base <ref> [--write]        semver bump and changelog from the diff
  sync [spec] [--fleet file] [--write]      fix pull request per SDK repo; dry run unless --write
  audit [--config lockstep.yaml] [--demo]   published clients vs live HTTP
  adapt <package> [--spec file]             map a published SDK by route, write its adapter
  docs-check <docs-dir|url> [--spec f] [--sdk dir]  docs examples vs spec, SDKs and CLI
  run <openapi-or-url>                      generate into lockstep-out

No spec yet
  routes <path|npm:pkg|pypi:pkg|github:org/repo>   every HTTP call site in an SDK's source
  fleet <label=sdk>... [--spec f] [--docs d]      typed SDKs, CLIs and MCP servers judged against a spec or docs
  fix <report.json> [--repo o/r] [--write]       a failing test or repro per shown finding; pull requests with --write
  dashboard <report.json> --repo o/r [--write]   one GitHub issue that lists the findings and acts on ticked boxes
  org <name|domain|npm:pkg|docs-url> [--out dir]   facts about a company's SDKs, CLIs and MCP servers
  audit-surface cli|mcp=<path|github:org/repo|cmd|url> [--spec f]  a hand-built CLI or MCP server against the spec
  recover [--sdk src] [--har f] [--postman f] [--docs d]  draft OpenAPI with provenance
  import har|postman <file> [--out openapi.json]   OpenAPI 3.1 from traffic or a collection
  record --target <api-url> [--out traffic.har] [-- test command]   record your tests to HAR

Integrator
  trust [spec] [--base-url url] [--registry file]  spec vs live GET, plus published-SDK lag
  read <path|npm:pkg|pypi:pkg|github:org/repo> [--spec f] [--claims]  the requests a source sends
  parity [kit] [--surfaces a,b] [--shard i/n] [--jobs n] [--record] [--json]  every tested example on every surface vs the spec's request

Also
  analyze [spec] [--out graph.ndjson]
  init [--out lockstep.yaml] [--force]
  doctor [--online] [--json]                is this machine ready: tools, versions, the kit's generator
  demo-harbor
  demo-evolve

Exit codes
  0 ok, 1 finding, 2 cannot judge (usage, unreadable input, stub, nothing to compare)

Environment and network (any command)
  --env-file <path>       read KEY=value lines from this file; .env is never read on its own
  --pass-env <NAME>       let one more variable through the allowlist (repeatable)
  --explain-env           print the allowed and dropped variable names, never values
  --token-env <NAME>      send the token held in this variable (--token <value> is refused)
  --token-stdin           read the token from stdin
  --allow-private-hosts   fetch URLs on private addresses (link-local and metadata never)
  --cache-dir <path>      where clones and archives are kept (default ~/.cache/lockstep)

Help
  lockstep help [command]
  lockstep help --all
  lockstep --version
`;

const LAB = `
Infra (CI and scripts call these)
  ingest <openapi> --out ir.json
  stats <openapi-or-ir>
  quality-pass [--json]
  artifact-proof [dir] [--previous-manifest file|--initial-release] [--json]
  corpus-stats <manifest.json>
  corpus-apis-guru <census-lock.json> [--update-lock] [--accept-removals] [--json]
  corpus-fetch <manifest.json> [--lock file] [--update-lock] [--json]
  corpus-policy-freeze <manifest.json> [--policy-lock file]
  corpus-compile <manifest.json> [--lock file] [--policy-lock file] [--shard I/N] [--json]
  corpus-check <manifest.json> [--lock file] [--policy-lock file] [--jobs N] [--timeout SECONDS] [--only SUBSTR|--shard I/N] [--json]
  corpus-aggregate <manifest.json> --kind compile|check --input-dir dir [--lock file] [--policy-lock file] [--json]
  surface-manifest [spec] [--out file]      every operation's binding on each surface
  version                                   also --version and -V
  demo-lies

Lab instruments moved to the private bench package: pnpm build:bench, then pnpm bench lab help.
`;

/** Flag lines from a command's FlagSpec list, the list the command itself parses. */
function flagLines(specs: readonly FlagSpec[]): string {
  const width = Math.max(...specs.map((flag) => `${flag.name}${flag.kind === "value" ? " <value>" : ""}`.length));
  return specs.map((flag) => `  ${`${flag.name}${flag.kind === "value" ? " <value>" : ""}`.padEnd(width)}  ${flag.summary ?? ""}`.trimEnd()).join("\n");
}

function fleetHelp(): string {
  return `lockstep fleet <label=source>... [flags]

Judge the SDKs, CLIs and MCP servers you name against a spec or the docs, with
the same judged pipeline as lockstep org --depth judged. Each source is a
local folder, github:org/repo, npm:pkg or pypi:pkg, optionally written
label=source. Nothing is installed or run: each source is read as text. With no
spec and no docs that name 20 operations or more, the reference is what at least
two judged SDKs agree on. A finding is shown only when its kind cleared the
measured precision bar; the rest stay in report.json with the reason. A source
the reader cannot read well enough is listed as not judged and gives no finding.

Flags:
${flagLines(FLEET_FLAGS)}

--json prints the lockstep.fleet/v1 view. --out writes fleet.json (the view),
report.json (lockstep.org-report/v2) and report.html; lockstep fix and
lockstep dashboard read that report.json.
Exit 0 when no shown finding is high or above, 1 when one is, 2 when a source
could not be read, nothing could be judged, or a flag is wrong. See docs/fleet.md.
`;
}

function fixHelp(): string {
  return `lockstep fix <report.json> [flags]

Turn the shown findings of a judged report (lockstep fleet --out or lockstep org
--depth judged --out) into fix plans: a failing test in the SDK's own test
style, a curl repro that exits 1 while the finding stands, a docs edit, or the
regeneration a train owns. Writes fix-report.json, fix-report.html and one
fix/<fingerprint>/ folder per finding to --out. --prove runs each failing test
against the published package in a container with no network. With --repo the
GitHub writes are planned; only --write sends them: one pull request per test or
edit, one issue per repro. No model call makes a plan.

Flags:
${flagLines(FIX_FLAGS)}

Exit 0, or 2 when the file is not a lockstep.org-report/v2 report, a
--finding names no shown finding, or GitHub refused a write. See docs/fix.md.
`;
}

function dashboardHelp(): string {
  return `lockstep dashboard <report.json> --repo owner/name [flags]

Keep one GitHub issue that lists a judged report's shown findings. A finding
with a fix plan gets an approve box, a drifting finding an ignore box, and a
source that could not be judged a run-again box. A run reads the boxes a person
ticked, acts on them (approve opens the fix through the same path as lockstep
fix --write), and rewrites the issue. Without --write nothing is written: the
command prints what it would do.

Flags:
${flagLines(DASHBOARD_FLAGS)}

Exit 0, or 2 when the file is not a lockstep.org-report/v2 report or GitHub
refused a write. See docs/fix.md.
`;
}

/** The org page: the flag lines come from ORG_FLAGS, the list the command itself parses. */
function orgHelp(): string {
  const width = Math.max(...ORG_FLAGS.map((flag) => `${flag.name}${flag.kind === "value" ? " <value>" : ""}`.length));
  const flags = ORG_FLAGS.map((flag) => `  ${`${flag.name}${flag.kind === "value" ? " <value>" : ""}`.padEnd(width)}  ${flag.summary ?? ""}`.trimEnd());
  return `lockstep org <name | domain | npm:pkg | pypi:pkg | maven:group:artifact | https://docs-url> [flags]

Facts about what a company ships for developers: its SDKs, CLIs and MCP
servers, found on GitHub and the package registries. Each fact names what two
files or two answers state, with two links to check it; no judgment, no score.
No repository is cloned in full by default (a file tree the REST API does not
give whole is listed through a blobless partial clone), and nothing is sent to
the company's API unless --probe is given. Without a GitHub token GitHub allows
about 60 REST calls an hour; one org takes about 15 to 45.

Flags:
${flags.join("\n")}

Exit 0 when the report is complete, 2 when it is partial (rate limit, budget,
a repository a network error kept out), on an offline miss, or when the input
or a flag is wrong. Never 1. See docs/org.md.
`;
}

const COMMANDS: Record<string, string> = {
  names: `lockstep names [spec] [--out dir] [--fresh] [--why] [--json|--md] [--strict]

Print every operation, the name each surface gives it, the rule that chose the
name, and the alternatives that lost. Reads lockstep.lock from --out or
generate.out, so pinned names show as pinned; --fresh ignores the lock and
shows what a new kit would get. --why adds the decision trace. --json prints
api, version, style, summary (rule counts and fallback names) and operations,
each with its canonical name and its spelling on all six targets (with --why,
its rule and trace too). --strict exits 1 when any emitted name is a fallback
(a last rung of the collision ladder, an underscore escape or a bare HTTP
verb), with either output. Overrides: x-lockstep-name in the spec, names: in
lockstep.yaml. See docs/naming.md.
`,
  "docs-check": DOCS_CHECK_HELP,
  "audit-surface": `lockstep audit-surface (cli|mcp)=<path | github:org/repo | command | https url> [flags]

Audit a CLI or MCP server a company wrote by hand. Its tools or commands are
read from the source (or listed from the running binary with --blackbox), each
linked to the HTTP requests its handler sends, and compared with a reference:
--spec, --docs, or with neither the sibling SDKs given by --sdk. Findings: a
tool that calls a deprecated or unknown operation, a method or path that
differs, a readOnlyHint on a tool that writes, a default host that does not
answer (--probe), a result its own outputSchema refuses (--blackbox with
--base-url-env). Blame comes from triangulation: one surface against one
spec blames neither side.

A path or github:org/repo is read as source. An https URL is a hosted MCP
server: without --blackbox and a token (--token-env NAME) nothing about it is
provable and the exit is 2. Anything else is a command line, started only
with --blackbox. In call mode the binary talks to a local recording server,
never to the API, and its token variable (--credential-env) holds a
placeholder.

  --spec <file>          the reference (repeat for an API split over files)
  --docs <url|dir>       the reference, instead of --spec
  --sdk <path|github:org/repo>  a sibling SDK: delegation and a vote (repeat)
  --blackbox             start the binary or connect to the URL and list it
  --base-url-env NAME    with --blackbox: call each read-only entry once
  --credential-env NAME  the variable the binary reads its token from
  --probe                one GET / to each default host
  --json                 print lockstep.surface-audit/v1
  --out <file>           also write the JSON here
  --baseline <file>      suppress the findings a baseline lists

Exit 0 audited and no finding of severity high or medium, 1 such a finding,
2 not audited (the reason is printed). lockstep audit --surface cli=<...> is
the same command. See docs/audit-surface.md.
`,
  inspect: `lockstep inspect [spec]

Print resources, operations, and auth from an OpenAPI file or GraphQL SDL.
Then print what the spec declares and the kit does not carry: operations that
were omitted, and constructs kept with reduced fidelity, each with a JSON
pointer into the spec. The full list is in the IR (lockstep analyze --out).
--fetch-refs reads remote $ref URLs first (https, or http on loopback; every redirect hop is checked and private addresses are refused).
Uses api.spec in lockstep.yaml when the path is omitted.
`,
  generate: `lockstep generate [spec] [--out dir] [--previous old-spec] [--mcp code|classic] [--strict] [--dry-run] [--pristine] [--python-lie] [--no-sanitize] [--gate=fast|full] [--skip-gates[=ts,python,go]]

Write the kit folder: TypeScript, Python, Go, a CLI and an MCP server over
one kit table (bin/, agent/), docs, examples, skills, ci/lockstep.yml, package.json, dist/, src/<import>/py.typed, and, when the spec
is passed, lockstep.yaml plus the selected input text as a
source copy at openapi.yaml or schema.graphql, with a final newline added
when needed.
Sanitize operation ids by default.
The MCP server lists one tool per operation while the list fits 12,000
tokens, else four search tools. --mcp is still parsed and changes nothing.
Uses api.spec and generate.out from lockstep.yaml when omitted.
Default out is generated/.
A generated kit can run lockstep generate again from that folder.
Docs: README.md for users (every code block a tested example or a checked static block),
MAINTAINING.md, api.md, reference/<resource>.md, llms.txt, llms-full.txt,
AGENTS.md and skills/<api>-<resource>/SKILL.md.
Also graph.ndjson (the spec as Lockstep read it), surface-manifest.v2.json,
surface-contract.json, and lockstep.lock, which pins each operation's name on
all six targets. A format 1 lock is migrated to format 2 on the first run; the
notes print once. Every surface reads one credential name, <PREFIX>_API_KEY
(or api.tokenEnv), and one base URL name, <PREFIX>_BASE_URL.
Prints kept, degraded and omitted counts per target. --strict exits 1 and
writes nothing when a target omits something the spec declares.
After writing, each SDK is checked offline and generate exits 1 when a check
fails; no package is downloaded and no generated code runs: TypeScript strict
tsc (kit surfaces too), every Python import resolved against the files the
kit wrote and every module compiled (uv --offline), Go gofmt, vet and build.
--gate=fast adds the import of every Python module through uv with pinned
httpx, pydantic and typing-extensions (uv may download them; UV_OFFLINE=1
stays offline). --gate=full adds pyright, pytest, node --test and go test.
--skip-gates skips them all, --skip-gates=ts,python,go the languages named
(--skip-go-gate is --skip-gates=go). A model name a language cannot declare
exits 1 and writes nothing.
--previous old-spec diffs the old spec against this one: CHANGELOG.md gets a
grouped entry on top of the existing history, and MIGRATION.md shows before
and after code for each breaking change.
Hand edits survive: generate merges a changed generated file with your edit
and records the edit in .lockstep/custom.json, keeps a file you deleted
deleted, and never touches custom/**, src/lib/** (or ownership.user in
lockstep.yaml) or what .lockstepignore names. It prints "kept N custom
edits" and one line per conflict, and exits 1 when a conflict is left.
--dry-run lists what would be written and removed and writes nothing.
--pristine drops every custom edit and writes what the generator writes.
See docs/custom-code.md.
`,
  verify: `lockstep verify [spec] [--out dir] [--kit dir] [--config file] [--strict] [--json] [--report dir] [--published npm|pypi [--registry url]]

The drift gate. Nothing is written to the kit. Two checks:
  record       every file against artifact-manifest.json, the record of
               what generation wrote and which Lockstep build wrote it
  fixed point  regenerate in memory from the spec, lockstep.yaml and
               lockstep.lock, and compare byte for byte (when the running
               Lockstep writes the same output as the recorded one)

Each file that is not clean gets a state:
  stale        generation would write different bytes
  edited       the bytes differ from the record: someone edited it by hand
  missing      the record lists it and it is not on disk
  orphaned     an earlier generation wrote it and generation no longer does
  untracked    a file in a generated directory that no generation wrote
  conflict     an unresolved merge of a hand edit (markers, or a
               <file>.lockstep-new beside it)
  unreadable   the file cannot be read
A hand edit or delete that generate recorded in .lockstep/custom.json is
custom (or custom-deleted), and so is a file .lockstepignore or
ownership.user claims: that is not drift. The kit is then custom.

The kit is clean, custom, drift, or generator-upgrade (another Lockstep
build wrote the record; both builds are named).

Exits 0 when the kit is clean, custom, or a generator upgrade; 1 on drift,
or on a generator upgrade with --strict; 2 when there is no usable
artifact-manifest.json. Prints the lockstep commands that fix it.
--kit dir is the kit directory (the same as --out).
--report dir writes verify.json and verify.md (a job summary table).
--published npm|pypi compares the package on the registry (--registry url,
default the public one) with the kit, file by file: exit 1 when they differ.
--json prints the report. Paths in the report are relative.
Uses api.spec and generate.out from lockstep.yaml when omitted.
`,
  polish: `lockstep polish [spec] [--out dir] [--review] [--proposals file]

Propose prose-only doc comments from the IR and write them to
lockstep.lock. Generate then reads the lockfile. Same spec plus same
lockfile is identical bytes.

A diff that touches a signature, type, name, import, or body is
rejected. A mention of a parameter, field, or error that the IR does
not contain is rejected. A reproduced vendor phrase longer than a
short phrase is rejected.

Auto-accept is the default. --review prints the rejection report.
--proposals file applies an explicit list instead of the IR draft.
Re-running an unchanged spec is a no-op.
Uses api.spec and generate.out from lockstep.yaml when omitted.
`,
  upgrade: `lockstep upgrade [spec] [--out dir] [--accept key] [--accept-all]

Show which frozen lockfile units the current naming policy would
change. A unit whose source hash is unchanged stays frozen until it
is accepted. --accept takes a unit key, METHOD /path, or operation
id and may be repeated. --accept-all accepts every pending unit.

Writes lockstep.lock and regenerates only when at least one unit is
accepted. Same spec plus same lockfile is still identical bytes.
Uses api.spec and generate.out from lockstep.yaml when omitted.
`,
  check: `lockstep check [spec]
  subjects   [--kit <dir> | --gen] [--subject <id>]... | [--published <npm:name[@v] | pypi:name[@v] | dir>]...
  target     [--base-url <url>] [--allow-writes <host>]... [--replay <run dir | file.har>] [--emulate <service>]
  input      [--spec <file>] [--scenarios <file>] [--cases <file>] [--write-cases] [--seed <n>] [--limit <cases>] [--evolve | --evolve=gate]
  safety     [--plan] [--max-requests <n>] [--rps <n>] [--teardown <run dir>] [--keep-values] [--trust-subjects] [--no-tag]
  verdict    [--baseline <file>] [--update-baseline --reason <text> [--ticket <t>] [--expires <date>]] [--self-test]
  output     [--record <dir>] [--report <file.html>] [--json] [--max-omitted <n|n%>]

Calls every operation of the spec through each subject and judges what
went over HTTP against the spec itself: the request each subject sent,
the answer it got, how often it sent, and the value it returned.

Subjects: the TypeScript, Python (sync and async) and Go SDKs, the CLI
and the MCP server of a kit. The kit is --kit, else the working directory,
else generate.out of lockstep.yaml, when surface-manifest.v2.json is
there; otherwise one is generated into scratch and removed afterwards
(--gen forces that). A
control sender, which sends the request the spec describes with no SDK
in between, always runs first. --subject names the subjects to run
(ts, python, python-async, go, cli, mcp, control). --subject docs also
runs the examples of the kit's README, each as one call; it runs only
when named, and no operation has to be proven on it.

--published <ref> (repeatable) makes a published SDK a subject instead
of a kit: npm:<name>[@version], pypi:<name>[@version], or a folder that
holds package.json or pyproject.toml (TypeScript and Python). The package
is fetched with no install script (a folder is copied to scratch), its
runtime dependencies are installed offline first, it is read against the
spec, and each operation is called through the public method that sends
it, with a placeholder credential. Each package is judged against the
spec, and the report and --json add a cross-SDK table: per case, the
request fields and returned values where the packages differ after
representation is normalized, the retries each made, and which side
matches the spec. An operation the reader could not bind to a method is
listed as not provable, with the reason.

Target: by default a local stand-in that answers from the spec.
--base-url <url> (alias --against) checks a live API instead. A live
target is read-only: only GET and HEAD are sent, at most 500 requests,
2 per second (--max-requests, --rps), each tagged with the run and the
subject (--no-tag). --allow-writes <host> lets writes go to that host;
the run then creates one resource per subject and removes what it
created when the spec has a delete (--teardown <run dir> does that for
a run that did not finish). The credential is read from the variable
named by --token-env (default LOCKSTEP_TOKEN, or api.tokenEnv in
lockstep.yaml); no subject process ever holds it: subjects get a
placeholder and the proxy swaps it on requests it admits
(--trust-subjects hands it to kit subjects, for signing schemes).
--replay answers from a recorded run. --emulate starts a loopback
fixture of the supported emulate peer and checks it read-only.

--spec <file> names the spec like the first argument; both given must
name one spec.

Input: cases derived from the spec, and flows (list then get, create
then read back). --scenarios <file> runs the flows of that file and
nothing else. --cases reads lockstep.cases.json; --write-cases writes
it. --limit caps the cases and the flows. --plan prints what would be
sent and sends nothing.

Output: text, or lockstep.check/v3 with --json. Every finding has a
code (lockstep explain <code> says what it means), who is blamed, the
exchange that proves it, and a command that runs its case again
(lockstep replay). --record <dir> keeps the run directory:
run.json, exchanges.ndjson, outcomes.ndjson, cases.json, findings.json,
coverage.json, ledger.ndjson, and under exports/ a test per failing
finding (vitest, pytest or go test for a kit's SDK, a curl file for
anything else). A live run stores shapes and salted hashes of bodies
unless --keep-values is given. --report <file.html> writes the access
report: one static page, no script, nothing loaded from anywhere.

--evolve adds answers the spec does not have yet (an unknown field, a
new enum value, a dropped optional field). A subject that throws on one
gets LS-DEC-FORWARD-COMPAT: advisory, or failing with --evolve=gate.
Stand-in only. --self-test plants known lies after the run and prints
how many were caught, per subject and per class, with every miss named.
A lie in the answer is sent to the subject, which makes the call again.
A lie in the request or in the returned value is written into the
recording of the subject's own proven call; the subject's code does not
run again for it. A subject none of whose calls was proven gets no lie
and is printed as NOT MEASURED. It measures the judges on each
subject's traffic, not whether the subject is correct.

Exit 0: no finding fails the run (operations that could not be proven
are listed, they do not fail it). Exit 1: at least one finding blamed
on an SDK, the CLI, the MCP server or the API, at high confidence.
Exit 2: cannot judge (a bad flag, no subject loads, a subject made
calls and none could be proven with no finding to say why, the target
does not answer, the spec is refused, more operations are omitted than
--max-omitted allows, or the spec is GraphQL: REST judgments only).
A finding listed in lockstep-baseline.json does not fail the run until
its expires date; --update-baseline --reason <text> accepts this run's.

Removed: --ir and --gen <dir> (pass the spec and --kit <dir>),
--no-sweep (use --limit), --require-oracle (always on).
Uses api.spec in lockstep.yaml when the path is omitted. The spec may be a URL.
`,
  explain: `lockstep explain <code> [<code>...]

What a finding code means, how to confirm it by hand, the usual causes,
whether it can fail a run, and how to fix it. The code is the one a
finding of check, audit or trust prints (LS-REQ-ROUTE). With no code it
lists every code. Exit 2 for a code that does not exist.
`,
  replay: `lockstep replay <caseId> [--subject <id>] [--run <run dir>] [--kit <dir>] [--cases <file>] [--seed <n>] [--json] [spec]

Runs one case again through one subject and prints the request the spec
describes for the case's input, the request the subject sent, and the
findings. It is the command a finding's repro line names; quote the
case id ("POST /v1/orders#required-only").

The case comes from --cases, from the run directory of --run, from
lockstep.cases.json in the working directory, or from the spec itself
(cases are derived from the spec and a seed, so an id names the same
case every time). The target is the local stand-in with the answer the
case scripts, or the recording of --run. Nothing is sent to a live API.
The kit is --kit, the working directory, or generate.out of
lockstep.yaml when a kit is there; otherwise one is generated into
scratch. --subject defaults to ts.

Exit 0: nothing fails. Exit 1: a finding that fails a run. Exit 2: the
case could not be run (no such case, the subject has no binding).
`,
  propose: `lockstep propose [spec] [--out scenarios.yaml] [--limit N]

Pick scenarios that cover auth, lifecycle, pagination, and schema diversity.
Replace TODO_* values before running them on a shared sandbox.
Uses api.spec in lockstep.yaml when the path is omitted.
`,
  serve: `lockstep serve [spec] [--port N]

Host a reference API from the model. The banner prints the token and how
to send it (header, query, or cookie, per the spec's auth).
Uses api.spec in lockstep.yaml when the path is omitted.
`,
  diff: `lockstep diff [old-openapi] [new-openapi] [--engine auto|oasdiff|native] [--offline] [--targets ts,python,go,cli,mcp] [--files] [--observe] [--base-url url] [--token-env NAME|--token-stdin] [--fetch-refs] [--json] [--fail-on-predicted]

The change between two specs, as one ChangeSet: the wire changes (grouped into
causes), the CLI and MCP surface changes they make, the version each package
needs, and the verdict. --json prints the ChangeSet.
The wire engine is the pinned oasdiff 1.38.0. In auto mode Lockstep uses
LOCKSTEP_OASDIFF, else its cached copy, else downloads it from GitHub and
checks its sha256. When none of that works it runs its native differ and the
first line says REDUCED WIRE COVERAGE. --offline never downloads.
--engine native chooses the native differ and drops that warning.
--files lists the generated files that change, per package.
--observe probes the after-spec reference server. --observe --base-url GETs
live hosts. It does not POST. It does not send LOCKSTEP_TOKEN unless
--token-env or --token-stdin names a token. Path ids come from the spec's own
list reads. --base-url without --observe, and a token without --observe
--base-url, exit 2: nothing would be sent.
--fetch-refs reads remote $ref URLs first; without it a remote $ref is not
followed.
Refused with exit 2 and the reason: --header (observe sends only the bearer
token), --scenarios (no scenario flow is named), --allow-private-spec-url.
Exits 0 (1 with --fail-on-predicted and a breaking change, or when a probe
fails); 2 when the engine is refused or fails, or on a usage error; 3 on the
reduced native fallback.
Uses evolve.before and evolve.after from lockstep.yaml when omitted.
`,
  regenerate: `lockstep regenerate [old-openapi] [new-openapi]

Show which generated files change in each package (the same as diff --files).
Uses evolve.before and evolve.after from lockstep.yaml when omitted.
`,
  "pr-check": `lockstep pr-check [spec] --base <git-ref> | --base-spec <file> [--engine auto|oasdiff|native] [--offline] [--observe] [--fail-on breaking|observed|never] [--allow-breaking] [--approve fingerprint --reason text [--expires YYYY-MM-DD] [--ticket id]] [--repo owner/name] [--pr N] [--out dir] [--sarif file] [--fetch-refs] [--json] [--write] [--verbose]

For a pull request that edits the spec. Builds the same ChangeSet as diff and
reports each breaking change on its spec line, the version each package needs,
and whether the kit's release.json already proposes it. Prints the pull request
comment. Exit 1 when the verdict is failing, 3 when it would pass on the reduced
native fallback, 2 when it cannot judge.
--base reads the spec at the merge base with that ref. In a pull_request workflow
it defaults to the event's base commit.
--fail-on breaking (default) fails on any breaking change that is not approved.
The label lockstep:breaking-ok (read from GitHub when a token is set) and
--allow-breaking approve this run only. --approve <fingerprint> --reason <text>
writes a lasting approval to lockstep-baseline.json.
--observe probes a reference server built from the new spec, as diff --observe does.
--write posts the comment (one per spec file, edited in place) and a check run.
Without it nothing is sent to GitHub. Token: LOCKSTEP_GITHUB_TOKEN, else GITHUB_TOKEN.
In GitHub Actions it also writes annotations and the job summary.
--sarif and --out write SARIF on every run, an empty run when there is no base.
Refused with exit 2 and what to use instead: --docs (lockstep docs-check),
--fleet (lockstep sync --fleet), --scenarios, --allow-private-spec-url,
--token-env and --token-stdin, and --reason, --ticket or --expires without --approve.
`,
  bump: `lockstep bump [spec] --base <git-ref> | --base-spec <file> [--kit dir] [--engine auto|oasdiff|native] [--offline] [--fetch-refs] [--json] [--write]

The version each package and the kit need, from the same ChangeSet as diff.
A change that breaks a caller is major, an addition is minor, anything else that
changes code is patch. Below 1.0.0: major becomes minor, everything else patch.
--write records the release in .lockstep/release.json in the kit, with its
changelog entry. A second run on the same spec pair writes nothing.
Run lockstep generate after it; generate writes CHANGELOG.md from the record.
Refused with exit 2: --scenarios, --verbose (bump sends no GitHub request),
--allow-private-spec-url, --token-env and --token-stdin.
`,
  doctor: `lockstep doctor [--online] [--json]

Not built yet: exits 2. It will check that this machine can generate, verify and
publish a kit: the Node, Python and Go toolchains, the pinned differ, and whether
the kit's recorded generator matches the one running. --online also checks that
the registries and GitHub answer.
`,
  sync: `lockstep sync [spec] [--fleet file] [--base <git-ref> | --base-spec <file>] [--only id[,id]] [--out dir] [--spec-url url] [--force-branch] [--json] [--write] [--verbose]

For each SDK repository in the fleet file (.lockstep/fleet.yml):
generated   regenerate the kit, bump the version, write the changelog, and open
            or update one pull request on branch lockstep/sync-<id>.
handwritten open or update one issue listing missing, changed and removed
            operations with file and line. It never edits hand-written code.
Dry run by default: prints the plan and writes <id>.patch, <id>.pr.md,
<id>.issue.md and plan.json to --out (default .lockstep/sync). No write is sent.
--write sends. A rerun updates the same pull request and issue, or does nothing.
With a token the SDK repository itself is the baseline. Without one the plan is
built from --base. Token: LOCKSTEP_GITHUB_TOKEN, else GITHUB_TOKEN.
The default GITHUB_TOKEN cannot write to other repositories. See docs/github.md.
`,
  trust: `lockstep trust [spec] [--base-url url] [--out dir] [--limit N] [--registry file] [--fail-on-auth]

Integrator report. GET only against the live base URL (or the spec server).
Writes a folder with VERDICT.md, spec-vs-wire findings, auth-class drift, and
published-client surface lag from the adapter registry. The default is 8 GETs;
--limit can lower or raise it, and every report names unprobed coverage.
--registry selects that file. Without it, trust reads the project's
.lockstep/registry.json (written by lockstep adapt) and the package copy,
the project's entry winning for the same package and version.
No accounts. Token from LOCKSTEP_TOKEN only, never written to disk.
Exit 1 on a blocking finding. Exit 2 when no GET returned 2xx (every probe
a 404 or a 401), nothing was probeable, or the spec is the init placeholder.
Uses api.spec in lockstep.yaml when the path is omitted. The spec may be a URL.
--fail-on-auth exits 1 when any GET is refused with 401 or 403, so a wrong or
expired token in CI fails the run instead of skipping those paths.
`,
  audit: `lockstep audit [--config lockstep.yaml|audit.json] [--base-url url] [--out dir] [--explain] [--require-live]
lockstep audit --demo [--out dir]

Compare published clients to live HTTP. Generated replacements stay off
unless includeGenerated is true.
Defaults to lockstep.yaml in the current directory.
Exit 1 on findings. Exit 2 when nothing was compared: no mode: live, 0
scenarios, no client, a client the harness could not drive, or the init
placeholder spec (--allow-stub runs it anyway).
--require-live exits 1 instead when the audit checked nothing: not mode live,
no scenarios, no clients, or no scenario ran. CI nightly jobs pass it.

Named normalization rules waive live-API noise (minted ids, write timestamps,
Content-Type on bodiless requests). Every waiver is listed in normalization.md.
--explain prints why each finding has its severity and confidence, and every
waived difference. The same text is written to EXPLAIN.md.

audit --demo runs the Harbor reference before/after on a local HTTP server
and writes harbor-before/, harbor-after/, and harbor-demo.html.
Harbor is not a customer. The HTML numbers are that run's finding counts.
`,
  adapt: `lockstep adapt <package|npm:pkg|pypi:pkg> [--spec openapi] [--language ts|js|py] [--from-dir ./sdk] [--out file|dir] [--registry file] [--json]

Map a published SDK to spec operations by the HTTP route each method sends,
then write an adapter that runs it with no hand edits. A bare name adapts npm
and PyPI in one run; npm:pkg, pypi:pkg or --language picks one. --from-dir reads
a local checkout (TypeScript, plain JavaScript or Python) instead of installing.
The SDK is read as source and never imported while mapping; installs go to
.lockstep/sdks/ (git-ignored) with lifecycle scripts off.
Each operation gets a target, a confidence and the reasons: high only when the
method sends the operation's verb and path and its resource words agree; a name
match is a low fallback, used only for a method whose route could not be read.
Coverage lists spec operations no method sends (with the method that drifted,
when one fits by name) and routes the SDK sends that the spec does not declare.
Writes adapters/<pkg>_<lang>.ts|py, .lockstep/registry.json (audit and trust
read it), .lockstep/adapt/<id>.md|json, and the clients entry in lockstep.yaml.
pkg@1.2.3 (pypi:pkg==1.2.3) pins a version. --restore reinstalls the recorded
versions into the git-ignored .lockstep/sdks/ without remapping (run it in CI
before audit). --sandbox dir installs there; a folder lockstep did not write is
refused, never wiped. --ctor Class picks the client class.
--exports keeps the v1 name matcher for a package with no readable source.
An operation is missing only when the reader proves the absence; the rest are
not confirmed absent. Exit 0 when every SDK was mapped and judged, 1 when one
failed to install, 2 when none could be mapped or the reader did not judge an
SDK (not judged: the reason is printed). See docs/adapt.md.
`,
  read: `lockstep read <path|npm:pkg|pypi:pkg|github:org/repo> [--spec file]... | [--docs url|dir] [--claims] [--lang id]... [--kind sdk|cli|mcp] [--sibling sdk]... [--deadline seconds] [--json] [--out file]

Read the requests one SDK, CLI or MCP source sends: verb, path template, the
method that sends it, and how each field was read (literal, local, constant,
helper summary, generator pack, the generator's own manifest). A verb or path
guessed from a name is kept, marked, and never matched. Sites that look like
requests and could not be read are listed, never guessed. The source is judged
when at least 0.8 of its request sites were read, or when the answer key it
ships (an embedded spec, an endpoint table) is read at 0.9 or more; otherwise
it is not judged and the reason is named (GraphQL, a generic client, dynamic
dispatch, compiled only, an unread call style, a timeout). Each source is read
in a worker with a deadline and a memory cap; nothing is installed or run.
--claims compares it with --spec or --docs: each operation is sent, differs
(verb, path, parameter names), is undocumented, is absent with a proof (the
region is fully read and no string in the source names the route), or is not
confirmed absent, which is never reported as drift.
--sibling (with --kind cli or mcp) reads the company's own SDK first; a call
the source makes on it gets the SDK's request, and a call that matches no
method the SDK read stays unread. Commands and tools are named as a user
types them.
Exit 0 read (and with --claims no high or medium finding), 1 a high or medium
finding, 2 not judged or the source cannot be resolved (cannot judge).
See docs/cli.md.
`,
  routes: `lockstep routes <path|npm:pkg|pypi:pkg|github:org/repo> [--language ts,py,go,php,rb,java,cs] [--json] [--out routes.json]

Read every HTTP call site out of SDK source: verb, path template, query and
body parameter names, file and line, and the SDK method that makes the call.
TypeScript and JavaScript are read with the TypeScript compiler, Python, Go,
Java, PHP, Ruby and C# with tree-sitter (the old python3 -I and tokenizer
readers still run next to Python, Go, Java, PHP and Ruby), each followed
through locals, constants and helpers by one evaluator. Nothing is installed, imported or
executed. Call sites that look like HTTP calls but could not be read are listed
as unparsed, never guessed; a verb guessed from a name is never a call site.
The source is judged when 80% of its call sites were read (or its own answer
key at 90%); otherwise it is "not judged" with a typed reason (generic-client,
call-style-unread, timeout, ...), which says nothing about what it sends.
Exit 0 when call sites were found, 2 when none were (cannot judge).
See https://github.com/EfeDurmaz16/lockstep/blob/main/docs/fleet.md
`,
  fleet: fleetHelp(),
  fix: fixHelp(),
  dashboard: dashboardHelp(),
  org: orgHelp(),
  recover: `lockstep recover [--sdk <path|npm:pkg|pypi:pkg|github:org/repo>]... [--har traffic.har]... [--postman collection.json]... [--docs url|dir|file]... [--out dir] [--title text] [--base-url url] [--redact name]... [--force] [--json]

Draft an OpenAPI 3.1 document for an API that has none. SDK call sites give
routes, parameter and body names; HAR traffic and Postman saved responses give
types, inferred from observed JSON (optional and nullable fields, enums only
with enough samples, formats); docs pages give routes that no SDK calls.
Every operation, parameter, body, response and property carries
x-lockstep-source: which evidence, how many samples, what confidence.
Writes openapi.json, review.md (conflicts between sources and guesses, most
important first) and recover.json to --out, default lockstep-recover. A route
that traffic contradicts (a typo the API never answered) is left out and
reported. Refuses to overwrite a spec it did not write unless --force.
Exit 0 draft written, 2 nothing could be recovered.
See docs/recover.md.
`,
  import: `lockstep import har <file.har> [--out openapi.json] [--title text] [--base-url url] [--force]
lockstep import postman <collection.json> [--out openapi.json] [--title text] [--base-url url] [--force]

OpenAPI 3.1 from one HAR 1.2 recording or one Postman v2.1 collection, with
x-lockstep-source on every element. Browser noise (scripts, styles, images)
is skipped and credentials are redacted on read. Prints the document when
--out is omitted. For a review report, or to combine sources, use recover.
See docs/recover.md.
`,
  record: `lockstep record --target <api-url> [--out traffic.har] [--port N] [--env NAME] [--redact name]... [--max-body bytes] [-- <test command>]

A local reverse proxy that forwards to --target and writes every exchange to
a HAR file while your own tests run. With a command after --, runs it with
NAME (and LOCKSTEP_RECORD_URL) set to the proxy URL and stops when it exits;
without one, records until Ctrl-C. Authorization keeps only its scheme word,
cookies and API key headers keep only their names, and secret-named query,
form, XML and JSON fields are replaced with [REDACTED] before anything is
stored, whatever content type the body claims. Exchanges go to
<out>.journal.ndjson as they happen; the HAR is written once on exit, and
recover --har reads a journal a killed run left behind. Bodies over
--max-body (default 65536 bytes) are forwarded but not stored.
Exit: the test command's result, or 2 when nothing was recorded.
Next: lockstep recover --har traffic.har. See docs/recover.md.
`,
  run: `lockstep run <openapi-or-url>

Fetch or read a spec and write the kit folder to lockstep-out.
Same surfaces as lockstep generate, including CI and lockstep.yaml.
`,
  analyze: `lockstep analyze [spec] [--out graph.ndjson]

Print operation, resource, schema, and auth counts.
--out writes the graph Lockstep read as graph.ndjson. A path ending in .json
gets the older ir.json shape instead, with a notice.
Uses api.spec in lockstep.yaml when the path is omitted.
`,
  init: `lockstep init [--out lockstep.yaml] [--force] [--ci]

Find the spec (OpenAPI, Swagger, or GraphQL SDL) in this folder, its
spec/, specs/, api/, openapi/, docs/ ... folders, and its parents up to the
git root. Take name and api.baseUrl from it, and publish.repository from the
git remote origin. Write lockstep.yaml. Beside a real spec it writes no
placeholder scenarios or adapters: run lockstep propose and lockstep adapt.
When no spec is found, say so, write a placeholder openapi.yaml, adapters and
a scenario file, and set api.stub: true; check, audit, and trust refuse it.
--ci also writes .github/workflows/lockstep.yml at the git root (kept unless
--force).
Refuses to overwrite an existing yaml unless --force is set.
Does not overwrite an existing openapi.yaml.
`,
  "demo-harbor": `lockstep demo-harbor [--out dir]

Harbor reference demo. Not a customer.
Same run as lockstep audit --demo.
Published Python 0.1.0 fails. The patched client passes.
Writes harbor-before/, harbor-after/, and harbor-demo.html.
`,
  "demo-evolve": `lockstep demo-evolve

Harbor 2026-08 vs 2026-09 predicted and observed impact.
`,
  "surface-manifest": `lockstep surface-manifest [spec] [--out file] [--config file] [--mcp code|classic] [--no-sanitize]

Generate the kit in memory with the project's settings and print surface
manifest v2: for every operation key, the name and argument order each
surface (TypeScript, Python, Go, CLI, MCP, docs) gives it, plus each
surface's credential and base-URL variable as its emitter wrote it. --out
writes the file instead of printing it. Kits do not ship this file yet.
`,
  version: `lockstep version
lockstep --version

Print the Lockstep version and exit 0.
`,
  "quality-pass": `lockstep quality-pass [--json]

Regenerate every registered kit twice, compare byte identity with the
reviewed golden corpus, inspect the sold TypeScript and Python public
surfaces, and replay artifact proofs bound to the exact output hashes.
This internal production gate never invokes a model or edits a kit.
`,
};

/**
 * True when lockstep's own arguments ask for help. Everything after "--" belongs to
 * the command `lockstep record` runs, so `record -- node test.js --help` runs the test.
 */
export function wantsHelp(argv: readonly string[]): boolean {
  const split = argv.indexOf("--");
  const own = split === -1 ? argv : argv.slice(0, split);
  return own.includes("--help") || own.includes("-h");
}

/** True when `lockstep help <topic>` has a page for this name. */
export function hasHelpTopic(topic: string): boolean {
  return Object.hasOwn(COMMANDS, topic);
}

export function formatHelp(topic?: string, all = false): string {
  if (topic && topic !== "--all") {
    return COMMANDS[topic] ?? `unknown command ${topic}\n\n${PRODUCT}`;
  }
  return all ? `${PRODUCT}${LAB}` : PRODUCT;
}
