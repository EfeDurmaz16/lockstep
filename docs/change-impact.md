# Change impact

`lockstep diff` compares two OpenAPI documents through the IR.

It is a semantic spec diff with a surface hit list. It is not HTTP. If the spec lies, the impact report lies.

Predicted and observed are different evidence. A report with 73 predicted breaking changes and 0 gone is not a live break. `diff` exits 0. `diff --observe --base-url` exits 1 only when a predicted removal is gone on the wire.

## What it detects

| Category | Kind | Example |
| --- | --- | --- |
| nullable false → true | breaking | Customer.email |
| enum value removed | breaking | Order.status cancelled |
| required field added | breaking | NewShipment.country |
| operation removed | breaking | |
| path or method change | breaking | |
| type kind change | breaking | string → integer |
| field removed | breaking | |
| auth none → bearer | breaking | |
| field added (optional) | safe | Customer.note |
| operation added | safe | listShipments |
| enum value added | safe | |
| deprecated | warning | |
| success status change | warning | |

Rename vs delete+add is two events. We do not guess renames.

## Surfaces named

sdk.ts, sdk.py, the Go service method (`Orders.Get`), CLI `resource verb`, the MCP server's tool for the operation (listed under the TypeScript method name, not the tool name), docs path, skill pack, scenarios that call the operation.

## Harbor measurement

```text
pnpm lockstep diff --observe
```

From this repository, `lockstep.yaml` already names the Harbor pair.

3 predicted breaking, 2 safe. Country and cancelled fail against the v2 reference API. Email becoming nullable stays predicted.

Observed: missing `country` and `status: cancelled` fail against the v2 reference API. Email becoming nullable does not fail until a client validates the response. Tested in `test/impact.test.ts`.

`lockstep regenerate` compares generated surfaces after the spec change. Harbor v2 adds `listShipments`.
