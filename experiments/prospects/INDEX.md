# Prospects index

Checked: 2026-08-20. HTTP only. No emails. No invented bugs.

Lockstep ingest is OpenAPI 3 (`src/parse.ts`). "Parse today" means an official spec returned 200. Generate was not run.

## Core 10

| Slug | Docs | Official OpenAPI (200) | Official SDK | Official CLI | Official MCP | Parse today | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [attio](attio.md) | https://docs.attio.com | https://api.attio.com/openapi/api (3.1.0) | App SDK only | `attio` / `npm create attio` | yes | yes | No official REST client SDK found |
| [calendly](calendly.md) | https://developer.calendly.com | none found | none found | none found | yes | no | Stoplight HTML docs. Spec URLs were HTML, 401, or 404 |
| [buttondown](buttondown.md) | https://docs.buttondown.com | GitHub `openapi.json` (3.1.0) | no (stated) | none found | no (stated) | yes | They publish spec, not SDKs |
| [linear](linear.md) | https://linear.app/developers | none found | `@linear/sdk` | importer only | yes | no | GraphQL, not REST/OpenAPI |
| [notion](notion.md) | https://developers.notion.com | `openapi.json` plus admin and undocumented (3.1.0) | JS `@notionhq/client` | `ntn` | yes | yes | Official Python REST SDK not found |
| [kit](kit.md) | https://developers.kit.com | `api-reference/v4.json` (3.0.3) | none found | none found | yes | yes | V3 deprecated on the same docs |
| [customer-io](customer-io.md) | https://docs.customer.io | 4 files under `/files/` (3.1.0) | yes (Node, Python, more) | `cio` | yes | yes | Docs say OpenAPI 3.0. Files are 3.1.0 |
| [teller](teller.md) | https://teller.io/docs/api | none found | yes (PHP, Ruby, Node, Python, Go, Elixir) | none found | none found | no | First-party SDKs, no public spec URL |
| [column](column.md) | https://docs.column.com | GitHub `openapi.yaml` (3.1.0) | none found | none found | none found | yes | Docs tell you to generate clients |
| [vercel](vercel.md) | https://vercel.com/docs/rest-api | https://openapi.vercel.sh/ (3.0.3) | `@vercel/sdk` | `vercel` | yes | yes | Public generator-error report at community#646, not rerun |

## Extra

| Slug | Docs | Official OpenAPI (200) | Official SDK | Official CLI | Official MCP | Parse today | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [polar](polar.md) | https://polar.sh/docs | `docs/openapi/2026-10` and `2026-04` (3.1.0) | TS + Python, preview | none found | yes | yes | `api.polar.sh/openapi.json` and `/v1/openapi.json` are 404 |
| [incident-io](incident-io.md) | https://docs.incident.io | https://api.incident.io/v1/openapiV3.json (3.0.3, 124 paths) | none found | `inc` | yes | yes | Docs point at OpenAPI download + CLI |

## What is actually ingestible today

Official OpenAPI 200: Attio, Buttondown, Notion, Kit, Customer.io, Column, Vercel, Polar, incident.io.

No official OpenAPI found: Calendly, Linear, Teller.

Verified docs-vs-spec mismatches:

1. Customer.io: https://docs.customer.io/ai/use-docs-with-ai/ says OpenAPI 3.0. Downloaded files are 3.1.0.
2. Polar: current specs live at https://polar.sh/docs/openapi/. API-host OpenAPI URLs 404. Mintlify copy still cites `https://api.polar.sh/v1/openapi.json`.
