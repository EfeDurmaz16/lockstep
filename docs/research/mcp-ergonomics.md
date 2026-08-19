# How agents fail on MCP

Lockstep generates MCP servers from one resource model. The failure mode is not "MCP is hard to install." Agents fail after install: too many tools, vague descriptions, and pagination that treats the model like a browser.

This note is the design constraint for generated MCP. Cite the spec, Speakeasy/Gram, Anthropic, and GitHub issues. Then state grouping rules we will generate against.

Checked 20 August 2026.

## What actually breaks

Three failures show up in production. They compound.

| Failure | What the agent does | Why |
| --- | --- | --- |
| Too many tools | Picks the wrong sibling, invents a tool name, or stalls | Every tool schema is tokens on every turn. Overlap blurs selection. |
| Bad descriptions | Calls the right-looking tool with the wrong args, or never calls it | Descriptions are the selection prompt. OpenAPI summaries written for humans are too thin or too long. |
| Pagination | Fetches page 1 and stops, or loops until context dies | Agents are bad at cursors. The spec paginates `tools/list`. Tool *results* have no standard page shape. |

The MCP spec already paginates list RPCs. That does not save the model. Pagination on the wire is not pagination in context.

## Too many tools

### Spec facts

`tools/list` returns the full tool object, including required `inputSchema`. The operation supports cursor pagination ([Pagination, 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination); [Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools)).

What the spec does **not** give you (stated in [discussion #2036](https://github.com/modelcontextprotocol/modelcontextprotocol/discussions/2036)):

- Filtered `tools/list` ("only CRM tools")
- Lightweight summaries without schemas
- First-class tool categories

`listChanged` lets a server grow or shrink the live tool list. Pagination lets a client fetch the catalog in chunks. Neither stops a naive host from stuffing every schema into the prompt.

### Measured cost

| Source | Measurement |
| --- | --- |
| [Issue #1308](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1308) | A few dozen tools with real argument schemas: **>100K tokens**. Half of a 200K Claude window before the user message. |
| [Issue #1978](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1978) | MySQL MCP with 106 tools: **~207KB / ~54,600 tokens** on every init. Model needed 2–3 tools. Proposed lazy hydration: 91% token cut. |
| [Issue #2808](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/2808) | Typical Claude Code session, 20–30 MCP tools: **15–30 KB** of schema before the first user token. Heavy tools ~1,000 tokens each. Descriptions and nested JSON Schema are the bulk. Author's ask: cap discovery schemas (~300 tokens) and invocation schemas (~1,000). |
| [Anthropic, code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) | Thousands of tools: **hundreds of thousands of tokens** before the request. One workflow: **150,000 → 2,000 tokens** (98.7%) when tools became filesystem APIs and intermediate data stayed in a sandbox. A 2-hour transcript copied through the model twice: **~50,000 tokens** of waste. |
| [Anthropic, advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use) | Tool defs plus results can burn **50,000+ tokens** before the request. Tool Search: ~122,800 tokens of defs down to ~8.7K with deferred loading. Claimed 85%+ cut in definition tokens. |
| [Speakeasy, Dynamic Toolsets v2](https://www.speakeasy.com/blog/how-we-reduced-token-usage-by-100x-dynamic-toolsets-v2/) | Search → describe → execute. Input schemas are **60–80%** of static toolset tokens. Up to **160x** token reduction vs static; ~96% input / ~90% total in their bench. |
| [Speakeasy, less is more](https://www.speakeasy.com/mcp/tool-design/less-is-more) | 107 generated Dog API tools: Sonnet 3.5 hallucinated a Golden Retriever endpoint. Qwen 3 1.7B invented tool names. 20 tools: 19/20 correct. 10 tools: clean. Split 20 tools across two focused servers: no errors. Cites Breunig / SIU: large models degrade near **30** tools and fail past **100**. |

Official client guidance now says: if tool defs take a real slice of the window (they suggest a 1–5% threshold), switch to progressive discovery. Host fetches `tools/list`, hides schemas from the model, and exposes a `search_tools` meta-tool ([Client best practices](https://modelcontextprotocol.io/docs/develop/clients/client-best-practices)).

That is a host fix. Generated servers still must not emit a 200-tool dump and hope the host is smart.

### Collision, not just tokens

More tools also raise wrong-tool rate. Sibling names (`search_issues`, `list_issues`, `get_issue`, `find_issues_by_label`) blur under load. Anthropic: overlapping or vague tools distract agents from efficient strategies ([Writing effective tools](https://www.anthropic.com/engineering/writing-tools-for-agents)). Their Claude plugin skill puts numbers on it:

| Tool count | Guidance ([tool-design.md](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/mcp-server-dev/skills/build-mcp-server/references/tool-design.md)) |
| --- | --- |
| 1–15 | One tool per action. Sweet spot. |
| 15–30 | Workable. Merge near-duplicates. |
| 30+ | Switch to search + execute. Optionally keep 3–5 hot tools dedicated. |

Thirty rich schemas can cost 3–5K tokens before the conversation starts. That is the cheap case.

## Bad descriptions

### Spec facts

A tool has `name`, optional `title`/`description`, and `inputSchema` (required, must be a JSON Schema object). `outputSchema` is optional. Descriptions are not specified as "write them for agents." Hosts copy them into the model prompt as-is.

### What writers get wrong

OpenAPI `summary` fields are usually one of two failures (Speakeasy talk, [How Speakeasy approaches API design for AI agents](https://www.youtube.com/watch?v=nIsJYTOOnDI); Gram [tool variations](https://speakeasy.com/docs/mcp/reference/concepts/tool-variations)):

1. Empty or terse. The model cannot tell this tool from its sibling.
2. Dump of implementation detail. Tokens every turn. No extra selection signal.

Anthropic's contract ([Writing effective tools](https://www.anthropic.com/engineering/writing-tools-for-agents); [tool-design.md](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/mcp-server-dev/skills/build-mcp-server/references/tool-design.md)):

- The description is the only thing Claude reads before choosing. Write a one-line manpage plus disambiguators.
- Say what it does, what it returns, and what it does **not** do.
- When two tools are similar, each must name when to use the other.
- Put constraints in the schema (`.describe()` on every parameter). Do not repeat the parameter list in the tool description. Duplicating params across 50 tools wastes 10–20K tokens ([MCP-BEST-PRACTICES pattern, widely restated](https://github.com/clouatre-labs/code-analyze-mcp/blob/main/docs/MCP-BEST-PRACTICES.md)).
- Name parameters without ambiguity: `user_id`, not `user`.
- Do not put "always do X" or product pitches in the description. Review treats that as prompt injection.
- Namespacing: `asana_search` vs `jira_search`. Prefix vs suffix changes evals by model. Measure.
- Read vs write must be separate tools. One tool that accepts GET and DELETE is rejected in Anthropic's MCP review rules.

Gram's product answer is the same idea with a UI: OpenAPI is a source, not the prompt. Override names and descriptions with `x-gram` / `x-speakeasy-mcp`, or edit "tool variations" in the playground. Tags then feed install-time filters ([tool variations](https://speakeasy.com/docs/mcp/reference/concepts/tool-variations); [generate from OpenAPI](https://www.speakeasy.com/mcp/tool-design/generate-mcp-tools-from-openapi/)).

### 1:1 REST mirrors fail

Do not wrap every path as a tool.

Anthropic, [Building agents that reach production](https://claude.com/blog/building-agents-that-reach-production-systems-with-mcp): group around intent. `create_issue_from_thread` beats `get_thread` + `parse_messages` + `create_issue` + `link_attachment`. If the surface is Cloudflare/AWS-sized (~2,500 endpoints), expose search + execute and let the agent write a short script. Cloudflare's MCP is the cited reference: two tools, ~1K tokens.

Anthropic's address-book example: `list_contacts` that returns everyone wastes context. Prefer `search_contacts` or `schedule_event` that does the join inside the tool.

Zuplo's REST-to-MCP note agrees: 10–15 well-designed tools beat 100 1:1 endpoints ([Mapping REST APIs to MCP Tools](https://zuplo.com/learning-center/mapping-rest-apis-to-mcp-tools)).

## Pagination

Two different paginations. People mix them up.

### 1. Catalog pagination (`tools/list`)

Spec: opaque cursor. Server picks page size. Clients must not parse the cursor. Empty string is a valid cursor, not EOF. Missing `nextCursor` means done. Invalid cursor → `-32602` ([Pagination](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination)).

This only shrinks the **RPC payload**. The host that then injects every page into the model still blows the window. Issue #1978 said this out loud: "Pagination only: doesn't reduce per-page token cost."

Client best practices: offer name-only / name+description / full-schema detail levels. Cache defs host-side. Reindex on `notifications/tools/list_changed`. Watch prompt-cache invalidation: rewriting the `tools` array mid-turn can cost more than the schemas you dropped.

### 2. Result pagination (what the tool returns)

The spec does not standardize `has_more` / `next_cursor` inside tool results. Every server invents a shape. Agents are bad at it.

Anthropic skill: always honor `limit`, default 20–50, return `has_more` + cursor/offset + `total_count`, never load the whole set into memory.

Anthropic engineering: redundant tool-call metrics often mean the page size or token cap is wrong. Prefer search over list. A `read_logs` tool that dumps the file is worse than `search_logs` that returns matching lines plus a little context.

Zuplo: agents cannot keep a cursor in their head the way a UI can. Three practical options:

1. Small collections: no pagination.
2. Larger: `limit` with default 20, max 100.
3. Split `listX` (recent, capped) from `searchX` (query in, matches out).

Known failure: the model asks for `limit=10000`. Cap server-side. ChatForest / Workato-style writeups put the cap near 100 and set `has_more: true`. JetBrains' observation (quoted in those writeups): by later pages, earlier pages may already be compressed out of context.

If a workflow needs to walk a large set, do not make the model paginate. Use programmatic tool calling / code mode: the sandbox loops the cursor, the model sees a summary ([Client best practices](https://modelcontextprotocol.io/docs/develop/clients/client-best-practices); [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp)).

## What Speakeasy / Gram tell customers

Gram's unit is a **toolset**, not an OpenAPI file.

| Rule | Source |
| --- | --- |
| Group by workflow, not by resource. "Deal Creation" not "Users + Deals + Pipelines". | [Tool design](https://www.speakeasy.com/mcp/tool-design/); [Custom toolsets](https://speakeasy.com/docs/mcp/build/toolsets/custom-toolsets); [Advanced curation](https://speakeasy.com/docs/mcp/build/toolsets/advanced-tool-curation) |
| Include dependency tools in the same set. `create_deal` without `search_users` is a trap. | Same |
| Never ship the "everything" toolset. | Same |
| Persona-specific sets: sales vs manager vs support. | Same |
| Consistent names: `search_*` not a mix of `search_users` and `find_companies`. | Same |
| Curate separate MCP servers per department when the catalog is large. | [Less is more](https://www.speakeasy.com/mcp/tool-design/less-is-more) |
| For 100+ ops: dynamic toolsets (`search_tools`, `describe_tools`, `execute_tool`). | [Dynamic toolsets](https://speakeasy.com/docs/mcp/build/toolsets/dynamic-toolsets) |
| Tag-based URL filters (`?tags=`) are access control. Dynamic discovery is the runtime cut. They compose. Datadog's `toolsets` query param is the cited production proof. | [MCP tool filtering](https://www.speakeasy.com/blog/mcp-tool-filtering-datadog) |
| Rewrite descriptions. OpenAPI is not the agent prompt. | [Tool variations](https://speakeasy.com/docs/mcp/reference/concepts/tool-variations) |
| `x-speakeasy-mcp` name, description, scopes (`read` / `write` / `destructive`). | [Generate from OpenAPI](https://www.speakeasy.com/mcp/tool-design/generate-mcp-tools-from-openapi/) |

Speakeasy's own Dog API test is the warning for Lockstep: naive "one operation → one tool" from OpenAPI is how you get 107 tools and a hallucinated Golden Retriever.

## Recommended tool-grouping rules for generated MCP

These are generation rules, not host-side hopes. A Lockstep MCP that dumps the OpenAPI map will fail the first eval.

### Hard limits

1. **Default surface: 8–15 tools.** Never emit more than 20 tools in one static server without an explicit override.
2. **At 21–30 tools:** warn, require a grouping plan, merge siblings.
3. **At 31+ tools:** do not emit a static catalog. Emit the three-layer server: `search_tools` → `describe_tools` → `execute_tool` (Gram dynamic toolsets; MCP client progressive discovery). Keep 3–5 always-on tools for the hottest verbs.
4. **Never 1:1 OpenAPI → tools.** Endpoints are inputs to a workflow compiler, not the tool list.

### How to group

5. **Group by job, not by table.** One toolset per user job: "refund a charge", "invite a member", "file a support ticket from a thread".
6. **Each toolset must be completable.** If the action needs an id, the same set has the search/list that produces that id.
7. **One verb, one side effect.** Split read and write. Split create and delete. Destructive tools get `destructiveHint` and a confirm-shaped description.
8. **Prefer intent tools over primitives.** `schedule_event`, `get_customer_context`, `create_issue_from_thread`. Hide the four HTTP calls inside.
9. **Namespace every name.** `{product}_{resource}_{verb}` or `{product}_{verb}_{resource}`. Pick one scheme per server and keep it. No bare `search` / `create` / `update`.
10. **Ship multiple small servers, not one mega server.** `acme_billing`, `acme_admin`, `acme_support`. Install URLs may take a `tags` query. Default install is the smallest useful set.

### Descriptions and schemas

11. **Description budget: 1–3 sentences.** Purpose, return, "do not use when / use X instead". No parameter laundry list.
12. **Every property has a description, type, and constraint** in `inputSchema`. Required vs optional is explicit. Enums are closed.
13. **Rewrite OpenAPI text.** Generator must not copy empty summaries. If the spec is thin, fail generation or insert a stub that CI flags.
14. **Add `outputSchema`.** Client best practices need it for typed code mode. Missing output schema forces `any` in the sandbox.
15. **Response formats.** Expose `response_format: concise | detailed` (Anthropic). Default concise. Never return raw UUID forests when a name will do. Resolve ids to labels in the tool.

### Pagination and payload

16. **List tools default `limit=20`, hard `max=100`.** Ignore larger asks. Always return `{ items, has_more, next_cursor, total_count }`.
17. **Every list has a search sibling** if the collection can exceed one page. Do not make the agent walk cursors to find one row.
18. **No unbounded arrays in results.** Cap, summarize, or return a resource link. Intermediate data stays on the server or in code mode.
19. **Catalog `tools/list` may paginate.** That is transport. Do not rely on it to protect the model.
20. **Honor `listChanged`.** If the server swaps toolsets mid-session (load_domain), fire the notification. Do not mutate the host's cached `tools` array in a way that busts prompt cache unless you route through a stable `execute_tool`.

### When the API is huge

21. **>80 operations:** generate dynamic discovery, not 80 tools.
22. **>200 operations:** generate search + sandboxed execute against a typed client, Cloudflare-style. The SDK *is* the MCP. Tools become imports.
23. **Eval before ship.** Five realistic multi-step tasks per toolset. Track wrong-tool rate, invalid-arg rate, extra page fetches, tokens before first user token. If wrong-tool > 10% or defs > 5% of context, cut tools.

### What we will not generate

- A tool named after an HTTP method (`get`, `post`).
- A single tool that "does any API call".
- Community-style wrappers that re-expose 100 CRUD paths with the OpenAPI description pasted in.
- Pagination that returns page 1 of 400 and no `has_more`.

## Sources

### Spec and official MCP

- [Pagination (2026-07-28)](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/pagination)
- [Tools](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) / [draft tools](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/draft/server/tools.mdx)
- [Client best practices](https://modelcontextprotocol.io/docs/develop/clients/client-best-practices)

### Anthropic

- [Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents) (11 Sep 2025)
- [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp)
- [Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)
- [Building agents that reach production systems with MCP](https://claude.com/blog/building-agents-that-reach-production-systems-with-mcp)
- [Claude MCP server tool-design.md](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/mcp-server-dev/skills/build-mcp-server/references/tool-design.md)
- [anthropics/skills mcp-builder](https://github.com/anthropics/skills/blob/main/skills/mcp-builder/reference/mcp_best_practices.md)

### Speakeasy / Gram

- [Why less is more for MCP](https://www.speakeasy.com/mcp/tool-design/less-is-more)
- [MCP tool design](https://www.speakeasy.com/mcp/tool-design/)
- [Custom toolsets](https://speakeasy.com/docs/mcp/build/toolsets/custom-toolsets)
- [Advanced tool curation](https://speakeasy.com/docs/mcp/build/toolsets/advanced-tool-curation)
- [Dynamic toolsets](https://speakeasy.com/docs/mcp/build/toolsets/dynamic-toolsets)
- [Dynamic Toolsets v2 (160x)](https://www.speakeasy.com/blog/how-we-reduced-token-usage-by-100x-dynamic-toolsets-v2/)
- [Tool filtering / Datadog](https://www.speakeasy.com/blog/mcp-tool-filtering-datadog)
- [Tool variations](https://speakeasy.com/docs/mcp/reference/concepts/tool-variations)
- [Generate MCP tools from OpenAPI](https://www.speakeasy.com/mcp/tool-design/generate-mcp-tools-from-openapi/)

### GitHub

- [#1308 Listing tools filling up context window](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1308)
- [#1978 Lazy Tool Hydration](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/1978)
- [#2036 Handling tool bloat](https://github.com/modelcontextprotocol/modelcontextprotocol/discussions/2036)
- [#2808 Tool schema token overhead](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/2808)

### Adjacent

- [Zuplo: Mapping REST APIs to MCP Tools](https://zuplo.com/learning-center/mapping-rest-apis-to-mcp-tools)
- Breunig, [How to Fix Your Context](https://www.dbreunig.com/2025/06/26/how-to-fix-your-context.html) (thresholds cited by Speakeasy)
