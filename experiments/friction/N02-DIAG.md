# N02 diagnosis

Law: CAMPAIGN.md reviewer STEERING. One hour, four cases, before costing.

Date: 2026-08-23. Tree after `2c52ed6`. Repro: `node experiments/friction/n02-diag.mjs`.

## Verdict

**Case 3.** The reference server has a shortcut that returns `{ok: true}` for action-kind operations regardless of the declared success schema.

It is not a week of example synthesis. `shapeSuccess` already builds both bodies from the IR.

## The four cases

| Case | Meaning | This is it? |
| --- | --- | --- |
| 1 | Spec declares a response schema; server cannot synthesize it | No. Synthesis works when called |
| 2 | Spec declares nothing usable; client types a body anyway | No. IR `success` is a required object with those fields |
| 3 | Action POSTs hit a `{ok: true}` shortcut and skip the schema | **Yes** |
| 4 | Something else | No |

## Evidence

Grain `Checkout.start` and `ProductCatalog.addToCart` are `kind: action`. Both have object `success` schemas in the IR:

- `Checkout.start` required `id`, `user_id`, `status`, `created_at`
- `ProductCatalog.addToCart` required `cart`, `replayed` (`cart` is a nested object with six required fields)

`shapeSuccess(op.success)` on this tree returns those objects. Live POST on the reference server does not:

| Op | `shapeSuccess` | Wire |
| --- | --- | --- |
| Checkout.start | `{id, user_id, status, created_at}` | `{ok: true}` |
| ProductCatalog.addToCart | `{cart: {id, status, lineCount, itemCount, subtotalCents, currency}, replayed: true}` | `{productId, quantity, ok: true}` |

Code: `src/serve.ts` after the list/create/get/update/delete branches.

```
return send(op.successStatus || 200, { ...(record ?? {}), ...body, ok: true });
```

Create, get, and update already call `shapeSuccess(op.success, ...)`. Actions never reach that. After F3 those two Grain ops are `action` (they were not mashed `create`/`list`), so they fall into the shortcut. That is why D6 Grain check was green and F5/F6 Grain check is red.

Removing `ok: true` alone still echoes the request body. The fix is to send `shapeSuccess(op.success, ir.schemas, { overlay: body })` for the action fallback, the same helper create/get/update already use. Small. Not case 4.

## Fix

Landed. Action fallback calls `shapeSuccess` when the success schema is usable. `{ok: true}` remains only for `kind: "any"`. Overlay goes through `mergeCompatible`, so undeclared request-body keys are dropped.

Guard: `test/serve.test.ts` loops every `OperationKind` and asserts `specWireFindings` is empty. Grain `lockstep check` after the fix: PASS (0.07 min, `--config experiments/friction/scratch-grain/lockstep.yaml`).
