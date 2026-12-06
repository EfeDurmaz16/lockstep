# Fix-plan fixtures (PR 10 stage F)

Hand-written clients for the synthetic Harbor API (examples/harbor/openapi.yaml), made up for tests. Each one has
the same two planted drifts, so the generated tests have something to fail on:

- `shipments.create` sends PUT /v1/shipments where the spec declares POST (a verb drift: call tests).
- `orders` has no method for GET or POST /v1/orders/{id}/items (an endpoint missing in the SDK: presence tests).

The line with `PLANT` is the one the cell tests revert; the `REVERT` comment names the method they add back.
`harbor-fixed-host` has no base URL option at all: no test can reach it, so its plan is a wire repro.
