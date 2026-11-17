# Omissions: what the spec says that the kit does not carry

Lockstep reads a spec twice. The parser builds the model from what it
understands. A second pass (`src/omissions.ts`) walks the same document and
names what the model does not carry. The second pass does not depend on the
parser reaching a construct, so a keyword the parser never looks at still gets
a row.

The rule: nothing is dropped in silence. Each row has a JSON pointer into the
spec, a stable construct name, a severity, and one sentence that says what the
kit does instead.

`lockstep inspect <spec>` prints the rows. `lockstep analyze <spec> --out ir.json`
writes the full list.

## Severities

| Severity | Meaning | Where it lives | Blocks `check`? |
| --- | --- | --- | --- |
| `operation` | A declared operation or path item is not in the kit | `ir.omitted` | yes, unless waived with `overlay.waiveOmissions` |
| `degraded` | The operation is in the kit, but part of what the spec says is not: a wider type, a credential that is not sent, an array style the transport does not write | `ir.degraded` | no |
| `info` | A value constraint or metadata no generated surface reads | `ir.degraded` | no |

For every spec, `declared operations = kept operations + operation rows that name a method`.
`scripts/parse-coverage.mjs` checks that count on any set of specs.

## Row shape

```ts
interface Omission {
  path: string;        // spec path, or the pointer when the row is outside `paths`
  method?: string;
  reason: string;
  pointer?: string;    // "#/paths/~1v1~1files/post/servers"
  construct?: string;  // "operation.servers"
  severity?: "operation" | "degraded" | "info";
  count?: number;      // set on an aggregated row; pointer names the first occurrence
}
```

`degraded` rows are one per occurrence unless the construct is aggregated.
Aggregated constructs write one row per document with a count, because a real
spec has thousands of them (Stripe has 7,048 value constraints).

## Operation rows (`ir.omitted`)

| Construct | When |
| --- | --- |
| `pathItem.invalid` | a path item is not an object |
| `operation.invalid` | an operation is not an object |
| `method.unsupported` | `head`, `options`, `trace` |
| `method.headBody` | a HEAD operation declares a body |
| `method.additionalOperation` | an OpenAPI 3.2 `additionalOperations` method such as PURGE |
| `response.successRange` | success is declared as `2XX` only |
| `requestBody.contentType` | the only request content type is not JSON, form or multipart |
| `requestBody.formShape` | a form or multipart body is not an object with named fields |
| `operation.getBody` | a GET requires a body. An optional GET body is dropped and the operation is kept (see below) |
| `operation.unaddressable` | two operations send the same request and nothing on the wire tells them apart |
| `ref.remote`, `ref.file`, `ref.unresolved` | a path item is a `$ref` that was not resolved |

## Degraded rows written by the parser

| Construct | When | What the kit does |
| --- | --- | --- |
| `operation.getBody` | a GET declares an optional body with fields | keeps the operation, sends no body |
| `auth.unusable` | a security alternative names a scheme that is not declared, or one the kit cannot send | drops that alternative. If none is left, the operation uses the API default and the row says which |
| `auth.scopes` | scopes are not an array of strings | reads the strings that are there |
| `parameter.in` | Swagger 2 `formData` fields beside a `body` parameter | sends the body only |

## Degraded and info rows written by the scan

The table in `src/omissions.ts` (`UNMODELED`) is the source of truth. A test
(`test/omissions.test.ts`) holds a fixture with one of each and asserts exactly
one row per construct.

| Construct | Severity | Aggregated |
| --- | --- | --- |
| `schema.prefixItems` | degraded | |
| `schema.patternProperties` | degraded | |
| `schema.additionalPropertiesType` | degraded | yes |
| `schema.numericEnum` | degraded | yes |
| `schema.not`, `schema.conditional`, `schema.dependent`, `schema.propertyNames`, `schema.contains`, `schema.unevaluated`, `schema.dynamicRef` | degraded | |
| `schema.refSiblings` | degraded | |
| `schema.constraints` (pattern, min and max keywords) | info | yes |
| `schema.integerFormat` | info | yes |
| `schema.readWriteOnly` | info | yes |
| `schema.xml` | info | yes |
| `ref.remote`, `ref.file`, `ref.unresolved` | degraded | |
| `parameter.in`, `parameter.unnamed`, `parameter.content` | degraded | |
| `parameter.style` (deepObject, label, matrix, exploded objects) | degraded | |
| `parameter.arrayFormat` (csv, ssv, tsv, pipes, `explode: false`) | degraded | |
| `operation.servers` | degraded | |
| `servers.variables` | degraded | |
| `servers.alternates` | info | yes |
| `operation.callbacks` | info | yes |
| `requestBody.alternateContent` | info | yes |
| `response.alternateSuccess`, `response.headers`, `response.links` | info | yes |
| `media.itemSchema` (outside `text/event-stream`) | degraded | |
| `media.encoding` | info | yes |

Not reported: `x-` extensions, examples, defaults, titles and external docs.
They describe the API and do not change what goes on the wire.

## What changed in how specs are read

- **GET with a body.** `fetch` refuses a body on GET, so no transport can send
  one. An empty optional body is ignored. An optional body with fields is
  dropped and named. Only a required body with fields omits the operation.
- **Security.** Parsing never throws on a `security` block. See `auth.unusable`.
- **Constants in the path string.** `/v1/messages?beta=true` is the route
  `/v1/messages` plus the wire constant `beta=true`, sent by every surface and
  never passed by the caller. When another operation has the same method and
  path without the constant, the one with it is a variant: its name gets the
  suffix (`messages.createBeta`) and `operation.variant` names the base.
- **Swagger 2.** `in: formData` parameters become one body: multipart when a
  field is `type: file` or the operation only consumes multipart, urlencoded
  otherwise. `x-nullable` is read. Array parameters keep `items`, and
  `collectionFormat` is recorded as `param.arrayFormat` (Swagger 2 defaults to csv).
- **OpenAPI 3.1 and 3.2.** `type: [integer, string]` is a union.
  `prefixItems` is an array of every positional type. `patternProperties`
  makes an object open. `contentMediaType` and `contentEncoding` map to the
  `binary` and `byte` formats. `nullable` beside `$ref` is read. SSE
  `itemSchema` types the stream's items.
- **Remote `$ref`.** Parsing is offline. `--fetch-refs` reads remote documents
  first and the parser inlines them. Without the flag each remote `$ref` is a
  row. A prefix mapped by `overlay.refs` is never fetched. The policy holds on
  every redirect hop, which is followed by hand (at most 5): https, or plain
  http to a loopback name the spec itself wrote; no credentials in the URL; a
  host that resolves to a private, loopback, link-local or CGNAT address is
  refused. At most 32 documents, each read as a stream and abandoned past
  16 MiB. A redirected document's relative refs resolve against the URL it was
  served from. Not covered: a host that answers DNS with a public address at
  the check and a private one at the request (rebinding).
- **Multi-file specs.** A `$ref` to another file in a schema position is
  hoisted once into `components.schemas` (`definitions` for Swagger 2) under
  its pointer tail or file stem, and every use becomes a local ref, so shared
  schemas stay shared and keep a name. Any other `$ref` (a path item, a
  parameter, a response) is inlined. A ref outside the spec folder, to a
  missing target, or past a budget of 5,000,000 copied nodes stays a
  `ref.file` row.
