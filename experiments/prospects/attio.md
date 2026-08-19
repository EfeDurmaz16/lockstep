# Attio

Checked: 2026-08-20 via HTTP.

## Docs URL

- https://docs.attio.com (200)
- REST overview: https://docs.attio.com/rest-api/overview (200)
- Official OpenAPI page: https://docs.attio.com/rest-api/endpoint-reference/openapi (200)

## OpenAPI URL

- https://api.attio.com/openapi/api (200, `application/json`)
- Header: `openapi` 3.1.0, `info.title` Attio API, `info.version` 2.0.0
- Docs quote: "The specification is available [here](https://api.attio.com/openapi/api)."

## Official SDKs / CLI / MCP

- REST client SDK: no official TypeScript or Python REST client found on https://docs.attio.com or public repos under https://github.com/attio (200).
- App SDK: yes. https://docs.attio.com/sdk/overview (200). In-product TypeScript/React apps, not a standalone REST client.
- CLI: yes, for the App SDK. Docs: `npm create attio@latest` and `npm install attio@latest` on https://docs.attio.com/sdk/guides/creating-an-app (200).
- MCP: yes. https://docs.attio.com/mcp/overview (200). Hosted URL: `https://mcp.attio.com/mcp`. Docs MCP: `https://docs.attio.com/mcp`.

## Inconsistency

none verified.

Community REST wrappers exist. Official docs only ship the App SDK plus REST OpenAPI. That is a gap, not a docs-vs-spec error.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.1 JSON returned 200. Lockstep ingest is OpenAPI 3 (`src/parse.ts`). Not executed in this pass.
