# Kit (ConvertKit)

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

Kit, formerly ConvertKit. Creator email. Founder Nathan Barry. Bootstrapped.

- Site: https://kit.com
- Developer docs: https://developers.kit.com (200)
- API overview: https://developers.kit.com/api-reference/overview (200)
- Careers: https://kit.com/careers (200)

## Why them

Official OpenAPI for v4. A first-party PHP SDK repo exists. Docs still show raw HTTP for other languages. They can mint a v4 API key. Reachable founder.

## Verified facts

- OpenAPI 3.0.3, title Kit API, version 4.0, 47 paths: https://developers.kit.com/api-reference/v4.json (200).
- Overview says API V3 is deprecated and will be sunset. Use V4 for new work.
- Auth: https://developers.kit.com/api-reference/authentication (200). V4 API keys via https://app.kit.com/account_settings/developer_settings. Header `X-Kit-Api-Key`.
- Official PHP SDK repo: https://github.com/Kit/ConvertKitSDK-PHP (200). Description: "Kit official PHP SDK". Packagist `convertkit/convertkitapi`. README maps 1.x → API v3, 2.x → v4 OAuth, 2.2+ → v4 API key.
- Current API overview and welcome pages do not list that PHP SDK. Docs samples are curl / raw HTTP.
- Welcome: https://developers.kit.com/welcome (200). MCP is listed. Official Node and Python REST clients were not found on that hub.
- npm `convertkit-node` is community (2021). Not official.

## What we must NOT claim

- We did not call api.kit.com.
- Do not say the PHP SDK is missing. The repo exists. Say the current docs hub does not index it.
- Lockstep's harness runs TypeScript and Python, not PHP. We cannot execute `convertkitapi` today.
- Do not invent a v3 vs v4 body mismatch.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Nathan Barry | Founder and CEO | https://nathanbarry.com/ (200) ; https://www.linkedin.com/in/nathanbarry ; https://github.com/nathanbarry | No public email found |
| PHP SDK maintainers | Official PHP client | https://github.com/Kit/ConvertKitSDK-PHP | none found. Use GitHub issues on that repo |

Path if no email: GitHub issue or discussion on ConvertKitSDK-PHP, or https://kit.com/careers / https://developers.kit.com/welcome support link.

## Technical hook (only verified)

V4 OpenAPI is public. Official PHP exists. Official Node and Python do not appear on the developer hub. V3 is still documented and marked deprecated.

Offer: parse v4, generate TS/Python, compare those generated clients to HTTP once they give a key. Label PHP as out of harness scope unless they want a manual check.

## Outreach draft

Subject: Kit v4 OpenAPI vs HTTP, and the missing Node/Python clients

Nathan / Kit API,

You publish https://developers.kit.com/api-reference/v4.json and a PHP SDK at https://github.com/Kit/ConvertKitSDK-PHP. The current docs hub still shows raw HTTP for other languages.

Lockstep would take one v4 resource (account or subscribers), generate TS and Python from the spec, and compare both to live HTTP. HTTP is the oracle.

I am not claiming a field bug. I have not called your API.

If you mint a v4 key in Developer settings, I can run that matrix. 30 minutes to scope. $5k for the report.

## First step we offer

30-min review of v4 spec vs PHP README vs docs samples. Then a key-backed proof on one GET.

## Access path

They create a V4 API key at https://app.kit.com/account_settings/developer_settings and send it. We send `X-Kit-Api-Key`. Prefer a dedicated key with the smallest scopes they have.

## Fit score

3. OpenAPI and a key path are real. The official client we cannot run in the current harness. This is a kit sale more than a published-client audit.

## Messaging variant

C support burden. V3 sunset plus PHP-only official client means every Node/Python integrator opens a ticket.
