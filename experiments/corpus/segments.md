# Corpus segments

Source: `summary-run-2.json` and `candidates.json`. Run 2 started 2026-08-19T23:29:57Z, finished 2026-08-19T23:32:12Z. `sanitizeIds: true`.

Do not treat these groups as fetch counts. Fetch in run 2 was **54/54**. Parse was **53/54**. Generate was **53/54**. One spec can sit in more than one group.

## Run 2 totals (not invented)

| Stage | Count |
| --- | --- |
| Candidates | 54 |
| Fetched | 54 |
| Parsed | 53 |
| Generated | 53 |
| TypeScript compiled | 49 |
| Python compiled | 51 |
| Go compiled | 48 |
| CLI compiled | 53 |
| MCP compiled | 53 |

Mailchimp is the parse miss (0 operations, remote `$ref` index).

## How the groups were cut

| Group | Rule used here |
| --- | --- |
| easy | compile_pass, 1 to 50 operations |
| normal | compile_pass, 51 to 250 operations |
| complex | compile_pass, 251 or more operations |
| pathological | parse fail, compile fail, or a known generator landmine even if some languages passed |
| commercially relevant | A company a buyer would pay, not a demo or game API |
| agent relevant | MCP, agent docs, or model/voice APIs already in the prospect or AI set |

Operation counts are from run 2 parse, not from marketing pages.

## easy (compile_pass, 1 to 50 ops)

| Spec | Ops | Auth | Notes |
| --- | --- | --- | --- |
| Widget fixture | 5 | none | Local. Not a third-party proof. |
| JSONPlaceholder (unofficial) | 5 | none | Live lab conformant. |
| Open-Meteo Forecast | 1 | none | Live lab: HTTP ok, TypeScript fail. |
| REST Countries (unofficial) | 1 | none | Unofficial spec. |
| SendGrid Mail v3 | 3 | bearer | Tiny official slice. |
| PayPal Orders v2 | 9 | bearer | Compile pass after sanitize. HTTP not run. |
| AssemblyAI API | 10 | apiKey | |
| Customer.io Track API | 18 | basic | Docs say OpenAPI 3.0. File is 3.1.0. |
| Swagger Petstore 3 | 19 | bearer | Live lab: TypeScript miss. `GET /pet/1` was 404 on 2026-08-20. |
| Swagger Petstore 2 | 20 | apiKey | |
| Adyen Checkout v71 | 28 | apiKey | Compile pass after sanitize. HTTP not run. |
| Replicate API | 36 | bearer | |
| Notion API | 49 | bearer | Official JS SDK. HTTP not run. |
| Deepgram REST API | 50 | apiKey | |

## normal (compile_pass, 51 to 250 ops)

| Spec | Ops | Auth |
| --- | --- | --- |
| Kit API v4 | 73 | apiKey |
| httpbin | 73 | none |
| Attio REST API | 79 | bearer |
| Resend | 99 | bearer |
| PokeAPI | 100 | none |
| Etsy Open API v3 | 105 | apiKey |
| Docker Engine API | 106 | none |
| Confluence Cloud | 130 | basic |
| Buttondown | 133 | apiKey |
| Slack Web API | 174 | bearer |
| Column | 177 | basic |
| Polar API | 186 | bearer |
| Hetzner Cloud API | 189 | bearer |
| Twilio API v2010 | 197 | basic |
| Clerk Backend API | 212 | bearer |
| incident.io | 216 | none (spec); product API is keyed |
| WorkOS API | 217 | bearer |
| Intercom API 2.16 | 231 | bearer |
| Discord HTTP API | 242 | apiKey |
| Ramp Developer API | 247 | bearer |

httpbin and PokeAPI are public. The rest need credentials for live HTTP.

## complex (compile_pass, 251+ ops)

| Spec | Ops | Schemas | Bytes |
| --- | --- | --- | --- |
| OpenAI API | 288 | 1421 | 2,967,413 |
| Square | 334 | 1478 | 3,279,141 |
| Bitbucket Cloud API | 331 | 211 | 1,485,715 |
| Plaid | 351 | 2406 | 3,151,333 |
| Vercel API | 396 | 91 | 10,425,768 |
| PagerDuty REST API | 465 | 293 | 2,766,647 |
| Auth0 Management API | 469 | 3142 | 5,655,835 |
| Stripe API | 621 | 1596 | 4,482,264 |
| Jira Cloud platform | 617 | 971 | 2,455,830 |
| Zendesk Support | 629 | 597 | 1,747,176 |

Stripe generate failed in run 1 (`Invalid string length` on IR JSON). Run 2 generate passed after omitting huge `ir.json`. Still compile_pass, not execute.

## pathological

These failed a stage, or they are known traps.

| Spec | Ops | What broke in run 2 |
| --- | --- | --- |
| Mailchimp Marketing API | 0 | parse_empty. Remote `$ref` index, not a usable path set. |
| GitHub REST API | 1220 | TypeScript `';' expected`. Go `gofmt` timed out. 12,921,618 bytes. 1220 IDs needed sanitize. |
| Box Platform | 294 | TypeScript `';' expected`. |
| Asana | 249 | Python syntax error in generated `sdk.py`. |
| Okta Management | 734 | Python syntax error. Go `gofmt` timed out. |
| ElevenLabs API | 378 | TypeScript `'>' expected`. |
| beehiiv API Reference | 95 | TypeScript `';' expected`. |
| GitLab REST API | 1752 | Go unknown escape sequence. TypeScript and Python passed. |
| Appwrite Server | 779 | Go `gofmt` timed out. TypeScript and Python passed. |
| PostHog API | 1945 | Go `gofmt` timed out. 7,236,877 bytes. TypeScript and Python passed. |

GitLab, Appwrite, and PostHog are compile_pass for TS/Python and still pathological for Go.

## commercially relevant

Prospects plus payments, identity, and support APIs a buyer might fund.

| Spec | Ops | Run 2 compile | Why it is here |
| --- | --- | --- | --- |
| Attio REST API | 79 | pass | Top prospect. No official REST SDK. |
| Buttondown | 133 | pass | Top prospect. They refuse official SDKs. |
| Kit API v4 | 73 | pass | Top prospect. No official REST SDK. |
| Column | 177 | pass | Top prospect. Docs say generate. |
| Customer.io Track API | 18 | pass | Official SDKs exist. Weak offer. |
| Notion API | 49 | pass | Official JS SDK. Official Python REST not found. |
| Vercel API | 396 | pass | Official `@vercel/sdk`. Public generator-error thread. |
| Polar API | 186 | pass | Official TS and Python, preview. |
| incident.io | 216 | pass | OpenAPI plus CLI. No official REST SDK. |
| Stripe API | 621 | pass | Stress test. Not a sale. |
| PayPal Orders v2 | 9 | pass | Fixture. |
| Adyen Checkout v71 | 28 | pass | Fixture. |
| Plaid | 351 | pass | Payments. |
| Square | 334 | pass | Payments. |
| Ramp Developer API | 247 | pass | Spend API. |
| Clerk Backend API | 212 | pass | Identity. |
| WorkOS API | 217 | pass | Identity. |
| Auth0 Management API | 469 | pass | Identity. |
| Okta Management | 734 | fail | Identity. Python and Go failed. |
| Intercom API 2.16 | 231 | pass | Support. |
| Zendesk Support | 629 | pass | Support. |
| Twilio API v2010 | 197 | pass | Comms. |

## agent relevant

APIs that already sell MCP, agent docs, or model access. This is not an agent bakeoff. We did not execute MCP.

| Spec | Ops | Agent surface we already recorded |
| --- | --- | --- |
| Attio REST API | 79 | Official MCP. |
| Kit API v4 | 73 | Official MCP. |
| Customer.io Track API | 18 | Official MCP and `cio` CLI. |
| Notion API | 49 | Official MCP and `ntn` CLI. |
| Vercel API | 396 | Official MCP. |
| Polar API | 186 | Official MCP. Production and sandbox MCP hosts. |
| incident.io | 216 | Official MCP and `inc` CLI. |
| OpenAI API | 288 | Model API. Spec has SSE. Harness does not compare streams. |
| Slack Web API | 174 | Agent-facing workspace API. |
| Discord HTTP API | 242 | Bot API. |
| GitHub REST API | 1220 | Agent-facing. Spec compile fail. |
| Replicate API | 36 | Model host. |
| ElevenLabs API | 378 | Voice. TypeScript compile fail. |
| AssemblyAI API | 10 | Speech. |
| Deepgram REST API | 50 | Speech. |
| PostHog API | 1945 | Product analytics. Go compile fail. |

## What not to claim

- Do not say we fetched these live in this file. Fetch counts live in the run 2 totals above.
- Do not say compile_pass means the API works. Live lab already failed Open-Meteo, PokeAPI, and Petstore after compile pass.
- Do not put Mailchimp in easy or normal. It parsed as 0 operations.
- Do not invent a Stripe or GitHub execute result. HTTP was skipped in the corpus pass (`no credentials in corpus pass`).
