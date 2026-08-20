# Twilio async JSON still form-encoded

Source: [twilio-python#932](https://github.com/twilio/twilio-python/issues/932). Not added to the wild-drift 70.

## Hypothesis

Sync `TwilioHttpClient` sends `application/json` as JSON. Async `AsyncTwilioHttpClient` still puts the same dict in aiohttp `data`, so aiohttp form-encodes it.

## Method

Offline on `twilio==9.11.0` (no Twilio SID/TOKEN):

```
inspect.getsource(TwilioHttpClient.request)
inspect.getsource(AsyncTwilioHttpClient.request)
```

## Result

Sync: if `Content-Type` is `application/json` or `application/scim+json`, `kwargs["json"] = data`.

Async: always `"data": data`. No `kwargs["json"]`.

Header compare would miss this. Both sides send `Content-Type: application/json`. Body-as-object compare can also miss a flat object if the form string is parsed back into `{a:1}`.

`compare` now fails on `body encoding: expected json, observed form` before `jsonEqual`. Severity high. Python wire records httpx `request.content` (keeps the form string when it is not JSON) and optionally wraps aiohttp.

## Classification

SDK request-body encoding. Reproduced without auth. Live 400 vs 200 still needs Twilio credentials.

Do not count this as a new wild-drift row.
