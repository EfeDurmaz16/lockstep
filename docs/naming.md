# Naming

How an operation in your spec becomes `client.emails.send()` in TypeScript,
`client.emails.send()` in Python and `emails send` on the CLI. One planner
decides those names for all six targets: TypeScript, Python, Go, the CLI, MCP
and the docs anchors. Every emitter looks its names up there, and generation
stops when an emitter writes a name the plan does not hold. It is
deterministic: the same spec, the same `lockstep.yaml` and the same
`lockstep.lock` give the same names.

See what it decided, and why:

```sh
lockstep names            # every operation, its name, the rule that chose it
lockstep names --why      # plus the decision trace
lockstep names --fresh    # ignore lockstep.lock: what a new kit would get
lockstep names --json     # the same, machine readable
lockstep names --strict   # exit 1 if any emitted name is a fallback
```

```text
orders.items.add   POST /v1/orders/{id}/items  id.verb
    ts orders.items.add  python orders.items.add  go OrdersItems.Add  cli orders-items add  mcp harbor_orders_items_add  docs ordersItems.add
    why  resource: static path segments, in order
    why  method: operationId "addOrderItem" leads with the verb "add"
    alt  orders.items.create  (crud: the author's verb is more specific than the inferred one)
```

`lockstep names --json` prints the api, version and style, the summary (rule
counts and the fallback names `--strict` refuses) and, per operation, the key,
the operationId, the canonical name, and the name and path on each target.
With `--why` each operation also carries its rule and decision trace.

## The rules, in order of authority

| Rule | What it reads | Example |
| --- | --- | --- |
| `lockfile` | A name a kit already shipped, from `lockstep.lock`. It never moves until `lockstep upgrade`. | a kit that shipped `delete_` keeps `delete_` |
| `config` | `names.operations` in `lockstep.yaml`. | `sendEmail: mail.deliver` |
| `config.legacy` | The older `naming:` maps. Still honored. | `methods: { "GET /v1/customers/{id}": retrieve }` |
| `extension` | `x-lockstep-name` on the operation in the spec. | `x-lockstep-name: emails.send` |
| `owner-hint` | The names another generator's keys in the spec already give: `x-fern-sdk-group-name` with `x-fern-sdk-method-name`, or `x-speakeasy-group` with `x-speakeasy-name-override`. `hints: off` in `lockstep.yaml` stops reading them. A hint that cannot be a name is skipped, with an `info` row `hint.unusable`. | `x-speakeasy-group: emails` plus `x-speakeasy-name-override: send` is `emails.send` |
| `graphql.field` | A GraphQL field is already a name. | `issues.issueCreate` |
| `rpc.path` | A dotted route is the method name, casing and version included. | `/admin.users.setRegular` is `admin.users.setRegular` |
| `id.scope` | `scope/phrase` operationIds, when the scope is not where the path starts. | `pulls/list-review-comments` is `pulls.listReviewComments` |
| `path.verb` | A route that ends in a verb. | `POST /emails/{id}/cancel` is `emails.cancel` |
| `id.verb` | The verb the author led the operationId with. | `emails/send` is `emails.send`, `api-keys/remove` is `apiKeys.remove` |
| `summary.verb` | A strong verb at the start of the summary, when the operationId only restates the route. | "Send a message" is `messages.send` |
| `crud` | Method and path shape. | `GET /widgets/{id}` is `widgets.get` |
| `config.verbs` | Your house word for an inferred CRUD verb. | `delete: remove` |
| `collision` | Two operations in one resource want one name. The second gets a second word. | `PUT` beside `PATCH` is `replace` |

The collision ladder reaches for words that mean something first: `replace`
for a PUT, the author's whole phrase, the route's spelling, the path
parameter (`getByEmail`), the version (`listV2`), the leaf. When none of those
is free it falls back to `via <method>`, the whole route, the raw
operationId, and last a number. A name from those rungs is tagged
`collision.fallback`, counted under "fallback names", and fails `lockstep
names --strict`, as does an underscore escape (`delete_`) or a bare HTTP verb
the route does not end in. On the benchmark APIs no name reaches them.

### Details worth knowing

- **operationIds that restate the route are ignored.** `GetTreasuryTransactionEntries`
  and `get_files_id_versions_id` carry no verb a person chose.
- **A read verb on a collection is `list`.** `getTasksForSection` on
  `/sections/{id}/tasks` is `sections.listTasks`. On a singular leaf it stays
  `get`: `inboxes.getAgent`.
- **POST to an item is an update**, the way Stripe writes it. So is POST to a
  singular thing that also answers GET (`/customers/{id}/cash_balance`).
- **A verb and its object in one segment is an action.** `add_lines` is
  `invoices.addLines`. `test_clocks` and `login_links` are things.
- **A tenant prefix is implied.** When four routes in five start
  `/accounts/{id}/`, the account is the caller: `calls.list`, not
  `accounts.calls.list`.
- **Format suffixes name nothing.** `/Calls/{Sid}.json` is `/Calls/{Sid}`.
- **A compound keeps its humps.** `/productcatalog` with operationId
  `getProductCatalog` is `productCatalog`.

## Nesting

```yaml
names:
  nesting: nested   # default for a new kit
  maxDepth: 4
```

| | `flat` | `nested` (default) |
| --- | --- | --- |
| `GET /inboxes/{id}/threads` | `inboxes.listThreads` | `inboxes.threads.list` |
| `POST /inboxes/{id}/threads/{tid}/emails/{eid}/reply` | `inboxes.replyThreadEmail` | `inboxes.threads.emails.reply` |
| `GET /terminal/readers/{id}` | `terminalReaders.get` | `terminal.readers.get` |
| `POST /webhooks/{id}/signing-secret/rotate` | `webhooks.rotateSigningSecret` | `webhooks.rotateSigningSecret` |

**flat** cuts the chain at the first segment that is a real resource (an
operation lives on it, or a route addresses one of its items). Everything
after joins the method. Nothing lives on `/terminal`, so `terminal/readers`
is one resource.

**nested** follows the path. `maxDepth` bounds the chain: segments past it
join into the last one. A singular leaf that holds one operation folds into
its parent (`webhooks.rotateSigningSecret`); a plural leaf stays a resource
even with one operation, because a collection grows and a name that has to
move later is worse than a deep one now.

A new kit is nested. In nested mode the TypeScript and Python SDKs expose the
chain as accessors: `client.inboxes.threads.emails.reply(...)`. The flat
namespace property (`client.inboxesThreadsEmails`) is the same object and
stays. The flat spelling the kit would have had (`client.inboxes.replyThreadEmail`)
stays too, marked deprecated for one major: a deprecated method in TypeScript
and Python, and a deprecated CLI command that names the new one. Only a nested
name (a chain of two or more) that nobody wrote down keeps one, and the alias
is solved without the lock, so the first and the second generate write the
same kit. An alias that would take a member its class already holds (another
operation, a pager, or the accessor of a child namespace: Square's
`inventory.batchRetrieveChanges`) is left out, because the class cannot hold
both. When a flat spelling is the operation's own flat namespace and member,
the flat namespace property above already resolves it and no alias is written.

A kit that already has a `lockstep.lock` keeps the style its lock was written
in. A lock whose names are all one resource deep keeps the kit flat, so an
upgrade of Lockstep renames nothing. Set `names.nesting` to move such a kit.

## Overrides

In the spec, next to the operation:

```yaml
paths:
  /emails:
    post:
      operationId: createEmail
      x-lockstep-name: emails.send   # or just: send
```

In `lockstep.yaml`, keyed by operationId or `METHOD /path`:

```yaml
names:
  verbs:
    get: retrieve
    delete: remove
  operations:
    createEmail: emails.send
    "POST /emails/batch": { resource: batch, method: send }
```

`lockstep.yaml` wins over the spec, and the lockfile wins over both. A name a
kit has shipped is frozen: an override on a shipped operation shows in
`lockstep names` as the alternative, and takes effect with `lockstep upgrade`.
The pin holds when the operation's description, parameters or auth change;
only the method, path and operationId identify it.

An override that cannot be honored stops `generate` and `names` with the key
that carries it, instead of leaving a name unchanged:

- a `names:` key the engine does not know;
- a `names.operations` key that matches no operation (an HTTP method may be
  written in any case: `get /v1/orders/{id}` is `GET /v1/orders/{id}`), or two
  keys for one operation;
- two explicit names that ask for one member, or one that asks for a member
  `lockstep.lock` pins for another operation (rename one, or run `lockstep
  upgrade` to move the shipped one);
- a name the TypeScript SDK would have to rewrite: anything but letters and
  digits, or `constructor`. This applies to `x-lockstep-name` too.

## Casing per surface

| Surface | Spelling | `api-keys` + `rotate` |
| --- | --- | --- |
| TypeScript | camelCase members. No word is reserved in member position, so `delete` and `import` stay. | `apiKeys.rotate` |
| Python | snake_case. Keywords get the PEP 8 underscore: `import_`. | `api_keys.rotate` |
| CLI | resource then verb in kebab-case. The TypeScript spelling (`apiKeys rotate`) runs the same command, so a script written against an older kit keeps working. A kebab word that would shadow another command is not used. | `api-keys rotate` |
| MCP (classic tools in `mcp.ts`) | resource and verb as the TypeScript SDK spells them, joined by an underscore. A tool name is a contract with every agent prompt that mentions it, and there is no alias mechanism, so it is not respelled. | `apiKeys_rotate` |
| MCP server (`mcp-server.ts`) | the server name, the resource path and the verb in snake_case. | `acme_api_keys_rotate` |
| Go | a service per resource and an exported method, both from the TypeScript names (`docs/limitations.md` lists the two exceptions). | `APIKeys.Rotate` |

The lock pins one spelling per target for every operation, so a later
collision or a change to these rules does not move a name a kit shipped.

## Benchmark

`experiments/naming/` compares generated names with the names eight shipped
SDKs use. See `experiments/naming/RESULTS.md`.
