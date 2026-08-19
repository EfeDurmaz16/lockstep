# Linear

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://linear.app/developers (200)
- GraphQL: https://linear.app/developers/graphql (200)
- SDK: https://linear.app/developers/sdk (200)
- MCP: https://linear.app/docs/mcp (200)
- `https://developers.linear.app` redirects to https://linear.app/developers (200)

## OpenAPI URL

none found.

- https://api.linear.app/openapi.json (404 HTML: `Cannot GET /openapi.json`)
- Official API is GraphQL at `https://api.linear.app/graphql`. Docs: "Linear's public API is built using GraphQL."

## Official SDKs / CLI / MCP

- SDK: yes. TypeScript `@linear/sdk`. https://linear.app/developers/sdk.md (200). Source: https://github.com/linear/linear (200), package path `packages/sdk`.
- CLI: importer is listed on https://linear.app/developers. Not a full REST/GraphQL resource CLI.
- MCP: yes. https://linear.app/docs/mcp.md (200). Hosted URL: `https://mcp.linear.app/mcp`.

## Inconsistency

none verified.

Public API is GraphQL. There is no official OpenAPI to drift against.

## Lockstep parse → generate today

No. Lockstep ingest is OpenAPI 3. Linear publishes GraphQL, not OpenAPI.
