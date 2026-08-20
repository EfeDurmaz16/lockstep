# Outreach drafts

Do not send these until a human sends them. No mass mail. No invented bugs.

Targets and evidence: [TARGETS.md](TARGETS.md).

First ask is a sandbox token, not $5k on the first line. List price stays $5k.

## Polar · variant A · send first

To: support@polar.sh  
Subject: Polar sandbox HTTP vs @polar-sh/sdk@next vs polar-sdk

Birk / François,

Lockstep compares one API call through live HTTP and each official client. HTTP is the oracle.

I would start with `customers.getStateExternal` on https://sandbox-api.polar.sh using a sandbox OAT you create. Same call through `@polar-sh/sdk@next` and `polar-sdk`.

I am not claiming a field bug. I have not called your API. The public facts I can point at today are the 404s on `api.polar.sh/openapi.json` and the docs vs npm `latest` / `@next` split.

30 minutes. If you want a written report after a sandbox token, that is a $5k audit.

## Customer.io · variant B

To: win@customer.io  
Subject: Track workspace HTTP vs customerio-node vs customerio

Customer.io API team,

Lockstep runs the same identify/get through live HTTP and each official client. HTTP is the oracle.

I would use a throwaway workspace, not production. Docs already say a workspace can act as a sandbox.

I am not claiming a field bug. I have not called your API. The public fact I can show today is that https://docs.customer.io/ai/use-docs-with-ai/ says OpenAPI 3.0 and the downloaded Track file is 3.1.0.

If you mint a Track Site ID + API key on a test workspace, I can return a short report. $5k audit. 30 minutes to decide if that is worth it.

## Resend · variant A

To: zeno@resend.com  
Subject: Resend HTTP vs official Node vs official Python on one send

Zeno / Bu,

You publish OpenAPI and a long official SDK list. Lockstep runs one send through live HTTP, `resend` on npm, and `resend` on PyPI. HTTP is the oracle.

I would use a key you mint and `delivered@resend.dev` so nothing hits a real inbox.

I am not claiming a bug. I have not called your API. If the three surfaces agree, you get a green report. If one client drops a field, you get the trace.

30 minutes. $5k for the written audit if you want it.

## Loops · variant C

To: dan@loops.so  
Subject: Loops OpenAPI vs official JS on one contact call

Dan,

You publish OpenAPI and an official JS client. There is no official Python client on https://loops.so/docs/api-reference/intro.

Lockstep would run one contact create/get through live HTTP and the `loops` npm package. HTTP is the oracle.

I am not claiming a bug. I have not called your API. If you mint a key in Settings → API, I can send a short report. 30 minutes to scope. $5k if you want the writeup.
