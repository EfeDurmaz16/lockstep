# Deleted tests of PR 7 and what replaces them

Date: 2026-12-06. Written by the fix-gates stage of PR 7 for the G-deleted-tests gate: every test file PR 7 deleted (`git diff --name-status --diff-filter=D 8418ff6d HEAD -- test bench/test`) names the test or bench criterion that holds its behavior now, or says the behavior is gone by design.

The deletions happened in 16094bcd (legacy CLI and MCP tests), 6ba3ab88 (bench lab), a86f1f38 (compat helpers) and 347ef2dc (catalog size). Their commit messages carry the same mapping in prose; this file is the table.

How to read it.

- **ported**: the case runs on the contract kit, in the file named.
- **restored**: the file was deleted although its module is live; it is back, ported to the current helpers.
- **removed by design**: the behavior is gone with the code it tested (design-pr7 7.3: code mode, classic mode, passthrough, group fold).
- **criterion**: a bench row holds it.
- **not covered**: no replacement was found. Named so a later stage decides.

## Files

| Deleted file | Disposition | Replacement or reason |
| --- | --- | --- |
| `bench/test/lab/mcp-bakeoff.test.ts` | removed by design | It drove the code-mode `dist/mcp.mjs` (two tools, 20 and 10 bakeoff tasks), deleted with code mode. The task coverage of the kit's MCP server is the G7-01 conformance gate and the mcp rubric rows; the tool list size is `test/kit-mcp-gates.test.ts` ("lists a default tools/list of at most 12,000 tokens in both revisions") and G7-12.tokens |
| `test/helpers/compat.ts` | removed (helper, not a test) | Retired in a86f1f38 after its importers moved to `specView` and `viewKit` in `test/helpers/kit-gen.ts` |
| `test/cli-kit.test.ts` | ported | `test/kit-cli-behavior.test.ts`, case by case under the same describe names (see the table below); pages, complete, dry run, `--version`, schema dump, completion scripts, the auth store, `--yes` and old spellings are in `test/kit-cli-front.test.ts` |
| `test/example-synth.test.ts` | restored | `src/example-synth.ts` is live (doc-calls, graph/legacy, client/examples, legacy-emit). The file is back on `specView`; its llms.txt and skill cases read `src/surfaces/docs/llms.ts` and `skills.ts`, which replaced `src/llms-txt.ts` |
| `test/mcp-behavior.test.ts` | ported | `test/kit-mcp-server.test.ts`, describe "generated MCP behavior" (MCP-08, the flat 2000-operation list); check and generate (MCP-06) moved from AGENTS.md to MAINTAINING.md, which `test/surfaces-docs.test.ts` checks is written; its text is not asserted (not covered) |
| `test/mcp-server.test.ts` | ported | `test/kit-mcp-server.test.ts`, `test/kit-mcp-surface.test.ts`, `test/kit-mcp-gates.test.ts`, `test/kit-mcp-auth.test.ts` (see the table below) |
| `test/mcp-catalog-size.test.ts` | ported | `test/kit-table.test.ts`, the G6-09 case: a table file is one compact entry per line and parses back whole (the code-mode catalog went with mcp.ts) |
| `test/mcp-classic.test.ts` | removed by design | Classic mode and the 15 tool cap went with the legacy server. One tool per operation with input schemas from the contract: `test/kit-mcp-server.test.ts` ("gives every tool a prefixed snake_case name, a unique title, all four hints and typed schemas"); agreement with the SDK on live HTTP: `test/kit-mcp-server.test.ts` ("returns the SDK's value as structured content and the same JSON as text") and the parity matrix (G7-06) |
| `test/mcp-sandbox.test.ts` | removed by design, criterion | The code-mode sandbox is gone. Its four escape payloads (the Function constructor reaching process.env, loading node:process, an escaped fetch to a foreign origin with the ambient token, a cross-origin redirect carrying API auth) are the SEC-02 v2 red fixture in `bench/criteria/security/mcp-module.ts`. Operation auth overrides: `test/kit-runtime-credentials.test.ts`; binary multipart bytes: `test/kit-runtime-invoke.test.ts` and the parity matrix |

## test/cli-kit.test.ts, by describe

| Old describe | Replacement |
| --- | --- |
| customer branding | `test/kit-cli-behavior.test.ts` "customer branding" |
| exit codes | same file, "exit codes" |
| output modes | same file, "output modes" |
| did you mean | same file, "did you mean" |
| secrets | same file, "secrets" |
| dry run and body input | same file, "dry run and body input" |
| help and discovery | same file, "help and discovery"; a command with a required cookie flag is `it.fails` there (a core change request: ExampleValues carries no cookies) |
| shell completion | same file, "shell completion"; `test/kit-cli-front.test.ts` "completion" |
| auth and profiles | same file, "auth and profiles"; `test/kit-cli-front.test.ts` "auth" |
| destructive commands | `test/kit-cli-front.test.ts` "consent"; `test/kit-runtime-safety.test.ts` (10,000 seeded invocations, 0 gated sends without consent) |
| prompts on a terminal | `test/kit-cli-behavior.test.ts` "prompts on a terminal" |
| event streams | same file, "event streams" |
| credentials the SDK checks itself | same file, "credentials the SDK checks itself" |
| path arguments | same file, "path arguments"; a body integer past 2^53 is now refused as well |
| single-file distribution | same file, "single-file distribution" |

## test/mcp-server.test.ts, by describe

| Old describe | Replacement |
| --- | --- |
| protocol over stdio | `test/kit-mcp-server.test.ts` "protocol over stdio"; a client that opens with initialize: `test/kit-mcp-surface.test.ts` "what each protocol revision sees" |
| Streamable HTTP | `test/kit-mcp-server.test.ts` "Streamable HTTP"; bearer challenge with RFC 9728 metadata and the upstream credential: `test/kit-mcp-surface.test.ts` "behind the bearer token check"; loopback only without a token check: "with no token check the HTTP transport serves loopback only". Passthrough of the caller's token: removed by design. A request whose headers disagree with its body: not covered |
| output schemas carry $defs | `test/kit-mcp-server.test.ts` "output schemas carry $defs"; a recursive type as a $ref to its own def: `test/kit-runtime-validate.test.ts`; module size on a shared schema: `test/kit-table.test.ts` (G6-09). An object that only shares a component's name kept inline: not covered |
| tool definitions | `test/kit-mcp-server.test.ts` "tool definitions"; word boundaries in tool names: the names come from the contract model (`test/client-names-parity.test.ts`), with no MCP-specific case |
| safety gates | `test/kit-mcp-surface.test.ts` "approval: money and delete never run on the model's say-so"; a field at fault named before sending: "refuses an argument past a bound with its path and sends nothing" and `test/kit-mcp-gates.test.ts` (collapsed-field probes) |
| result size and paging | `test/kit-mcp-server.test.ts` "result size and paging" |
| fields on wrapped results | `test/kit-mcp-surface.test.ts` "fields on wrapped results" (ported by this stage, with the fix it found: the contract server answered a wrapper or an unknown field with an empty value) |
| destructive writes that do not say delete | `test/kit-mcp-server.test.ts` "destructive writes that do not say delete"; the safety classifier: `test/safety-config.test.ts` |
| a spec that declares no authentication | `test/auth-fallback.test.ts` and `test/kit-runtime-credentials.test.ts`; a templated base URL refused at start: not covered |
| parameter names that collide | the kit table gives each input its own argument (`test/kit-table.test.ts`); the wirekit MCP host refuses a parameter named body (`src/wirekit/hosts/mcp.ts`). An end-to-end MCP case: not covered |
| required headers and cookies | `test/kit-cli-behavior.test.ts` `it.fails` for the cookie flag (core change request); MCP: not covered |
| errors an agent can act on | `test/kit-mcp-server.test.ts` "errors an agent can act on"; the not-found next step: `test/kit-runtime-invoke.test.ts` ("names the list that holds the id when a get is not found") |
| large APIs | `test/kit-mcp-gates.test.ts` ("lists a default tools/list of at most 12,000 tokens in both revisions"), G7-12.tokens |
| describe on a large operation | search mode's describe tool: `test/kit-mcp-gates.test.ts` ("in search mode name the search, describe, read and write tools"); the cut of the output schema first: not covered |
| configuration and branding | `test/kit-mcp-server.test.ts` "configuration and branding"; no generator names: `test/kit-mcp-surface.test.ts` ("holds no hand-written mcp.ts and no LOCKSTEP_ variable"). The project's own credential and server name: the kit identity (`test/client-identity.test.ts`). Group fold: removed by design |

## Not covered

Seven legacy cases have no replacement: the check and generate text of MAINTAINING.md, headers that disagree with the body on Streamable HTTP, an object kept inline when it only shares a component's name, a templated base URL refused at start, an end-to-end MCP case for colliding parameter names, a required header or cookie in an MCP example, and the output schema cut first on describe. They are listed for the next stage; none was deleted on purpose.
