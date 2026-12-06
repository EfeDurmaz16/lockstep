# CLI

The product command is `lockstep` after install, or `pnpm lockstep` in this repository after `pnpm build`.

```bash
pnpm lockstep help
pnpm lockstep help diff
pnpm lockstep help --all
```

| Command | Job |
| --- | --- |
| `inspect` | Read the model and list what the spec declares that the kit does not carry (`docs/omissions.md`). `--fetch-refs` reads remote `$ref` URLs first |
| `names` | Every operation, its name on each surface, the rule that chose it. See [naming](naming.md) |
| `generate` | Write the SDKs, the CLI, the MCP server, docs, examples, skills, package.json, lockfile |
| `verify` | Drift gate. Regenerate in memory and compare with the committed kit byte for byte. Exit 1 with one row per stale, edited, missing, or orphaned file and the fix. See [ci.md](ci.md) |
| `polish` | Prose-only docs into `lockstep.lock` |
| `upgrade` | Accept a frozen naming bump. `--accept key` or `--accept-all` |
| `check` | Call every operation through each subject (the TypeScript, Python and Go SDKs, the CLI and the MCP server of the kit in the working directory, else of a kit generated into scratch) and judge what went over HTTP against the spec. The target is a local stand-in that answers from the spec. See [verification.md](verification.md) |
| `check --spec <file>` | The spec to check, the same as naming it as the first argument. Both given must name one spec, else exit 2 |
| `check --published <ref>` | A published SDK as a subject instead of a kit: `npm:<name>[@v]`, `pypi:<name>[@v]`, or a folder with `package.json` or `pyproject.toml` (TypeScript and Python); repeatable. Each is judged against the spec, and two or more get a cross-SDK table (`cross` in the JSON, a report section): where they differ on the same calls, and which side matches the spec |
| `check --kit <dir>`, `--gen`, `--subject <id>` | Which kit, and which subjects of it (`ts`, `python`, `python-async`, `go`, `cli`, `mcp`, `control`). `--subject docs` also runs the examples of the kit's README, each as one call judged on its wire; it runs only when named, and no operation has to be proven on it |
| `check --base-url <url>` | Check a live API instead of the stand-in (`--against` is an alias). Read-only: only GET and HEAD, at most 500 requests, 2 per second (`--max-requests`, `--rps`), tagged with the run and the subject (`--no-tag`). The credential comes from `--token-env` and no subject process holds it |
| `check --allow-writes <host>` | Let writes go to that host: one created resource per subject, removed afterwards when the spec has a delete. `--teardown <run dir>` removes what an unfinished run left |
| `check --scenarios <file>`, `--cases <file>`, `--write-cases`, `--seed`, `--limit` | What is sent: the flows of a scenario file and nothing else, the cases of `lockstep.cases.json`, or fewer of the derived ones |
| `check --plan` | Print what would be sent and send nothing |
| `check --record <dir>`, `--replay <dir>` | Keep the run directory; answer a later run from it. A live run stores shapes and salted hashes of bodies unless `--keep-values` |
| `check --self-test` | Plant known lies at the request, the answer and the returned value of each subject's own proven calls and report how many a green run would have missed (`selfTest` in the JSON). A subject none of whose calls was proven is printed as NOT MEASURED. A request or result lie is written into the recording; only a lie in the answer reaches the subject's code |
| `check --evolve`, `--evolve=gate` | Add answers the spec does not have yet (a new field, a new enum value) and report a client that breaks on them; advisory, or failing the run with `=gate`. Stand-in only |
| `check --report <file.html>` | Write the access report as one static HTML file. With `--record`, a test per failing finding is written under `<run dir>/exports` |
| `check --baseline <file>`, `--update-baseline --reason <text>` | Findings in `lockstep-baseline.json` do not fail the run until their `expires` date |
| `check --max-omitted <n\|n%>` | Refuse (exit 2) when unwaived omitted operations exceed a count or a share of declared operations. Default `10%` |
| `check --json` | Print the `lockstep.check/v3` verdict: kernel findings, the fingerprints that fail the run, and one row per declared operation and subject |
| `check --emulate <service>` | The live target is a loopback fixture from the pinned optional `emulate` peer, checked read-only. Measures generator compatibility, not vendor truth |
| `check --legacy` | Removed with the engine `check` ran on before: exit 2, with the replacement named. `--no-sweep`, `--require-oracle` and `--ir` are refused the same way |
| `propose` | High-signal scenarios. Humans replace `TODO_*` |
| `serve` | Reference server from the model |
| `diff` | The ChangeSet between two specs: wire causes, CLI and MCP surface changes, the version each package needs, the verdict. Exit 0 on a predicted break (1 with `--fail-on-predicted`), 3 on the reduced native fallback. `--engine auto\|oasdiff\|native`, `--offline`, `--files`, `--fetch-refs`. `--header`, `--scenarios` and `--allow-private-spec-url` exit 2 with the reason. See [change-impact.md](change-impact.md) |
| `diff --observe` | Probe the stand-in of the new spec. Results are labeled stand-in, never observed |
| `diff --observe --base-url` | Live GET probes. Path ids come from the spec's own list reads. Exit 1 only if a predicted removal is gone. Only these results are observed. `--base-url` without `--observe`, and `--token-env` without `--observe --base-url`, exit 2 |
| `regenerate` | Which generated files change, per package (the same as `diff --files`) |
| `pr-check --base <ref>` | Spec pull request: each breaking cause on its spec line, the version each package needs, and whether `.lockstep/release.json` proposes it. One comment and a check run with `--write`. `--approve <fingerprint> --reason` writes a lasting approval (`--reason`, `--ticket` and `--expires` exit 2 without `--approve`). `--sarif` is written on every run. `--docs` (use `docs-check`), `--fleet` (use `sync --fleet`), `--scenarios`, `--allow-private-spec-url` and `--token-env` exit 2 with the reason. See [github.md](github.md) |
| `bump --base <ref>` | The level each package needs and the kit's next version. `--write` records it in the kit's `.lockstep/release.json`; a rerun on the same pair writes nothing. Then `generate` renders `CHANGELOG.md`. `--scenarios`, `--verbose`, `--allow-private-spec-url` and `--token-env` exit 2 with the reason |
| `sync` | The release train: one rolling pull request per generated target on `lockstep/<id>`, one issue per hand-written target, 0 writes on a rerun. Dry run unless `--write`. See [train.md](train.md) |
| `verify` | The drift gate: the kit against `artifact-manifest.json` and a fresh generation. Exit 0 clean, custom or generator upgrade (1 with `--strict`), 1 drift, 2 no record. `--published npm\|pypi` compares the registry package. See [custom-code.md](custom-code.md) for sealed hand edits |
| `generate --dry-run`, `--pristine` | List what generate would write; drop every sealed hand edit and write the kit as generated |
| `doctor` | Tools, versions, the cached differ and the kit's recorded generator. `--online`, `--json`. Exit 1 when a required tool is missing |
| `audit` | Published clients against the spec on real HTTP, on the evidence engine: each configured client is a subject, scenarios are authored flows. Read-only on a live API unless `live.allowWrites` names its host. Writes `report.json`, `REPORT.md`, `report.html` and `repro/` ([audit.md](audit.md)) |
| `audit --explain` | Also print what each finding code that was raised means |
| `audit --demo` | Harbor before/after folders and `harbor-demo.html` |
| `trust` | Integrator folder: the spec against a live API with GET and HEAD only, the project's configured clients as subjects, plus published-SDK lag and explicit coverage. Writes `report.json`, `REPORT.md` and `report.html` |
| `explain <code>` | What a finding code means, how to confirm it by hand, and the usual fix. Exit 2 for an unknown code |
| `replay <case> [--subject <id>] [--run <dir>]` | Send one case again through one subject, on the stand-in or on a recorded run, and print the expected request, the observed request and the findings. A finding's `repro.command` is this line |
| `adapt` | Draft a published-SDK adapter from a sandbox install |
| `read` | The requests one SDK, CLI or MCP source sends, how each field was read, and whether the source is judged. `--claims` compares it with `--spec` or `--docs`. See [The read command](#the-read-command) |
| `parity [kit]` | Run every tested example of a kit (`examples/catalog.yaml`) on every surface (`http`, `ts`, `python`, `python-async`, `go`, `cli`, `mcp`) against a stand-in, and compare each with the `http` column, the request the spec gives for the example's values. Every README fence must be a tested example (`<!-- example: <id> <lang> -->` and its text) or a static kind; any other is `LS-PARITY-FENCE`. `--surfaces a,b` picks surfaces, `--shard i/n` and `--jobs n` split the run, `--record` writes `examples/recordings.json` from the `http` column for the next `generate`, `--json` prints `lockstep.parity/1`. Exit 0 when every cell matches or is excluded (at most 1 percent excluded) and every fence is proven, 1 on a difference, 2 when it cannot run |
| `docs-check` | Docs examples (curl, HTTP, TS, JS, Python, CLI, JSON samples) vs the spec, SDK sources and CLI source. See `docs/docs-check.md` |
| `run` | Generate a kit into `lockstep-out` from one OpenAPI path or URL. A docs page is refused with the no-spec commands named |
| `org <name\|domain\|npm:pkg\|docs url>` | Facts about a company's SDKs, CLIs and MCP servers from public data, two links per fact. `--out <dir>` writes `facts.json`, `facts.html`, `inventory.json`; `--json` prints the report; `--probe` sends at most 25 GET requests without credentials. See [org.md](org.md) |
| `init` | Write `lockstep.yaml` |

`lockstep help --all` adds the infra and demo commands CI and scripts call. Lab instruments are not lockstep commands; in a checkout they run as `pnpm bench lab <name>` after `pnpm build:bench`.

JSON: `diff --json`.

## Environment, tokens and network

These flags work on every command. They are read once, at the start, before the command runs.

| Flag | What it does |
| --- | --- |
| `--env-file <path>` | Read `KEY=value` lines from this file. `.env` and `.env.local` are never read on their own. A line without `=` is an error, and a name that can make a child process load code (`NODE_OPTIONS`, `PYTHONPATH`, `LD_PRELOAD`, `GIT_SSH_COMMAND` and the rest of the never list) is refused even from the file |
| `--pass-env <NAME>` | Let one more variable through the allowlist. Repeat it for more. A name on the never list is refused |
| `--explain-env` | Print the names that are allowed and the names that were dropped, never a value, and exit 0 |
| `--token-env <NAME>` | Send the token held in this variable. `--token <value>` exits 2: a value on the command line is visible to every process on the machine |
| `--token-stdin` | Read the token from stdin |
| `--allow-private-hosts` | Fetch URLs on private addresses (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7). Link-local and metadata addresses are never fetched. Loopback needs no flag |
| `--cache-dir <path>` | Where `routes` and `fleet` keep clones and archives. Default `$XDG_CACHE_HOME/lockstep`, else `~/.cache/lockstep` |

Lockstep and every process it starts see only allowlisted variables: `PATH`, `HOME`, locale, temp, proxy and CA settings, the Go, uv and Python paths, the GitHub Actions names, every `LOCKSTEP_*` name, and the token variable `lockstep.yaml` names in `api.tokenEnv`. `--explain-env` lists what was dropped. A token written into `lockstep.yaml`, an audit config or a scenario file exits 2 with the file and line; name an environment variable instead. A token sent over plain http to a host that is not loopback exits 2 before any request. See [security.md](security.md).

## Exit codes

One table for every command. A CI step or a bot can tell "drift found" (1) from "fix the setup" (2).

| Exit | Name | Meaning |
| --- | --- | --- |
| 0 | ok | The command ran and judged. Nothing disagreed. |
| 1 | finding | The command ran and judged. Something disagreed: a mismatch, a failed claim, an observed break, audit findings, or a `check` finding blamed on an SDK, the CLI, the MCP server or the API. |
| 2 | cannot judge | The command could not judge: a usage error, an unreadable or unsupported input, the init stub, an unreachable server, or nothing to compare. The output names the next command to run. |
| 3 | reduced coverage | The change engine judged on its native fallback because the pinned oasdiff could not be had, and found nothing it could fail on. `diff`, `pr-check`, `bump` and `demo-evolve` return it; the first line of their output says REDUCED WIRE COVERAGE. `--engine native` makes the fallback a choice and returns 0. |

A run with no evidence is never a pass. Each of these exits 2 and prints `lockstep <command> cannot judge: <reason>` followed by `Next:` and the commands to run:

| Command | Exits 2 when |
| --- | --- |
| any | usage error, unknown flag, missing or unreadable spec, unsupported format, spec URL that does not answer 2xx, any thrown error, stdout closed before the output was written (`lockstep inspect \| head`), unless an exit code was already set |
| `check`, `audit`, `trust` | the spec is the placeholder `lockstep init` wrote, unless `--allow-stub` |
| `check` | the spec declares no operation to call (a webhooks-only document has none), it is GraphQL (REST judgments only), or more operations are omitted than `--max-omitted` allows |
| `check --base-url`, `check --emulate` | nothing answers at the URL, every answer is 401 or 403, or the spec declares a credential and none is set |
| `audit` | more operations are omitted than the engine accepts, the config names a token variable and no token is set, the scenarios file is missing or unreadable, nothing answers at the URL, no configured client loads, or the run passes with no client configured (nothing was compared) |
| `trust` | more operations are omitted than the engine accepts, `--limit 0`, no token when the spec declares a credential, nothing answers at the URL, or every answer is 401 or 403 |
| `adapt` | the package mapped 0 operations (no registry entry is written), or the reader did not judge the SDK it mapped: nothing is called missing |
| `read` | the source is not judged (the reason is printed as `not judged: <reason>`), or cannot be resolved |
| `routes` | no call site was read (a source that is not judged says why), or the source cannot be resolved |
| `fleet` | fewer than two surfaces can be compared, a surface is not judged and the judged ones agree, or a source cannot be resolved |

Operations Lockstep cannot model are never called, so no command can judge them. `check` lists them as omitted in its coverage and exits 2 when they exceed `--max-omitted` (default 10% of declared operations): nothing is generated or sent then. `audit` and `trust` judge the live API and refuse to start on such a spec, so they exit 2 as well, with the omissions named in the message. `diff` stays 0 for predicted impact. `inspect` and `generate` run on the placeholder and print a warning.

## The read command

```
lockstep read <path | npm:pkg | pypi:pkg | github:org/repo>
  [--spec <file>]... | [--docs <url or dir>]     the reference; without one the model alone is printed
  [--claims]                                     print claims and findings (needs a reference)
  [--lang <id>]... [--kind sdk|cli|mcp] [--sibling <sdk source>]...
  [--deadline <seconds>] [--json] [--out <file>]
```

`read` prints the reader's model of one source. Each request has its verb, path
template, the function that sends it, the file and line, and how each field was
read: `literal`, `local`, `constant`, `summary` (through a helper),
`dialect` (a generator pack), `manifest` (the generator's own spec or endpoint
table), or `name-guess`. A field guessed from the words of a name is kept and
marked; it is never matched and never reaches a finding. Sites that look like
requests and could not be read are listed with the reason, never guessed.

The source is **judged** when at least 80% of its request sites were read, or
when the answer key it ships is read at 90% or more. Otherwise it is **not
judged**, with a typed reason (`graphql`, `generic-client`, `dynamic-dispatch`,
`binary-distribution`, `no-source-in-repo`, `build-time-generated`,
`unsupported-language`, `call-style-unread`, `no-http-sites`, `timeout`,
`reader-failed`). Not judged is cannot judge: nothing is claimed about the
source and the exit code is 2. Each source is read in a worker with a deadline
(`--deadline`, default 60 s) and a 1 GB heap; a reader that hangs or fails ends
as `timeout` or `reader-failed`, never a crash. `--lang` takes `ts`, `js`, `py`,
`go`, `php`, `rb` or `java` (`ts` and `js` read each other). How each language
is read is in [docs/fleet.md](fleet.md).

With `--claims`, each reference operation is one of: sent; differs (verb, path,
or parameter names the source sends and the reference does not declare);
undocumented (only when the docs or consensus reference covers at least 80% of
what the source sends); absent, only with a proof (the region that would hold
it is fully read, no string literal in the source names its path segments other
than the path of a request read for another route, and the answer key, if any,
omits it); or not confirmed absent, which is never drift. A deprecated reference operation the source does not send is skipped.
Each claim other than `sends` is a finding in the kernel shape (code, kind,
blame, evidence with file, line and the source line, evidence class, severity,
confidence, fingerprint).

With `--kind cli` or `--kind mcp`, the source's commands and tools are listed
as methods named the way a user types them (`accounts list`, `create_issue`):
from route tables (`OperationData{Use, HTTPMethod, Path}` under the resource
command that holds it, `command: ["a", "b"]`, an MCP tool's name) and from the
command tree (`cli.Command{Name, Action}`, `NewResourceCmd(parent, "name")`,
`AddCommand`). `--sibling <path | npm:pkg | pypi:pkg | github:org/repo>`
(repeat it for more) reads the company's own SDK first; a call the source makes
on that SDK (`client.Accounts.Get(...)`) is matched to the SDK's method and
gets the SDK's request, with the call site first in its `via` chain and the
SDK's provenance. A call on the SDK that matches no method it read stays an
unread site, listed as unresolved, never guessed. `--sibling` needs `--kind cli`
or `--kind mcp`.

`--json` prints `lockstep.read/v1`:

```jsonc
{
  "schema": "lockstep.read/v1",
  "model": { "schema": "lockstep.sdk-model/v1", "requests": [], "unread": [], "graphShare": 0.94 },  // plus "abstain": { "code", "detail", "evidence" } when not judged
  "claims": { "surface": "...", "judged": true, "claims": [], "unproven": [], "skipped": [] },   // with --claims
  "findings": []                                                                                  // with --claims
}
```

Exit 0 when the source was read (and, with `--claims`, no finding is high or
medium), 1 when such a finding exists, 2 when the source is not judged or
cannot be resolved.

## Spec input

Every command that reads a spec takes a path or an `http(s)` URL: `inspect`, `analyze`, `generate`, `polish`, `upgrade`, `check`, `propose`, `serve`, `trust`, `diff`, `regenerate`, `run`, `ingest`, and `adapt --spec`. `api.spec` in `lockstep.yaml` may be a URL too. URLs are fetched once, without credentials, with a 30 second timeout and a 64 MiB limit counted as the body streams in. A URL with a user or password in it is refused without a request. Relative `$ref`s inside a fetched spec are not fetched.

A URL typed on the command line is fetched from any host. A URL that comes from `api.spec` in `lockstep.yaml` is fetched only from a public host: a loopback, private, link-local (cloud metadata), or carrier-NAT address, or a redirect to one, exits 2 before any request is sent, unless `--allow-private-spec-url` is passed. A `lockstep.yaml` can arrive in a pull request, and a bot running on it should not read the runner's network. When a fetched body is no format Lockstep knows, the error gives its size and content type, never its text.

Lockstep reads OpenAPI 3.x, Swagger 2.0, and GraphQL SDL. Before parsing, it names any other format it recognizes and says what to do instead, then exits 2:

| Seen | Named as |
| --- | --- |
| a docs page | HTML page, plus any spec links on it (Redoc `spec-url`, Swagger UI `url`, `openapi.json` hrefs) |
| `info.schema` from getpostman.com | Postman collection |
| `log.entries` | HAR traffic recording |
| `syntax = "proto3";` or a `.proto` file | Protocol Buffers file |
| top-level `asyncapi` | AsyncAPI document |
| `__schema` or `data.__schema` | GraphQL introspection result |
| also | JSON Schema, Swagger 1.x, RAML, API Blueprint, Insomnia export, WSDL, XML, empty and binary files |

## Finding the spec

`lockstep init` reads every YAML, JSON, and SDL file in the folder and in `spec/`, `specs/`, `api/`, `apis/`, `openapi/`, `swagger/`, `schema/`, `schemas/`, `docs/`, `doc/`, `reference/`, `contract/`, `contracts/`, `definitions/`. Inside a git repository it also reads each parent up to the repository root. Outside one it only takes a parent `openapi.*` or `swagger.*`. A file with operations (or webhooks) beats one without. A name with `sample`, `example`, `test`, `fixture`, `mock`, or `demo` in it comes last. `openapi.*` or `swagger.*` in the folder or one of its spec folders beats any other name there (`api/openapi.yaml` over `petstore.yaml` in the root); after that the nearer file wins, then the canonical name, then the larger spec. A document with no operations and no webhooks (a shared components file) is listed and not used, unless it is named `openapi.*` or `swagger.*`; init then says it has nothing to judge yet. `name` comes from `info.title`, `api.baseUrl` from `servers[0]` (server variables filled from their defaults) or Swagger 2 `host` and `basePath`.

When a file looks like OpenAPI or Swagger but does not parse (or is named `openapi.*` and reads as no known format), init points `api.spec` at it, prints the parse error, and writes no placeholder. When nothing is found, init says so, writes a placeholder `openapi.yaml` carrying `info.x-lockstep-stub: true`, and sets `api.stub: true`. `check`, `audit`, and `trust` refuse it with exit 2 until `api.spec` names a real spec and the `api.stub` line is gone, or `--allow-stub` is passed.

See `docs/config.md` for `lockstep.yaml`.
