# ChartMogul

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

ChartMogul. Subscription analytics. Mid-size. Germany HQ.

- Site: https://chartmogul.com
- Dev hub: https://dev.chartmogul.com/docs/introduction (200)
- Client libraries: https://dev.chartmogul.com/docs/client-libraries/ (200)
- GitHub org: https://github.com/chartmogul (org email `support@chartmogul.com`)

## Why them

Official Node and Python clients we can run. A documented API key and a `GET /v1/ping` check. Mid-size. Published support email.

They fail Lockstep ingest today: no official OpenAPI URL returned 200. The audit would start by writing a thin spec for one resource.

Replaces incident.io on this list: incident.io has a public spec and no official REST client, and sandbox is Enterprise.

## Verified facts

- Official libraries listed: Ruby, Node.js, PHP, Go, Python. https://dev.chartmogul.com/docs/client-libraries/ (200). Same page: "drop us a note at support@chartmogul.com."
- npm `chartmogul-node` 3.12.3 (2026-07-21). Source: https://github.com/chartmogul/chartmogul-node. npm package name `chartmogul` is 404.
- PyPI `chartmogul` 4.10.0 (uploaded 2026-04-17).
- Auth: https://dev.chartmogul.com/docs/authentication/ (200). Base `https://api.chartmogul.com/`. Basic auth, API key as username. Keys: Profile → API Keys.
- Ping: `GET https://api.chartmogul.com/v1/ping` with `-u <KEY>:`.
- Docs note older libraries used Account Token + Secret Key. Current libraries take one API key. That is a migration note, not a live body bug.
- No official OpenAPI URL found on the pages we opened. Community YAML exists under api-evangelist. That is not ChartMogul's spec.

## What we must NOT claim

- We did not call `/v1/ping` or any other route.
- Do not treat Python 4.10.0 (April) vs Node 3.12.3 (July) as a field mismatch. Different numbers and dates only.
- Do not use the community OpenAPI as theirs.
- No public sandbox host was found.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| ChartMogul Support | Client-library inbox | https://dev.chartmogul.com/docs/client-libraries/ (200) ; https://github.com/chartmogul | `support@chartmogul.com` |

No named DX lead on the pages we opened. Jobs: https://chartmogul.com/jobs/ (from earlier GTM notes; not re-fetched this pass). Use the support address they printed on the libraries page.

## Technical hook (only verified)

Five official language repos. No first-party OpenAPI. First resource is `/v1/ping` then `GET /v1/account` or data sources, through HTTP, `chartmogul-node`, and `chartmogul` on PyPI.

## Outreach draft

Subject: ChartMogul HTTP vs chartmogul-node vs chartmogul on one ping

ChartMogul API,

You list official Node and Python clients and no OpenAPI file on https://dev.chartmogul.com/docs/client-libraries/.

Lockstep would run `GET /v1/ping` and one account/source read through live HTTP and both official clients. HTTP is the oracle.

I am not claiming a bug. I have not called your API.

If you mint a read-only key, I can send the report. 30 minutes to scope. $5k for the writeup. Part of that week is drafting a thin OpenAPI for the resource we test.

## First step we offer

30-min review. Then a key-backed proof on ping + one read. Discount the audit if they only want the ping.

## Access path

They add an API key under Profile → API Keys, read-only if available. They send the key. We use Basic auth with an empty password, as documented.

## Fit score

3. Official clients we can run. No official OpenAPI, so ingest is extra work. No sandbox host.

## Messaging variant

E regression. When they add a resource, five handwritten clients have to move. A ping-plus-one-resource suite is the first red build.
