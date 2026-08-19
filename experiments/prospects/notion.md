# Notion

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://developers.notion.com (200)
- API intro: https://developers.notion.com/reference/intro (200)
- Index: https://developers.notion.com/llms.txt (200)

## OpenAPI URL

All 200 JSON, `openapi` 3.1.0:

- https://developers.notion.com/openapi.json (`info.title` Notion API, `info.version` 1.0.0)
- https://developers.notion.com/openapi-adminApi.json (`info.title` Notion Admin API)
- https://developers.notion.com/openapi-undocumented.json (`info.title` Notion API (Undocumented))

Listed in https://developers.notion.com/llms.txt.

## Official SDKs / CLI / MCP

- SDK: yes. JavaScript `@notionhq/client`. https://github.com/makenotion/notion-sdk-js (200). Docs samples use this SDK plus cURL.
- Official Python REST SDK: not found under https://github.com/makenotion. `notion-client` on PyPI is community (`ramnes/notion-sdk-py`).
- CLI: yes. `ntn`. https://developers.notion.com/cli/get-started/overview.md (200). Install: `curl -fsSL https://ntn.dev | bash`.
- MCP: yes. https://developers.notion.com/guides/mcp/overview (200). Hosted server. Open-source server: https://github.com/makenotion/notion-mcp-server (200). `https://mcp.notion.com/mcp` returned 401 JSON (`invalid_token`), so the host exists.

## Inconsistency

Docs say "Notion SDKs" (plural) on https://developers.notion.com/reference/intro. Official first-party REST client verified: JavaScript only. Python is community.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.1 JSON returned 200. Lockstep ingest is OpenAPI 3. Not executed in this pass.
