# Attio

Checked: 2026-08-20. HTTP only. No email sent. No invented field bugs.

## Company

Attio. AI-native CRM. London. Series-scale. Founder Nicolas Sharp.

- Docs: https://docs.attio.com/rest-api/overview (200)
- OpenAPI: https://api.attio.com/openapi/api (200)
- Platform: https://attio.com/platform/developers
- Careers: https://attio.com/careers (200)
- Changelog on community: https://attio.com/changelog/2024/the-attio-community-is-live (200)

## Why them

Official OpenAPI and MCP. No official REST client we can run. App SDK is in-product React, not a standalone HTTP client.

They fail the "published clients we can run" test. Keep as a later kit conversation. Too big and too CRM-sensitive for the first $5k.

## Verified facts

- OpenAPI 3.1.0, title Attio API, version 2.0.0: https://api.attio.com/openapi/api (200). Docs point at that URL.
- REST auth: https://docs.attio.com/rest-api/guides/authentication (200). OAuth or a workspace API key.
- Key UI: https://attio.com/help/reference/apps/generating-an-api-key (200). Workspace settings → Developers → New access token. Admin only.
- App SDK and `npm create attio` are for in-product apps: https://docs.attio.com/sdk/overview.
- Official TypeScript or Python REST client not found on docs or https://github.com/attio.
- Hosted MCP: https://docs.attio.com/mcp/overview. Not executed.
- Community forum host `www.attio.community` returned 403 in this environment. Do not treat that host as verified-open today. Use the changelog and careers instead.

## What we must NOT claim

- We did not call api.attio.com with a key.
- Do not invent record-field mismatches.
- Do not call community wrappers official.
- Do not claim a public sandbox host. Docs talk about a separate development workspace, not a `sandbox.attio.com` API.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Nicolas Sharp | Founder and CEO | https://www.linkedin.com/in/nicolas-sharp-a92726b1 ; X listed elsewhere as @nicolasosharp (twitter.com not fetched here) | No public email found |
| Alexander Christie | Co-founder (named on Nicolas's LinkedIn post) | Attio company materials | none found |
| Platform / careers | Developer platform | https://attio.com/careers ; https://docs.attio.com | none found |

Do not use third-party blogs that print `support@attio.com`. That address was not on the official pages we opened today.

Path: LinkedIn, careers, or docs feedback. No mail until they publish one.

## Technical hook (only verified)

OpenAPI plus MCP, no official REST SDK. The $5k is: generate a TS client, run one records list against a token they mint in a throwaway workspace.

## Outreach draft

Subject: Attio OpenAPI has no official REST client

Nicolas / Attio platform,

You publish https://api.attio.com/openapi/api and an App SDK. I could not find an official standalone REST client.

Lockstep would generate TypeScript from that spec and compare one records list to live HTTP. HTTP is the oracle.

I am not claiming a field bug. I have not called your API.

If you want that report, mint a scoped token on a development workspace and send it. 30 minutes to decide. $5k for the writeup.

I will use LinkedIn or careers, not a scraped inbox.

## First step we offer

30-min review only. Do not discount. Qualify hard. This is a kit, not a published-SDK audit.

## Access path

They create a development workspace, generate an access token under Workspace settings → Developers, set the smallest scopes that allow a list/get, and send the token. We send `Authorization: Bearer`.

## Fit score

2. Spec is ingestible. No official REST client to run. Company is large. First sale should not be Attio.

## Messaging variant

D agent. They already ship MCP. The missing piece is a typed HTTP client that agrees with that MCP and with HTTP.
