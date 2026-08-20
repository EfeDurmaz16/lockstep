# Buttondown

Checked: 2026-08-20. HTTP only. No email sent. No invented field bugs.

## Company

Buttondown. Newsletter API. Founder Justin Duke. Small team.

- Site: https://buttondown.com
- Product API page: https://buttondown.com/features/api (200)
- Docs: https://docs.buttondown.com/api-introduction
- OpenAPI repo: https://github.com/buttondown/openapi
- Founder site: https://jmduke.com/ (200)

## Why them

They publish OpenAPI and say, in public, that they will not ship official SDKs. That is the cleanest kit wedge on this list. Justin is reachable. Test mode exists. A key is a settings page.

They fail the "published clients we can run" test. Keep them for a kit conversation, not as the first published-SDK audit.

## Verified facts

- OpenAPI 3.1.0, title Buttondown API: https://raw.githubusercontent.com/buttondown/openapi/main/openapi.json (200).
- Product FAQ, exact line: "Do you have an official SDK for my language? No, and that's deliberate." https://buttondown.com/features/api (200). Same page says no official MCP.
- Auth: https://docs.buttondown.com/api-authentication (200). `Authorization: Token …`. Keys at https://buttondown.com/keys and https://buttondown.com/settings#api.
- Test mode: https://docs.buttondown.com/test-mode (200). Redirects newsletter sends to the owner. Also an `X-Buttondown-Test-Mode` mention in search results; we used the dedicated test-mode page.
- Founder: Justin Duke. https://jmduke.com/ lists Twitter, GitHub https://github.com/jmduke, LinkedIn https://www.linkedin.com/in/justin-duke-4438a171/.
- Older official blog posts publish `justin@buttondown.email` (example: https://buttondown.com/blog/2018-12-02-a-belated-update). That is eight years old. Prefer X or GitHub unless he still uses it.

## What we must NOT claim

- We did not call api.buttondown.com.
- Do not invent an SDK bug. They do not ship one.
- Do not pitch MCP as a novelty. They already refused it in public.
- Do not treat test mode as a separate API host.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Justin Duke | Founder and CEO | https://jmduke.com/ (200) ; https://github.com/jmduke ; https://twitter.com/jmduke (listed on his site; twitter.com was not fetched here) | `justin@buttondown.email` on 2017-2018 official posts. Treat as stale until he replies. |

Also: https://twitter.com/buttondown and https://github.com/buttondown on the product footer.

## Technical hook (only verified)

They publish a spec and tell you to generate. The $5k is: ingest the spec, generate TS, run list/get/create against a test-mode key, hand them the suite. No published-client third surface.

## Outreach draft

Subject: your OpenAPI, no official client, one green suite

Justin,

https://buttondown.com/features/api says you will not maintain official SDKs. That is a clear choice.

Lockstep would take https://raw.githubusercontent.com/buttondown/openapi/main/openapi.json, generate a TypeScript client, and run the same subscriber list/get through HTTP. HTTP is the oracle.

I am not claiming a bug. I have not called your API.

If you mint a read-scoped key at https://buttondown.com/keys, I can show you the report. 30 minutes. $5k if you want it written.

## First step we offer

30-min review of the spec. Then a discounted audit that is really a kit proof, not an SDK-vs-SDK hunt.

## Access path

They create a labeled key at https://buttondown.com/keys with read-only on subscribers if that permission exists. They send the token. We send `Authorization: Token …`. Enable test mode if we create or send anything.

## Fit score

3. Fastest founder path on the list. No official client to run, so it is not the Harbor-shaped $5k.

## Messaging variant

C support burden. Every language rolls its own client. They already said they will not maintain those.
