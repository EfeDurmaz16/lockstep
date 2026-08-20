# Cloudflare Python path encoding

Source: [cloudflare-python#2718](https://github.com/cloudflare/cloudflare-python/issues/2718) (2026-05-10). Not added to the wild-drift 70.

## Hypothesis

`path_template` percent-encodes `/` inside `{model}`, so `ai.run("@cf/...")` hits `/ai/run/@cf%2F...` and the API returns 400.

## Method

Offline on `cloudflare==5.6.0` (no Cloudflare token):

```
path_template("/accounts/{account_id}/ai/run/{model}", account_id="abc", model="@cf/meta/llama")
```

## Result

Observed: `/accounts/abc/ai/run/@cf%2Fmeta%2Fllama`

A working HTTP path keeps the slash: `/accounts/abc/ai/run/@cf/meta/llama`.

## Classification

SDK request-path encoding. Reproduced without auth. Full HTTP vs SDK compare still needs a Cloudflare token.

Lockstep generated TypeScript used `encodeURIComponent`, which has the same slash encoding. Generator now keeps `/` in path parameters.

Do not count this as a new wild-drift row.
