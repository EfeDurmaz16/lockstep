# Notion

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

Notion. Large product company. Developer platform is real and public.

- Docs: https://developers.notion.com (200)
- JS SDK: https://github.com/makenotion/notion-sdk-js
- Careers: https://www.notion.com/careers

## Why them

Official OpenAPI. Official JavaScript client we can run. They can mint an integration token or PAT. That is enough access.

They are a later target. Large DX org. No public sandbox host. First $5k should not start here.

## Verified facts

- OpenAPI 3.1.0: https://developers.notion.com/openapi.json (200). Also admin and undocumented specs on https://developers.notion.com/llms.txt.
- Official JS: `@notionhq/client` 5.25.2 on npm (2026-08-13).
- Official Python REST SDK not found under https://github.com/makenotion. `notion-client` on PyPI is community.
- Intro copy says "SDKs" (plural): https://developers.notion.com/reference/intro. First-party REST client verified: JavaScript only.
- Internal connection token: https://developers.notion.com/guides/get-started/internal-connections (200). Bearer token. Workspace owner required.
- CLI `ntn` and hosted MCP exist. MCP host returned 401 without a token in the earlier prospect pass. Not re-hit for MCP this file.
- No public REST sandbox. Public pages are not the official API.

## What we must NOT claim

- We did not call api.notion.com.
- Do not call community Python official.
- Do not claim a field bug in `@notionhq/client` 5.25.2.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Notion Devs Slack | Developer community | https://developers.notion.com/guides/get-started/overview (invite link on that page) | No public personal email found |
| Notion Support | Bugs / disruptions | https://developers.notion.com/page/frequently-asked-questions (200) | Use the support form linked there. StackOverflow tag `notion-api` for language questions |

Do not scrape git for engineer emails.

## Technical hook (only verified)

One official REST client. OpenAPI is public. First resource: retrieve one page or database the integration can see, through HTTP and `@notionhq/client`.

## Outreach draft

Subject: Notion HTTP vs @notionhq/client on one page get

Notion API team,

You publish OpenAPI and `@notionhq/client`. Lockstep would run one page retrieve through live HTTP and that package. HTTP is the oracle.

I am not claiming a bug. I have not called your API.

If you create an internal connection and share the token plus one page id, I can send a short report. This is a $5k audit, not a full kit.

Best path is Slack or the developer support form. I will not mail individuals.

## First step we offer

30-min review. Only continue if they volunteer a token. Do not discount to win a logo.

## Access path

They create an Internal connection at the Developer portal, copy the installation access token, share one page with the connection, and send token + page id. We send `Authorization: Bearer` and `Notion-Version` as their docs specify.

## Fit score

2. Clients and spec are real. Company size and missing sandbox make this a poor first sale.

## Messaging variant

C support burden. Docs say SDKs. Official REST client is JS. Python shops will keep filing unofficial-client bugs.
