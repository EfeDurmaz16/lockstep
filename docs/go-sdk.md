# The generated Go SDK

This page describes what `lockstep generate` writes for Go, and why it is shaped that way.

## Layout

```text
go/
  go.mod              module <goModule>, go 1.24
  doc.go              the package doc
  client.go           Client, NewClient, WithOptions, Err, Do
  option.go           Option and every With* option, aliases of the runtime types
  errors.go           error kinds, one predicate per kind, KindOf, error code constants
  <service>.go        one service per resource; each method is one runtime call
  models_<group>.go   structs, enums and unions
  hooks.go            your hooks; written once, never overwritten
  internal/runtime/   the runtime, vendored byte for byte from Lockstep's runtime/go/internal/runtime
    constants.go      the kit's own values: `var KitConstants = Constants{...}`
  otel/               the OpenTelemetry bridge, its own module, only with sdk.otel: true
  lockstep_*_test.go  per-method tests and mechanics tests on a loopback server
```

The runtime is standard library only. It does the work: auth, retries, timeouts, redirects, decode, pagination, streams, uploads, errors, logging, hooks and the tracer interface. Every kit vendors the same package; only `constants.go` differs per kit. `.lockstep/runtime.json` records the runtime version and the sha256 of every vendored file.

Each method holds one operation descriptor (`var op<Name> = &runtime.Operation{...}`) and one call into the runtime. `generate --gate=fast` checks the module with `gofmt -l`, `go vet` and `go build`; `--gate=full` also runs `go test`. The default `generate` runs no Go toolchain.

## Client and options

```go
client := harbor.NewClient(harbor.WithAPIKey(key))
if err := client.Err(); err != nil {
	return err
}
customer, err := client.Customers.Get(ctx, "cus_123")
```

`NewClient` returns one value. A construction error (a missing credential when the API requires one) is kept on the client: `client.Err()` returns it, and so does every call.

Options: `WithBaseURL`, `WithHTTPClient`, `WithAPIKey`, `WithAPIKeyFunc`, `WithCredential(scheme, value)`, `WithHeader`, `WithoutHeader`, `WithQuery`, `WithMaxRetries`, `WithTimeout`, `WithIdempotencyKey`, `WithResponseInto`, `WithRequestIDInto`, `WithLogger`, `WithHooks`, `WithTracer`, `WithPageToken`. Each works on the client and per call. `client.WithOptions(...)` returns a copy.

Every method takes `context.Context` first. A list method has a pager beside it that returns `iter.Seq2[Item, error]` and sends nothing until it is ranged over.

## Types

Response structs keep every member the struct does not declare in `ExtraFields map[string]json.RawMessage`, and write them back when encoded, so a field the API adds later is not lost. An optional nullable input is `Opt[T]` with `Some(v)` and `Null[T]()`, which tells absent, null and a value apart. Enums are named string types with typed constants and a `Values()` function. Unions wrap `runtime.RawUnion` with `As<Variant>()` accessors.

## Errors

One `*APIError` carries `Kind`, `StatusCode`, `Code`, `Message`, `RequestID`, `DocURL`, `Retryable`, `RetryAfter`, `Body` and `Header`; `*MissingCredentialError` is the one other type. Test an error with the predicates in `runtime/contract.json`: `IsBadRequest`, `IsUnauthorized`, `IsForbidden`, `IsNotFound`, `IsConflict`, `IsUnprocessable`, `IsRateLimited`, `IsServerError`, `IsAPIError`, `IsConnectionError`, `IsTimeout`, `IsAborted`, `IsRedirectRefused`, `IsMissingCredential`, `IsDecodeError`, `IsValidationError`, `IsStreamError`, or with `KindOf`. An attempt timeout also matches `errors.Is(err, context.DeadlineExceeded)`. `Error()`, `GoString()` and `LogValue()` never print a sent credential.

## Retries and idempotency

The same contract as TypeScript and Python ([typescript-sdk.md](typescript-sdk.md)): two retries with backoff from 500 ms to 8 s, 25 percent jitter, `Retry-After` honored up to 60 s, a 60 s attempt timeout, and a client-wide retry budget.

The Go SDK no longer makes an idempotency key by default. It sends the caller's key (`WithIdempotencyKey`) and makes one only with `idempotency.mint: when-declared` in `lockstep.yaml`, for operations that declare the header.

## Webhooks

The runtime has `VerifyWebhook` (Standard Webhooks) and `VerifyHMACWebhook`, both constant time; the root package exposes `VerifyWebhook` when the spec declares webhooks.

## Limits

- A typed method cannot return a body whose content type the spec does not declare; a stream event that is not JSON cannot fill an event struct.
- go/README.md and example tests are not written yet.
