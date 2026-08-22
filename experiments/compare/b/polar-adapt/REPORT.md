# Polar B cell, adapt driver

Date 2026-08-22.

This file keeps both Polar published numbers. The first cell is not replaced.

Later the same day, Polar B cells on the spec-derived server print NOT COMPARABLE. The two 2/5 numbers below stay as harness history, not as Polar SDK scores.

## Walker (first cell)

2/5 completed, 24 wrong guesses.

Cause: B walked the object tree and ranked alias tokens. Polar 0.49.0 `customers.get` takes `{ id }`. The first positional call returned an HTTP error, so later shapes were skipped. The walker then tried portal and external cousins. The two finished tasks were missing and rate-limit.

That number is not a Polar SDK score. The harness never drove Polar.

## Adapt driver (re-run)

2/5 completed, 0 wrong guesses.

Cause: the driver resolved methods the way adapt does (declarations first, `mapOpsToExports` by path and verb) and invoked `customers.get`, `customers.list`, and `customers.create`. Those three tasks failed with Polar inbound validation (`SDKValidationError`, `ResponseValidationError`) against the polar-slice Customer (`id` and `email`). Missing and rate-limit still pass because they are HTTP error paths.

The score stayed 2/5. The reason changed. Polar's methods were reached. The remaining misses are the slice payload versus Polar's typed Customer, not a missing method.

## Guard

Adapt mapped the polar-slice operations. B bound those mapped methods. The cell is not a harness defect on method count.
