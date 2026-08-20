# C. API change impact

## Claim

Given API v1 and v2, name the breaking changes and the surfaces they hit.

## Problem

A nullable email, a removed enum, a new required field. Docs say "non-breaking." Clients and scenarios disagree.

## Buyer

Whoever owns the OpenAPI PR. Platform engineer, SDK engineer.

## Alternatives

oasdiff, openapi-diff, Bump.sh, Spectral, Optic (research in flight). They diff specs. They do not name `sdk.py getCustomer`, `customers get`, or Harbor scenario `get-customer`.

## Score

Evidence 4. `lockstep diff` on Harbor 2026-08 → 2026-09: 3 breaking, 2 safe. Tested. Spec we wrote, not a customer PR.

Buyer 4. PR comments are a known workflow.

Fit 4. IR already has nullable, required, enums, paths, operation ids.

Moat 4. The hit list is the Lockstep IR plus generated surface names plus scenarios. oasdiff does not have that.

Pay 3. Unsold. Likely a CI add-on after an audit, not the first invoice.

## Measured Harbor v1 → v2

| Kind | Change | Surfaces |
| --- | --- | --- |
| breaking | Customer.email becomes nullable | sdk, cli, mcp, get-customer |
| breaking | Order.status loses cancelled | sdk, cli, list-orders, get-order |
| breaking | NewShipment.country required | sdk, cli, create-shipment |
| safe | Customer.note added | |
| safe | listShipments added | |

## Failure

Rename vs remove+add is still two events. This is a spec diff, not HTTP. If OpenAPI lies, impact lies.

## Keep

This is the evolve step. Do not sell it as oasdiff with extra adjectives.
