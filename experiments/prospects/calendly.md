# Calendly

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://developer.calendly.com (200)
- API reference: https://developer.calendly.com/api-docs (200)
- Getting started: https://developer.calendly.com/getting-started (200)
- Stoplight HTML docs: https://calendly.stoplight.io (200, HTML title "Calendly API")

## OpenAPI URL

none found.

Probed:

- https://api.calendly.com/openapi (401 JSON: `{"title":"Unauthenticated","message":"The access token is invalid"}`)
- https://developer.calendly.com/openapi.json (200 HTML, not OpenAPI)
- https://developer.calendly.com/openapi.yaml (200 HTML, not OpenAPI)
- https://developer.calendly.com/api-docs/openapi.yaml (200 HTML, not OpenAPI)
- https://calendly.com/api/openapi (404)
- https://calendly.stoplight.io/docs/api-docs/reference/calendly-api/openapi.yaml (404)

Stoplight case study says Calendly stores OpenAPI in GitHub. No public official download URL returned OpenAPI content in this pass.

## Official SDKs / CLI / MCP

- REST SDK: none found on official developer pages.
- CLI: none found.
- MCP: yes. https://developer.calendly.com/calendly-mcp-server (200). Hosted at `https://mcp.calendly.com`. GET on that host returned 405.

## Inconsistency

none verified.

API docs exist. A machine-readable official spec URL was not found.

## Lockstep parse → generate today

No. No official OpenAPI document returned 200 with `openapi`/`swagger` content.
