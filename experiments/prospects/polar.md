# Polar

Checked: 2026-08-20 via HTTP. Extra check, not in the core 10.

## Docs URL

- https://polar.sh/docs (200)
- API overview: https://polar.sh/docs/api-reference/introduction (200)
- Index: https://polar.sh/docs/llms.txt (200)

## OpenAPI URL

Working (200 JSON, `openapi` 3.1.0, `info.title` Polar API):

- https://polar.sh/docs/openapi/2026-10.openapi.json (`info.version` 2026-10)
- https://polar.sh/docs/openapi/2026-04.openapi.json (`info.version` 2026-04)

Listed under "OpenAPI Specs" in https://polar.sh/docs/llms.txt.

404:

- https://api.polar.sh/openapi.json (`{"detail":"Not Found"}`)
- https://api.polar.sh/v1/openapi.json (`{"detail":"Not Found"}`)

## Official SDKs / CLI / MCP

- SDK: yes, public preview. TypeScript `@polar-sh/sdk@next`: https://polar.sh/docs/integrate/sdk/typescript (200). Python `polar-sdk`: https://polar.sh/docs/integrate/sdk/python (200). Source paths: `https://github.com/polarsource/polar/tree/main/sdk/typescript` and `.../sdk/python`.
- CLI: none found.
- MCP: yes. https://polar.sh/docs/integrate/mcp (200). Production: `https://mcp.polar.sh/mcp/polar-mcp`. Sandbox: `https://mcp.polar.sh/mcp/polar-sandbox`.

## Inconsistency

Stale OpenAPI host URLs.

Current official index lists specs under `https://polar.sh/docs/openapi/`. The API host paths `https://api.polar.sh/openapi.json` and `https://api.polar.sh/v1/openapi.json` return 404. A Mintlify copy at https://polarsource-polar.mintlify.app/api-reference/introduction still says the spec is `https://api.polar.sh/v1/openapi.json`.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.1 JSON on the docs host returned 200. Lockstep ingest is OpenAPI 3. Not executed in this pass.
