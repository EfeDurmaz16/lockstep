# Vercel

Checked: 2026-08-20 via HTTP.

## Docs URL

- REST API: https://vercel.com/docs/rest-api (200)
- SDK: https://vercel.com/docs/rest-api/sdk (200)
- CLI: https://vercel.com/docs/cli (200)
- MCP: https://vercel.com/docs/agent-resources/vercel-mcp (200)

## OpenAPI URL

- https://openapi.vercel.sh/ (200, `application/json`)
- Header: `openapi` 3.0.3, `info.title` Vercel API, `info.version` 0.0.1
- Staff pointed at this URL in https://github.com/vercel/community/discussions/646 (200)

## Official SDKs / CLI / MCP

- SDK: yes. `@vercel/sdk`. https://vercel.com/docs/rest-api/sdk (200). Source: https://github.com/vercel/sdk (200).
- CLI: yes. https://vercel.com/docs/cli (200).
- MCP: yes. Hosted at `https://mcp.vercel.com`. https://vercel.com/docs/agent-resources/vercel-mcp (200). CLI: `vercel mcp`.

## Inconsistency

Public report, not reproduced here.

https://github.com/vercel/community/discussions/646 (200) is titled "API schema of Vercel REST API". A Vercel reply says the schema is at https://openapi.vercel.sh/. Later comments report OpenAPI Generator validation errors against that spec. This pass only confirmed the spec URL returns 200 OpenAPI 3.0.3. Codegen was not rerun.

## Lockstep parse → generate today

Yes. Official OpenAPI 3.0.3 JSON returned 200. Lockstep ingest is OpenAPI 3. Spec is large. Not executed in this pass.
