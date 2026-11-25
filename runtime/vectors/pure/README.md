# Pure cases

Each file is a JSON array of `PureCase` values (`src/vectors/types.ts`): `{ id, kind, input, expect }`.
No socket is involved. Every runtime runs every case through its own entry point.

## webhook (webhook.json, 12 cases)

`input`: `scheme` (`standard-webhooks` or `hmac-sha256`), `secret`, `headers` (lower-case names),
`body` (the raw text that was signed), `nowS` (the clock to use, Unix seconds), `toleranceS`
(from `contract.webhooks.toleranceS`).

- `standard-webhooks`: the secret is `whsec_` plus the base64 key. The signed content is
  `<webhook-id>.<webhook-timestamp>.<body>`. `webhook-signature` holds one or more space-separated
  `v1,<base64 HMAC-SHA256>` entries; any one match is enough. Other versions (`v1a`) never match.
- `hmac-sha256`: `signatureHeader` holds the lower-case hex HMAC-SHA256 of `signedContent`
  (`{timestamp}.{body}`, the timestamp read from `timestampHeader`), keyed by the secret as UTF-8.

`expect`: `{ valid: true }` or `{ valid: false, reason }` with `reason` one of `signature`,
`timestamp` (more than `toleranceS` away from `nowS`, in either direction) or `missing-header`.
The timestamp check comes before the signature check.

## redact (redact.json, 10 cases)

`input` holds exactly one of `headers`, `url`, `body`, or `message` plus `secret`. `credentialHeaders`
lists header names the kit's own auth schemes use (redacted like the contract list).
Patterns come from `contract.redact`, matched against the lower-cased name.

`expect`: `redacted` (header names as given, query names, or dotted body key paths whose values must
be replaced), `kept` (name or dotted path to the value that must be unchanged), `excludes` (text that
must not appear anywhere in the output), `includes` (text that must still appear). The replacement
text itself is the runtime's choice.

## query (query.json, 14 cases)

`input.params`: `{ name, value, style?, explode?, nullable? }` in send order. Defaults: style `form`,
explode `true`. `expect.pairs`: the decoded `[name, value]` pairs in order. A `null` value is not sent
unless `nullable` is true, in which case it is sent as an empty value. `0` and `false` are sent.
An empty array sends nothing.

## backoff (backoff.json, 6 cases)

`input`: `attempt` (0 for the first retry), `headers` (lower-case response headers), `nowMs` for an
HTTP-date `retry-after`. `expect`: `{ minMs, maxMs }`, inclusive, from `contract.retry`:
`retry-after-ms` first, then `retry-after` (seconds or HTTP date), both capped at `retryAfterCapMs`,
else `min(initialDelayMs * 2^attempt, maxDelayMs) * (1 - random * jitter)`.

## path (path.json, 8 cases)

`input`: `template` and `values`. Each value is percent-encoded as one path segment (upper-case hex).
`expect`: `{ path }`, or `{ error: "validation" }` when the value is `""`, `"."` or `".."`; no request
may be built from a refused value.
