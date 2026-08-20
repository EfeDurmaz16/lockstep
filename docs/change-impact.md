# Change impact

`lockstep diff` compares two OpenAPI documents through the IR.

It is a semantic spec diff with a surface hit list. It is not HTTP. If the spec lies, the impact report lies.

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

sdk.ts, sdk.py, sdk.go, CLI `resource verb`, MCP tool, docs path, skill pack, scenarios that call the operation.

## Harbor measurement

```text
node dist/src/cli.js diff \
  examples/harbor/openapi.yaml \
  examples/harbor/openapi-v2.yaml \
  --scenarios examples/harbor/scenarios/harbor.yaml
```

3 breaking, 2 safe. Predicted by default.

```text
node dist/src/cli.js diff \
  examples/harbor/openapi.yaml \
  examples/harbor/openapi-v2.yaml \
  --observe
```

Observed: missing `country` and `status: cancelled` fail against the v2 reference API. Email becoming nullable does not fail until a client validates the response. Tested in `test/impact.test.ts`.

`lockstep regenerate` compares generated surfaces after the spec change. Harbor v2 adds `listShipments`.
