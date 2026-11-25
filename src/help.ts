import { ORG_FLAGS } from "./commands/org.js";
import { DOCS_CHECK_HELP } from "./docs-check/help-text.js";

const PRODUCT = `lockstep <command>

Two sides, one machine. Providers check their spec and shipped clients against HTTP.
Integrators ask whether the spec and a published SDK are safe to trust.

lockstep.yaml is the project file. After lockstep init, most commands can omit the spec path.

Provider loop
  inspect [spec]                            read the model
  names [spec] [--why] [--json|--md]        every operation, its name, the rule that chose it
  generate [spec] [--out dir]               kit: SDKs, CLI, mcp.ts, docs, CI, project file
  verify [spec] [--out dir] [--report dir]  drift gate: fail when the committed kit is stale
  publish [dir] [--npm|--pypi] [--live]     prove then upload; dry run unless --live
  polish [spec] [--out dir] [--review]      prose-only docs into lockstep.lock
  upgrade [spec] [--out dir] [--accept key] apply a frozen naming bump
  check [spec]                              sampled temporary-surface checks vs local HTTP
  propose [spec] [--out scenarios.yaml]     high-signal scenarios
  serve [spec] [--port N]                   reference server from the model
  diff [old] [new] [--observe] [--base-url url] [--scenarios file]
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
  fleet <sdk>... [--docs url|dir] [--spec file]    SDK by SDK by docs drift matrix
  org <name|domain|npm:pkg|docs-url> [--out dir]   facts about a company's SDKs, CLIs and MCP servers
  recover [--sdk src] [--har f] [--postman f] [--docs d]  draft OpenAPI with provenance
  import har|postman <file> [--out openapi.json]   OpenAPI 3.1 from traffic or a collection
  record --target <api-url> [--out traffic.har] [-- test command]   record your tests to HAR

Integrator
  trust [spec] [--base-url url] [--registry file]  spec vs live GET, plus published-SDK lag
  read <path|npm:pkg|pypi:pkg|github:org/repo> [--spec f] [--claims]  the requests a source sends

Also
  analyze [spec] [--out graph.ndjson]
  init [--out lockstep.yaml] [--force]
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
  inspect: `lockstep inspect [spec]

Print resources, operations, and auth from an OpenAPI file or GraphQL SDL.
Then print what the spec declares and the kit does not carry: operations that
were omitted, and constructs kept with reduced fidelity, each with a JSON
pointer into the spec. The full list is in the IR (lockstep analyze --out).
--fetch-refs reads remote $ref URLs first (https, or http on loopback; every redirect hop is checked and private addresses are refused).
Uses api.spec in lockstep.yaml when the path is omitted.
`,
  generate: `lockstep generate [spec] [--out dir] [--previous old-spec] [--mcp code|classic] [--strict] [--python-lie] [--no-sanitize]

Write the kit folder: TypeScript, Python, Go, CLI, an mcp.ts dispatch module,
docs, skills, ci/lockstep.yml, package.json, dist/, src/<import>/py.typed, and, when the spec
is passed, lockstep.yaml plus the selected input text as a
source copy at openapi.yaml or schema.graphql, with a final newline added
when needed.
Sanitize operation ids by default.
Code mode exposes two tool definitions, search and execute, over the full
catalog. --mcp classic (or generate.mcp: classic in lockstep.yaml) exposes
one tool definition and dispatch branch per modeled operation through shared
callTool, and refuses a spec with more than 15 modeled operations.
Uses api.spec and generate.out from lockstep.yaml when omitted.
Default out is generated/.
A generated kit can run lockstep generate again from that folder.
Docs: README.md for users (every example runs in check claim 4),
MAINTAINING.md, api.md, reference/<resource>.md, llms.txt, llms-full.txt,
AGENTS.md and skills/<api>-<resource>/SKILL.md.
Also graph.ndjson (the spec as Lockstep read it), surface-manifest.v2.json,
surface-contract.json, and lockstep.lock, which pins each operation's name on
all six targets. A format 1 lock is migrated to format 2 on the first run; the
notes print once. Every surface reads one credential name, <PREFIX>_API_KEY
(or api.tokenEnv), and one base URL name, <PREFIX>_BASE_URL.
Prints kept, degraded and omitted counts per target. --strict exits 1 and
writes nothing when a target omits something the spec declares.
--previous old-spec diffs the old spec against this one: CHANGELOG.md gets a
grouped entry on top of the existing history, and MIGRATION.md shows before
and after code for each breaking change.
`,
  verify: `lockstep verify [spec] [--out dir] [--config file] [--json] [--report dir]

The drift gate. Regenerate the kit in memory from the spec, lockstep.yaml,
and the committed lockstep.lock, then compare every file byte for byte with
the kit under generate.out. Nothing is written to the kit.

Each drifted file gets a state and a cause:
  stale     generation would write different bytes; the cause names the
            input that moved: the spec, lockstep.yaml, lockstep.lock, or,
            when none moved, the Lockstep version (generator)
  edited    the bytes differ from artifact-manifest.json, the record of what
            generation wrote, so someone edited the file by hand
  missing   generation writes it and it is not committed
  orphaned  an earlier generation wrote it and generation no longer does

Exits 1 on any drift, an unreadable or missing lockstep.lock, or a kit with
no artifact-manifest.json, and prints the command that fixes it.
--report dir writes verify.json and verify.md (a job summary table).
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
  check: `lockstep check [spec] [--limit N] [--max-omitted N|N%] [--no-sweep] [--require-oracle] [--json]
lockstep check [spec] --against <url> [--limit N] [--token-env NAME|--token-stdin] [--header 'K: V']
lockstep check [spec] --emulate <service> [--limit N]
lockstep check --ir graph.ndjson --base-url <url> --gen <dir>

First form regenerates fresh temporary surfaces from the resolved spec,
starts a spec-derived reference server,
and runs four sampled checks: generated SDKs equal HTTP for proposed
runnable scenarios, selected CLI --json calls equal the SDK, selected
direct mcp.ts dispatch calls equal the SDK, and the generated README
examples block runs. It does not read generate.out or its lockfile.

Coverage: the claims run on every operation the compiler modeled. Each
declared operation gets one status: proven (three languages matched HTTP
in a scenario), swept (one synthesized TypeScript call matched HTTP),
failed, skipped (with the reason), or omitted (declared, not modeled,
never verified). Omitted operations are listed and fail the run only when
they exceed --max-omitted, a count or a share of declared operations
(default 10%). --no-sweep leaves unsampled operations skipped.
The reference server also validates every request against the raw OpenAPI
or Swagger document, not the compiled IR: route, credential, required
parameters, content type, and required JSON, form and multipart fields.
A kit that drops a body the document requires fails with the cause.
--require-oracle fails the run when that validation cannot run (the
source is not an OpenAPI or Swagger document). --max-omitted, --no-sweep
and --require-oracle apply to the local check only.
--json prints the lockstep.check/v2 result with per-operation status.

--against probes every parameter-free GET and seeded GET-by-id calls, then
compares generated TypeScript, sync Python, and async Python with an
independent HTTP oracle on covered GETs. No candidates is inconclusive
without contacting the oracle. All candidates returning no HTTP status means
the oracle is unreachable. Only a successful response is covered.
Every other outcome (an unimplemented route, an auth or rate-limit refusal,
a server error, a GraphQL error envelope, a transport failure) is recorded
as an emulator gap: out of the vote, never able to fail the run and never
able to turn it green.
The generated reference server votes only where comparison is meaningful
and can abstain for auth or different data populations; the oracle wins
ties. A claim with no evidence behind it is never ticked.
Reachable zero coverage, an operation limit that left eligible GETs unprobed,
or a reference comparison that never ran all read INCONCLUSIVE and exit 2.
--limit caps how many operations are probed (default 20); anything
past the cap is listed as unprobed rather than silently dropped.
--emulate starts a loopback-only fixture with the exact supported emulate
peer, records its version and fixed seed-recipe evidence, and closes it.
It measures generator compatibility, not live vendor truth, and points you
back at --against when the optional emulate peer is not installed.

Names which sampled check failed. Exit 1 on a failed check, 2 on an
inconclusive one or on the init placeholder (--allow-stub runs it anyway).
That is not a published-client audit. Use audit for that.
Uses api.spec in lockstep.yaml when the path is omitted. The spec may be a URL.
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
  diff: `lockstep diff [old-openapi] [new-openapi] [--scenarios file] [--observe] [--base-url url] [--header k:v] [--token-env NAME|--token-stdin] [--json] [--fail-on-predicted]

Predicted impact by default. Exit 0 unless --fail-on-predicted.
--observe probes the after-spec reference server. Exit 1 if a probe fails.
--observe --base-url GETs live hosts. It does not POST.
Live observe exits 1 only when a predicted removal is gone on the wire.
Spec-ahead (still present) is not a live break.
It does not send LOCKSTEP_TOKEN unless --token-env or --token-stdin names a token.
Uses evolve.before / evolve.after / evolve.scenarios from lockstep.yaml when omitted.
`,
  regenerate: `lockstep regenerate [old-openapi] [new-openapi]

Show which generated files and symbols change.
Uses evolve.before and evolve.after from lockstep.yaml when omitted.
`,
  "pr-check": `lockstep pr-check [spec] --base <git-ref> | --base-spec <file> [--observe] [--scenarios file] [--docs dir] [--fleet file] [--fail-on breaking|observed|never] [--allow-breaking] [--repo owner/name] [--pr N] [--out dir] [--sarif file] [--json] [--write] [--verbose]

For a pull request that edits the spec. Compares the spec to its base and reports:
breaking changes with the spec line, which SDK methods and files change in each
language, the version bump each SDK needs, and which docs examples call a changed
operation. Prints the pull request comment. Exit 1 when the verdict is failing.
--base reads the spec at the merge base with that ref. In a pull_request workflow
it defaults to the event's base commit.
--fail-on breaking (default) fails on any breaking change unless the pull request
has the label lockstep:breaking-ok or --allow-breaking is passed.
--observe probes a reference server built from the new spec, as diff --observe does.
--write posts the comment (one per spec file, edited in place) and a check run.
Without it nothing is sent to GitHub. Token: LOCKSTEP_GITHUB_TOKEN, else GITHUB_TOKEN.
In GitHub Actions it also writes annotations and the job summary.
`,
  bump: `lockstep bump [spec] --base <git-ref> | --base-spec <file> [--kit dir] [--json] [--write]

Semver bump per SDK and a changelog entry, from the spec diff.
Breaking is major, additive is minor, anything else that changes code is patch.
Below 1.0.0: breaking is minor, everything else is patch.
The current version is read from release-manifest.json in the kit, else publish.version.
--write sets publish.version in lockstep.yaml and updates CHANGELOG.md in the kit.
Run lockstep generate after it; generate keeps the changelog.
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
  routes: `lockstep routes <path|npm:pkg|pypi:pkg|github:org/repo> [--language ts,py,go,php,rb,java] [--json] [--out routes.json]

Read every HTTP call site out of SDK source: verb, path template, query and
body parameter names, file and line, and the SDK method that makes the call.
TypeScript and JavaScript are read with the TypeScript compiler, Python and Go
with tree-sitter (the old python3 -I and tokenizer readers still run next to
them), PHP, Ruby and Java with a tokenizer, each followed through locals,
constants and helpers by one evaluator. Nothing is installed, imported or
executed. Call sites that look like HTTP calls but could not be read are listed
as unparsed, never guessed; a verb guessed from a name is never a call site.
The source is judged when 80% of its call sites were read (or its own answer
key at 90%); otherwise it is "not judged" with a typed reason (generic-client,
call-style-unread, timeout, ...), which says nothing about what it sends.
Exit 0 when call sites were found, 2 when none were (cannot judge).
See https://github.com/EfeDurmaz16/lockstep/blob/main/docs/fleet.md
`,
  fleet: `lockstep fleet <sdk>... [--docs url|dir|file] [--spec openapi] [--out dir] [--title text] [--stale-days N] [--no-registry] [--json]

Compare N SDKs with each other, and with docs or a spec when given. Each
<sdk> is a path, npm:pkg, pypi:pkg or github:org/repo, optionally written
label=source. Writes fleet.json, fleet.md and fleet.html (one self-contained
file) to --out, default lockstep-fleet: the operation by surface matrix,
package version, release date and release lag per SDK from the public
registries (read only), and ranked drift findings with file:line evidence.
A source the reader does not judge stays a column, marked "not judged: <reason>",
and gives no drift. An SDK lacks an operation only when the absence is proven;
the rest are counted as not confirmed absent. With docs too thin to cover what
the SDKs send, no route is called undocumented.
No spec is needed. Exit 0 no drift, 1 drift, 2 cannot judge.
See https://github.com/EfeDurmaz16/lockstep/blob/main/docs/fleet.md
`,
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
  init: `lockstep init [--out lockstep.yaml] [--force]

Find the spec (OpenAPI, Swagger, or GraphQL SDL) in this folder, its
spec/, specs/, api/, openapi/, docs/ ... folders, and its parents up to the
git root. Take name and api.baseUrl from it. Write lockstep.yaml, adapters,
and a scenario file. When no spec is found, say so, write a placeholder
openapi.yaml, and set api.stub: true; check, audit, and trust refuse it.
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
