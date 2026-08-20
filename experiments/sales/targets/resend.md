# Resend

Checked: 2026-08-20. HTTP and registries only. No email sent. No invented field bugs.

## Company

Resend. Email API for developers. YC. Founders Zeno Rocha and Bu Kinoshita.

- Site: https://resend.com
- Docs: https://resend.com/docs/sdks (200)
- OpenAPI repo: https://github.com/resend/resend-openapi
- Careers: https://resend.com/careers (200)
- YC: https://www.ycombinator.com/companies/resend (200)

## Why them

Official OpenAPI. Official Node and Python we can run. Many other official languages from the same spec. They can mint an API key in the dashboard. Test recipient addresses exist so a key does not have to hit real inboxes.

Better first-sale target than Clerk or WorkOS: smaller DX org, founders still public, they did not already build a full generator story.

## Verified facts

- OpenAPI 3.0.3, title Resend, version 1.5.0, 47 paths: https://resend.com/openapi.json (200). YAML: https://resend.com/openapi.yaml (200).
- Official SDK index: https://resend.com/docs/sdks (200). Lists Node, PHP, Laravel, Python, Ruby, Go, Java, Rust, .NET, plus a chat SDK. Community Elixir/Dart marked separately.
- npm `resend` 6.20.0 (2026-08-13).
- PyPI `resend` 2.37.0 (uploaded 2026-08-18).
- API key docs: https://resend.com/docs/create-an-api-key (200). Header `Authorization: Bearer re_...`.
- Test emails (not a separate API host): https://resend.com/docs/dashboard/emails/send-test-emails (200). Addresses include `delivered@resend.dev`, `bounced@resend.dev`, `complained@resend.dev`, `suppressed@resend.dev`.
- Open issues on official clients today were Dependabot dashboards only: https://github.com/resend/resend-node/issues/3 and https://github.com/resend/resend-python/issues/32. No public field-mismatch issue found.

## What we must NOT claim

- We did not send mail. No API key was used.
- Do not claim Node 6.20.0 and Python 2.37.0 disagree. Different version numbers.
- Do not invent a sandbox host. There is no `sandbox.resend.com` in the pages we opened.
- Test addresses count against sending quota per their docs.

## Buyer / engineering contact

| Name | Role | Public URL | Email |
| --- | --- | --- | --- |
| Zeno Rocha | Founder and CEO | https://github.com/zenorocha ; https://www.linkedin.com/in/zenorocha ; https://www.ycombinator.com/companies/resend | `zeno@resend.com` published on the YC company page |
| Bu Kinoshita | Co-founder and CTO | https://github.com/BuKinoshita ; YC page above | none found |

This environment could not fetch twitter.com. YC and GitHub are the verified paths.

## Technical hook (only verified)

Nine official language repos sit on one OpenAPI file. Lockstep can run Node and Python against the same send/list call. The honest first resource is a test send to `delivered@resend.dev` plus a GET of that email, if the spec exposes it.

## Outreach draft

Subject: Resend HTTP vs official Node vs official Python on one send

Zeno / Bu,

You publish OpenAPI and a long official SDK list. Lockstep runs one send through live HTTP, `resend` on npm, and `resend` on PyPI. HTTP is the oracle.

I would use a key you mint and `delivered@resend.dev` so nothing hits a real inbox.

I am not claiming a bug. I have not called your API. If the three surfaces agree, you get a green report. If one client drops a field, you get the trace.

30 minutes. $5k for the written audit if you want it.

## First step we offer

30-min review of OpenAPI vs Node vs Python. Sandbox proof = one test send with their key.

## Access path

They create an API key at https://resend.com/docs/create-an-api-key (dashboard API keys page). Sending-only permission if they have it. They send `re_...`. We only send to `*@resend.dev` test addresses.

## Fit score

4. Official clients we can run. OpenAPI parses. Founder email is public. No isolated sandbox host, so Polar still ranks higher.

## Messaging variant

A correctness. Many official clients from one spec. Prove they still agree on one send.
