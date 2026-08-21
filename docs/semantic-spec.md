# Semantic spec

Closed roles and the naming policy from the S1 train split. The generator is deterministic. A model may draft a `lockstep.yaml` naming overlay. The generator reads only the frozen file.

## Roles

Derived from train pairs. A role with fewer than about thirty train examples is thin and is not a new rule.

| Role | Train pairs | Signal |
| --- | --- | --- |
| list | 1217 | GET on a collection. Human leaf is `list`. |
| get | 840 | GET on an item. Human leaf is `get` or Slack `info`. Not `retrieve` (that leaf is held-out Stripe). |
| create | 706 | POST on a collection. Handwritten and Polar leaves are `create`. Cloudflare `post` is a Stainless HTTP verb and is not copied. |
| update | 666 | PUT or PATCH. Human leaf is `update`. |
| delete | 577 | DELETE. Human leaf is `delete` or `remove`. |
| action | 734 | POST on an item, or a trailing verb segment, or a dotted RPC leaf that is not CRUD. |

Thin leftovers (`search`, `add`) stay as `action`. They do not get their own method rule.

`classify(op)` returns `{ role, entity, parent?, action?, confidence, residual }`. Residual is every operation whose role is `action`.

## Naming

`resource` is the camel-joined parent plus entity, skipping version and noise segments. `method` is the role leaf above, or the trailing verb for `action`.

Dotted RPC paths (`/admin.apps.approve`) take the last segment as the method and the rest as the resource.

Raw `operationId` stays on the operation and in the generated doc comment. It is not the public method name.

## Overlay

```yaml
naming:
  resources:
    customers: customers
  methods:
    "GET /v1/customers/{id}": retrieve
  errors:
    NotFoundError: ResourceNotFound
```

Names are the customer's to own.

## Errors

Status codes seen in train map to branchable types on top of `ApiError`:

| Status | Type |
| --- | --- |
| 401, 403 | AuthenticationError |
| 400, 422 | BadRequestError |
| 404 | NotFoundError |
| 409 | ConflictError |
| 429 | RateLimitError |

Each type is produced from a real HTTP status against a reference server.

## Metrics

Held-out MN is three numbers. The handwritten one is the headline. The blend is last because S3 refused Cloudflare `post`/`put` leaves, so matching Stainless names is not the goal.

| Slice | Agree | Note |
| --- | --- | --- |
| handwritten (Stripe test) | 107/549 (19.5%) | headline |
| stainless (OpenAI test) | 16/288 (5.6%) | another generator |
| speakeasy (Vercel test) | 0/19 | another generator |
| other test vendors | 0/1595 | mostly Kiota and similar |
| blended held-out | 123/2451 (5.0%) | demoted |

Held-out MNR is 1468/2451 (59.9%). Overall MN including train is 342/9801 (3.5%). Slack train is 124/173; do not treat train as a claim.
