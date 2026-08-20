# First-sale targets

Checked: 2026-08-20. No email sent. No invented SDK bugs. Only facts with URLs in the target files.

Goal: one API team that can give a sandbox or test key, plus a published client Lockstep can run (HTTP + official TS/Node or Python).

## Ranking

| Rank | Slug | Fit | Bucket | Why |
| --- | --- | --- | --- | --- |
| 1 | [polar](targets/polar.md) | 5 | Send first | Official TS + Python, dedicated sandbox host, OpenAPI 3.1 we parsed, `support@polar.sh` on the GitHub org |
| 2 | [customer-io](targets/customer-io.md) | 4 | Send first | Official Node + Python, workspace-as-sandbox in docs, OpenAPI files 200, `win@customer.io` on official docs |
| 3 | [resend](targets/resend.md) | 4 | Send first | Official Node + Python, OpenAPI 3.0.3, `re_` key + `*@resend.dev` test addresses, `zeno@resend.com` on the YC page |
| 4 | [loops](targets/loops.md) | 4 | Send first | Official JS we can run, OpenAPI 3.1, `dan@loops.so` on the API intro. No official Python |
| 5 | [kit](targets/kit.md) | 3 | Later | OpenAPI v4 + first-party PHP repo. Current harness cannot run PHP. Docs hub still shows raw HTTP |
| 6 | [buttondown](targets/buttondown.md) | 3 | Later | Fastest founder path. They refuse official SDKs in public. Kit wedge, not a published-client audit |
| 7 | [chartmogul](targets/chartmogul.md) | 3 | Later | Official Node + Python we can run. No official OpenAPI. Extra week to write a thin spec |
| 8 | [notion](targets/notion.md) | 2 | Skip | Official JS + OpenAPI are real. No sandbox. Too large for a first $5k |
| 9 | [vercel](targets/vercel.md) | 2 | Skip | Official `@vercel/sdk` + public spec. No sandbox. Too large. Do not rerun the 2022 generator thread as a live finding |
| 10 | [attio](targets/attio.md) | 2 | Skip | OpenAPI + MCP, no official REST client. Wrong product shape for Harbor-style proof |

## Send first

1. Polar. Ask for a sandbox OAT. Run one customer-state get through HTTP, `@polar-sh/sdk@next`, and `polar-sdk`.
2. Customer.io. Ask for a throwaway workspace Track key. Run identify/get through HTTP, `customerio-node`, and `customerio`.
3. Resend. Ask for a sending-only key. Run one send to `delivered@resend.dev` through HTTP, npm `resend`, and PyPI `resend`.
4. Loops. Ask `dan@loops.so` for an API key. Run one contact call through HTTP and npm `loops`.

## Later

- Kit: only if they want generated TS/Python, or if we add PHP to the harness.
- Buttondown: only as a kit. Justin already said he will not maintain SDKs.
- ChartMogul: only if they accept that week 1 includes writing OpenAPI for one resource.

## Skip

- Notion, Vercel, Attio: wrong size or no official REST client we can run.
- Column (recommended, not written): bank API, no official SDK, hard access. See `experiments/prospects/column.md`.
- incident.io (recommended, not written): public spec, no official REST SDK, sandbox is Enterprise. See `experiments/prospects/incident-io.md`.
- Clerk: many official backend SDKs already. Larger than a first sale.
- WorkOS: they generate SDKs from OpenAPI on purpose. Weak studio pitch.

## Replacements vs the suggested set

Kept: Polar, Customer.io, Notion, Vercel, Attio, Kit, Buttondown.

Swapped in: Resend (better than Clerk or WorkOS), Loops (better than Column), ChartMogul (better than incident.io for published clients we can run).

## What still blocks a paid audit

No third-party HTTP was executed. Harbor is still the only live published-client proof. The first reply we want is a Polar sandbox token.
