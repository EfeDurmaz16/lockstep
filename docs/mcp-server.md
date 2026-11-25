# The generated MCP server

Every kit ships a server an agent client can install: `mcp-server.ts`, its compiled `dist/mcp-server.mjs`, the command `bin/<name>-mcp.mjs`, and `MCP.md` with install and configuration notes for the kit's own users. It has no dependency beyond the kit's SDK.

The older `mcp.ts` dispatch module is unchanged and still has no transport. `lockstep check` claim 3 still runs against it.

## What it speaks

| Thing | Value |
| --- | --- |
| Protocol | MCP `2026-07-28` (stateless: no handshake, `server/discover`, `resultType`, `ttlMs` and `cacheScope` on lists). Clients that open with `initialize` are served as `2025-11-25`, `2025-06-18` or `2025-03-26` from the same process |
| Transports | stdio (one JSON-RPC message per line, logs on stderr) and Streamable HTTP (one POST per message, one JSON reply, no GET stream, no session) |
| HTTP checks | `Origin`, and for `2026-07-28` the `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers against the body |
| Cancellation | `notifications/cancelled` on stdio and a closed connection on HTTP abort the API request |

## Two tool surfaces

One generated table of operations feeds both. The surface is chosen when the server starts.

| Mode | Tools | Chosen when |
| --- | --- | --- |
| `tools` | One per operation, named `<service>_<resource>_<action>`, or one per configured group | The API has at most `mcp.searchThreshold` operations (default 30) |
| `search` | `<service>_search_operations`, `<service>_describe_operation`, `<service>_read`, `<service>_write` | The API is larger |

`mcp.mode` in `lockstep.yaml` fixes the default. `--mode` or `<PREFIX>_MCP_MODE` overrides it at run time, so an operator whose client loads tool schemas on demand can run a large API in `tools` mode.

Reads and writes are separate tools in `search` mode, so the read tool can be marked read-only and a client can auto-approve it.

## Measured tool list size

Tokens are characters / 4 of the `tools/list` array. Run `bin/<name>-mcp.mjs --list-tools` to measure any configuration.

| API | Operations | `mcp.ts` before (code mode) | `mcp.ts` classic | Server, `tools` | Server, `search` |
| --- | ---: | ---: | ---: | ---: | ---: |
| Harbor | 12 | 303 | 776 | 3,754 | 1,372 |
| Sentry (public spec) | 295 | 304 | refused over 15 operations | 363,522 | 1,521 |
| GitHub REST (public spec) | 1,278 | 263 | refused over 15 operations | 1,474,877 | 1,462 |

The `search` list stays under 2,000 tokens at every size; a test holds it there on a 320 operation API. The `tools` list is larger than classic `mcp.ts` per tool because each tool now carries a title, a longer description, an output schema and annotations.

## What each tool carries

- A title, and a description written for a model: what it does, when to use it, what it requires, how it pages, whether it is destructive, and an example call. 512 characters at most. No HTTP method or path.
- A strict input schema: path, query and header parameters at the top level with their descriptions, defaults and examples; the request body under `body`; `additionalProperties: false`.
- An output schema and a structured result. The result is `{ "result": <the SDK's value> }`, plus `page` on cursor lists and `truncated` when the result was cut.
- All four annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`.
- One argument per parameter. `body` is always the request body. A parameter whose name is already taken (a query `id` next to a path `id`, a query parameter called `body`) is renamed with its location (`query_id`, `query_body`) and sent under its own name. Generation fails if an operation's example names an argument its schema lacks.

## Safety

- Destructive operations are denied by default. An operation is destructive when it is a `DELETE`, when the spec marks it, when a word of its verb or last path segment is one of delete, destroy, purge, remove, wipe, erase, revoke, terminate, rebuild, reset, poweroff (or power off), shutdown, reboot, restart, stop, kill, detach, unassign, unlink, disconnect, uninstall, unpublish, unsubscribe, disable, deactivate, suspend, expire, cancel, close, void, refund, rotate, archive, transfer, merge, clear, drop, truncate, overwrite, restore, rollback, revert, discard or flush (anywhere in the name, so `resetPassword` and `/payments/{id}/refund` count), when its summary says the change is permanent or cannot be undone, or when `mcp.destructive` names it. It is not listed and cannot be called until `mcp.allowDestructive`, `--allow-destructive` or `<PREFIX>_MCP_ALLOW_DESTRUCTIVE` names it. On the Hetzner Cloud spec this gates 35 of 107 writes, among them `serversActions.rebuild`, `poweroff`, `reset`, `shutdown`, `resetPassword` and every detach.
- `destructiveHint` is `false` only on a write that clearly adds: its verb and its summary both start with create, add, insert, append, post, upload, import, invite, register, submit, attach, assign, enable, request, start, generate, issue, open or new. Every other write (an update, a state change, an action the word list does not know) carries `destructiveHint: true` while staying callable, and the search-mode `_write` tool always carries `true`, because it can run any of them. `lockstep generate` prints those ungated writes, and `MCP.md` lists them, so the operator can add the ones that matter to `mcp.destructive`.
- `--read-only` wins over every allow list. `--toolsets` and `--tools` narrow the surface.
- Arguments are validated against the input schema before any request. A violation is a tool error that names the JSON path.
- A write that times out or fails with a 5xx is reported as `outcome: unknown` with the instruction to read before retrying. The server adds no retries; the SDK's rule (replay a write only when idempotent or keyed) applies.
- Upstream error text is stripped of control, zero-width and bidi characters and capped before it reaches the model.
- The credential is read from the environment per call. It is never an argument, a result or a log line.
- A spec that declares no security scheme (the public GitHub REST spec is one) still gets the kit's one credential name: the SDKs, the CLI and the server read `<PREFIX>_API_KEY` and send it, as `Authorization: Bearer <token>` by default, only when it is set. The server sends it itself. `mcp.auth: header:<Name>` sends the raw token in another header; `mcp.auth: none` sends nothing, and a 401 then says the server has no credential configured instead of naming a variable that does nothing. `lockstep generate` prints which one applies.
- A base URL that is still a server URL template (`https://{region}.sentry.io/api/0`) is refused at startup and on every call, with the variable to set; generate prints a notice. The parser does not fill server variables from their defaults yet.

## Result size

- One result has a token budget (`mcp.maxResultTokens`, default 6,000), counted on the whole serialized tool result. A tool result carries the JSON twice (escaped text and `structuredContent`), so one copy gets a bit less than half. A list over the budget loses trailing rows; the result stays valid JSON, says how many rows were returned of how many, and how to get the rest. The cursor of a cut page is withheld so no row is skipped.
- `describe_operation` is held to the same budget, because search mode asks for it before every call. A large operation loses its output schema first (top-level keys, then nothing), then the example, then the depth of its input schema; cut parts carry a note and the result says what was cut. The server still validates against the full schema, so a wrong nested field comes back as an error that names it. On the Sentry spec (222 operations in the local copy) the largest describe went from 8,823 tokens on the wire (`projects.updateMonitor`, 4 operations over budget) to 5,514, with none over.
- `fields` keeps only the named keys of each row.
- Search results are paged (8 by default, 25 at most) with a total and the next offset.

## Configuration

`lockstep.yaml`:

```yaml
api:
  tokenEnv: HARBOR_API_KEY        # used as the server's credential variable

mcp:
  mode: auto                      # auto | tools | search
  searchThreshold: 30
  serverName: harbor              # tool prefix, server name, env prefix
  title: Harbor
  allowDestructive: ["orders.cancel"]
  destructive: ["refunds.create"] # treat as destructive too
  groups:
    orders: { title: Orders, operations: ["orders.*"] }
  authorization:
    servers: ["https://auth.harbor.example"]
    scopes: ["orders:read"]
  maxResultTokens: 6000
  auth: bearer                    # only for a spec with no security scheme: bearer, header:<Name> or none
```

An unknown key under `mcp:` is an error, and so is a selector that matches no operation: a typo must not silently drop a safety setting. A project left on the default `LOCKSTEP_TOKEN` gets `<PREFIX>_API_KEY`; no generated server file names the generator.

Run time flags and their environment twins are listed by `bin/<name>-mcp.mjs --help` and in the kit's `MCP.md`. A flag beats the environment; the environment beats the generated default.

## Remote authorization

Over HTTP there are three modes. `--auth env` (the default) runs every call with the server's own credential, so it is local only: a `--host` other than loopback refuses to start unless `--allow-unauthenticated` is passed, and that logs a warning. `--auth bearer` requires `Authorization: Bearer` on every request, checks it with a verifier, and answers `401` with a `WWW-Authenticate` challenge otherwise. With `mcp.authorization.servers` set, the server publishes RFC 9728 protected resource metadata at `/.well-known/oauth-protected-resource` and the challenge points at it. `--auth passthrough` sends the caller's token to the API unchanged; MCP 2026-07-28 authorization says a server must not pass a client's token on, so it is a named, non-conforming mode for API-key setups and is refused when `mcp.authorization` is configured.

What is not generated: the verifier. Bearer mode refuses to start without one. The bin loads it with `--verify-module ./verify.mjs` (a module exporting `verifyToken(token, request)`); an embedder passes `createHttpHandler(state, { verifyToken })`. It must check that the token was issued for this server and return the API credential to use, or nothing to reject. The inbound token never reaches the API in bearer mode.

## Eval

```bash
pnpm bench lab mcp-eval examples/harbor/openapi.yaml
```

Generates the kit, starts the reference server, spawns the kit's own server binary over stdio and runs tasks through the protocol:

| Task | What passes |
| --- | --- |
| call | The driver finds the operation from the task's words and calls it. For a read, the result equals the SDK's result as JSON |
| paginate | Following `page.next_cursor` visits exactly the rows the API has |
| recover | After a 404, the driver follows `next_steps` to the list operation and retries with a real id |
| invalid | The server rejects a wrong-typed field by name; the corrected call succeeds |

It reports tasks passed, right operation chosen, reads equal to the SDK, and tokens (tool list, calls, total).

The shipped driver is scripted: it picks tools by word overlap and follows hints by pattern. It measures whether the surface can be driven from its own text. It is not a model's success rate, and the report says so.

The derived tasks are worded with each operation's own summary, and the tool text carries the same summary, so "right operation" on derived tasks is close to a lookup: the Harbor 15/15 says the surface is reachable, not that an agent would find it. The Sentry misses are operations that share a summary. To measure selection honestly, write tasks in your users' words and pass them with `--tasks tasks.json` (a JSON array of `{ "intent": "...", "operation": "orders.list", "values": {...} }`); the report names its task source. The MCP = SDK check is independent of the wording. `AgentDriver` in `src/mcp-eval.ts` is the seam for a model-backed driver.

Measured on 2026-11-17:

| API | Mode | Tasks | Passed | Right operation | Reads equal to SDK | Tool list tokens | Tokens per task |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Harbor (12 operations) | tools | 15 | 15 | 15 | 7/7 | 3,754 | 106 |
| Harbor (12 operations) | search | 15 | 15 | 15 | 7/7 | 1,372 | 675 |
| Sentry (295 operations) | search | 42 | 35 | 36 | 21/21 | 1,521 | 1,989 |

The Sentry losses are kept: six tasks where the search ranked a sibling operation first (for example `organizations.listEvents` for a task about issues), and one where the reference server rejected the example body. On a small API `search` costs more per task than `tools`, because each task pays for a search and a describe call.

## Rubric scorecard

Against the 49 criteria in `experiments/research/2026-11-17/internal/rubric-mcp.md`. The "after" column is this pull request's own assessment, not an outside grade.

| | PASS | PARTIAL | FAIL |
| --- | ---: | ---: | ---: |
| Before | 2 | 17 | 30 |
| After | 19 | 22 | 8 |

| Now PASS | S3, S4, N1, N2, N3, D1, T3, E1, E3, P2, P3, R2, R3, A2, A4, A5, C1, O1, Q3 |
| --- | --- |
| Now PARTIAL | S1, S2, N4, D2, D3, D4, T1, T2, T4, E2, E4, P1, R1, R4, A1, C2, O2, Q1, Q4, Q5, V1, V3 |
| Still FAIL | D5, A3, A6, A7, L1, L2, Q2, V2 |

Why the partials are partial:

- S1, S2: the server is hand-written on Node built-ins, not on the official SDK, and the official conformance suite and Inspector were not run. Protocol behavior is tested with the client in `src/mcp-client.ts`.
- T1, D2, P1: the IR carries no numeric bounds and no descriptions for nested body fields, so the schemas cannot either.
- T2: the result is the SDK's value; undocumented upstream fields are not filtered out.
- E2: tested for 404, 422, a rejected credential, a missing credential and a timeout. The other statuses are implemented and untested.
- A1, E4: product-named credentials and RFC 9728 metadata are generated. Token validation, scope step-up and Client ID Metadata Documents are not.
- Q4: the eval runs through the protocol with a scripted driver. No model.
- A3 stays FAIL for `mcp.ts`, whose code mode still runs caller code in a worker. The new server runs no caller code.

## Limits

- Binary uploads are refused at the tool boundary; use the SDK.
- No streaming or long-running operation support, no elicitation, no result sanitizing, no `whoami` tool, no registry `server.json`, no tool-name aliases across renames.
- A cursor hint is emitted only for cursor pagination carried in the query. Page and offset lists return one page with no hint.
- Inlined schemas stop at depth 8. A very large API yields a large `mcp-server.ts` (7 MB for GitHub).
- `DECISIONS.md` ("Do not add MCP features", code mode by default) and `docs/dx-spec.md` MCP-01 still state the August position. They were left for the founder to revise.
