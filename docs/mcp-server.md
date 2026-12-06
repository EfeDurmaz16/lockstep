# The generated MCP server

Every kit ships a server an agent client can install: `agent/mcp-server.ts`, the command `bin/<name>-mcp.mjs`, the runtime it runs on (`agent/runtime/`, with the official MCP server package copied into `agent/runtime/node_modules/`) and `MCP.md` with install and configuration notes for the kit's own users. It starts with no install and no network. It calls the kit's own TypeScript SDK, so a tool sends what the SDK method sends.

The server reads the kit table (`agent/table/`), the same rows the CLI reads. Kits generated before campaign 2 PR 7 had a code-mode `mcp.ts` module (`search` plus `execute` over the SDK) and a classic mode with one tool per operation; both are gone. `generate.mcp` and `--mcp` are still parsed and change nothing the server does.

## What it speaks

| Thing | Value |
| --- | --- |
| Protocol | MCP `2026-07-28`, `2025-11-25`, `2025-06-18` and `2025-03-26` from the same process. Titles, output schemas and `structuredContent` go only to clients on `2025-06-18` or later |
| Package | `@modelcontextprotocol/server` 2.4.0, pinned, imported by `agent/runtime/mcp/server.mjs` only. The SDK and the CLI do not load it |
| Transports | stdio (logs on stderr) and Streamable HTTP. A client on a 2025 revision gets a session over HTTP, so the server can push approval forms; a `2026-07-28` request stays stateless |
| HTTP listener | A loopback address unless a bearer token check is configured. Any other `--host` without one fails at start |

## Two tool surfaces

One kit table feeds both. Which one a default client gets is measured at generate time.

| Mode | Tools | Chosen when |
| --- | --- | --- |
| `tools` | One per operation, named `<server>_<resource path>_<verb>` (`harbor_orders_items_list`) | The tool list fits the `tools/list` budget (`--max-list-tokens`, default 12,000 tokens) |
| `search` | `<server>_search`, `<server>_describe`, `<server>_read`, `<server>_write` | The list does not fit |

Both lists also hold `<server>_whoami`: the account, the API environment in use and the server's settings, never the credential. `mcp.mode` in `lockstep.yaml` fixes the default; `--mode` or `<PREFIX>_MCP_MODE` overrides it at run time. `lockstep generate` prints the measured size and the mode, for Harbor: 12 tools, about 3,059 tokens, tools mode. The old `mcp.searchThreshold` (an operation count) is not read.

Operations whose request body is raw text or bytes get no tool. The README's "Not in this kit" section lists them.

## What each tool carries

- A title, and a description written for a model: what it returns, where valid ids come from, how it pages, and whether a call needs approval.
- An input schema with path, query and header parameters at the top level and the request body under `body`. A field's notes and its type are one schema (`{ type, minimum, description }`). Each schema is shown to the client within a character budget; the server checks every call against the full schema, so a bound a client does not see is still enforced, and a call that breaks one is refused with the JSON path of the value.
- An output schema, by default only for operations whose answers were seen to match the spec (`--output-schemas verified`). That evidence is the kit's `.lockstep/contracts.json`, and no lockstep command writes it yet, so a kit generated today declares no output schema unless it is started with `--output-schemas always`. Its MCP.md says which case it is in.
- Annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. The server does not rely on them.
- `--toolsets` names one root resource group per toolset; `--tools` takes tool names or selectors. A selector that matches nothing fails at start.

## Safety

- A call of a money or destructive operation waits for a human's approval (founder default D3). The class comes from one rule (`src/client/safety.ts`), the same for the CLI and MCP: money when a money word is in the resource, the verb or the summary (charge, payment, payout, refund, transfer, capture, checkout, withdraw, purchase, subscribe, donation, donate, billing, or an invoice or order with pay), or the spec text says the account is billed ("is billed", "increases the price"); else destructive for a `DELETE`, a leading verb of delete, remove, destroy, purge, revoke, cancel, void, archive, terminate, wipe, reset, rebuild, erase, overwrite or power off, or spec text that says the loss is permanent ("permanently", "cannot be undone", "deletes all"). The spec text is the summary and the description above its first heading. `safety:` in `lockstep.yaml` sets the class of one operation where the rule is wrong; `mcp.destructive` lists selectors (operationId, `METHOD /path`, a tool or dotted name, or `prefix.*`) that class a write destructive on both surfaces, and a selector that selects nothing stops generate. generate names every write still sent with no consent, so a reader can catch what the rule missed.
- Gated tools stay listed so an agent can plan. A client that supports forms (elicitation) gets the approval request through its own UI. A client that does not, on stdio, gets only an approval id: the link to a local page on `127.0.0.1` under a random path secret goes to the server's log (stderr), never into the tool result, so the model that asked cannot open it from what it was given. The approval binds to one call: the operation and the digest of its validated arguments, used once, with an expiry of 10 minutes; at most 32 wait at once. Pending approvals are sealed under a key drawn per process, so a restart voids them. The limit: an agent that can read the server's log or run commands as the user can find the link, and can also read the API key; `--no-approval-page` closes that path, and a client that shows forms needs no page.
- `--allow-unapproved <selector>` (or `mcp.allowDestructive` in `lockstep.yaml`) runs those operations without approval and prints them at start. `--approval off` turns approval off and prints a warning at start. `--read-only` lists and runs only the tools that read, and wins over every allow list.
- Arguments are validated before any request. A violation is a tool error that names the JSON path, and nothing is sent.
- A failed call is a tool result with `isError`: the reason, the field errors, whether anything was sent, and the next tool calls to try. A write that times out or fails with a 5xx says the outcome is unknown and to read before retrying. The server adds no retries; the SDK's rule applies.
- Every string from the API is cleaned of control, zero-width and bidi characters before a model reads it.
- The credential comes from the environment, or from the CLI's stored profile when the environment has none. It is never an argument, a result or a log line. A spec with no security scheme still gets the kit's one credential name, sent as `Authorization: Bearer <token>` only when it is set. `auth.fallback` in `lockstep.yaml` (`header:<Name>` or `none`) changes that for every surface; `mcp.auth` is read as an alias of it.

## Result size

- One result has a token budget (`--max-result-tokens`, `mcp.maxResultTokens`, default 6,000). A list over the budget loses trailing rows; the result stays valid JSON and says what was kept under `truncated`.
- The answer is under `result` when it matched the documented type, else under `unvalidated` with the differences under `drift`; the next page is the API's own cursor under `page` (`next` is the value the list's cursor, page or offset argument takes back, null on the last page; a list that goes on by a URL, a Link header or a next URL, names none). One tool call is one API request.
- `fields` keeps only the named fields of each row.
- An event stream is read to its end, to 200 events or to the result budget, whichever comes first, and a cut says so.

## Configuration

`lockstep.yaml`:

```yaml
mcp:
  mode: auto                      # auto | tools | search
  serverName: harbor              # tool prefix and server name
  title: Harbor
  instructions: "..."             # comes first in the server instructions
  allowDestructive: ["orders.cancel"]   # run without approval
  maxResultTokens: 6000
  authorization:
    servers: ["https://auth.harbor.example"]
    scopes: ["orders:read"]
```

An unknown key under `mcp:` is an error. `searchThreshold`, `destructive` and `groups` are still parsed and are not read by the server; use `safety:` for the class of an operation.

Run time flags and their environment twins (`<PREFIX>_MCP_*`) are listed by `bin/<name>-mcp.mjs --help` and in the kit's `MCP.md`. A flag beats the environment; the environment beats the generated default.

## Remote authorization

With no token check, the HTTP transport listens on a loopback address only. With `mcp.authorization.servers` or `--auth-server` set, the server is an OAuth resource server: it publishes RFC 9728 protected resource metadata, requires `Authorization: Bearer` on every request, checks the token (introspection when configured, else a JWT signed with RS256, ES256 or EdDSA against the issuer's JWKS; `none` and every HS algorithm are refused), and answers `401` with a `WWW-Authenticate` challenge otherwise. Every path fails closed. The inbound token is never sent to the API; the API is always called with the server's own credential.

## Testing it

`lockstep check` runs the kit's MCP server as a subject and compares each tool result with the response the server received, field by field ([verification.md](verification.md)). `lockstep parity` sends every tested example through every surface, the MCP server included, and compares the requests. `--conformance` makes the server answer the MCP conformance suite's test tools. The scripted eval lab and the MCP bakeoff lab were deleted (campaign 2 PR 5 and PR 7); nothing replaces their task scoring yet.

## Limits

- No tool for an operation whose request body is raw text or bytes; use the SDK.
- A large API makes a large table: GitHub's `agent/table` is about 2.7 MB (packed; it was 7.6 MB as plain JSON rows).
