# Kit (ConvertKit)

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://developers.kit.com (200)
- API overview: https://developers.kit.com/api-reference/overview (200)
- Index: https://developers.kit.com/llms.txt (200)

## OpenAPI URL

- https://developers.kit.com/api-reference/v4.json (200, `application/json`)
- Header: `openapi` 3.0.3, `info.title` Kit API, `info.version` 4.0
- Also listed in https://developers.kit.com/llms.txt under "OpenAPI Specs"
- Official site CLAUDE page: "`api-reference/v4.json` — OpenAPI 3.0 spec for current API." https://developers.kit.com/CLAUDE (200)

## Official SDKs / CLI / MCP

- REST SDK: none found on https://developers.kit.com. Docs show raw HTTP (curl, Python `requests`, Ruby).
- CLI: none found.
- MCP: yes. https://developers.kit.com/mcp/overview (200).
  - Kit MCP (account): https://developers.kit.com/mcp/kit-mcp
  - Docs MCP: https://developers.kit.com/mcp (listed as `https://developers.kit.com/mcp`)

## Inconsistency

V3 is documented as deprecated. Quote from https://developers.kit.com/api-reference/overview: "API V3 is still available for use but is deprecated and will be sunset in the future. We recommend using API V4 for all new projects."

That is a versioning warning, not a spec-vs-docs bug.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.0.3 JSON returned 200. Lockstep ingest is OpenAPI 3. Not executed in this pass.
