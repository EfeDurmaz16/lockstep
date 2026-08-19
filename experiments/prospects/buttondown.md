# Buttondown

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://docs.buttondown.com (200, redirects to `/welcome-to-buttondown`)
- API intro: https://docs.buttondown.com/api-introduction (200)
- Product page: https://buttondown.com/features/api (200)

## OpenAPI URL

- https://raw.githubusercontent.com/buttondown/openapi/main/openapi.json (200)
- Header: `openapi` 3.1.0, `info.title` Buttondown API, `info.version` 1.0.0
- Repo: https://github.com/buttondown/openapi (200)
- https://raw.githubusercontent.com/buttondown/openapi/main/openapi.yaml (404)
- https://api.buttondown.email/openapi.json (404)

## Official SDKs / CLI / MCP

- SDK: no. Product page FAQ: "Do you have an official SDK for my language? No, and that's deliberate." https://buttondown.com/features/api
- CLI: none found.
- MCP: no. Same page: they do not ship an official MCP server.

## Inconsistency

none verified.

They publish OpenAPI and say they will not maintain official SDKs. Docs and product page agree.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.1 JSON on GitHub returned 200. Lockstep ingest is OpenAPI 3. Not executed in this pass.
