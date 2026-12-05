/**
 * The README a buyer opens first for the Go module. It is kept for PR 9
 * (design-pr6 6.7): the package comment, the runtime tests and the Example
 * functions this file also wrote went with the legacy Go emitter, to
 * src/emit/go (doc.go, the emitted tests) and runtime/go/internal/runtime
 * (the runtime's own tests). Nothing calls goReadme until PR 9 wires it to the
 * native pack (LanguagePack.example and goApiMd).
 */

import type { ApiIR, Operation, Schema } from "../ir.js";
import { operationsOf } from "../ir.js";
import { goString } from "../codegen/writers/go.js";
import type { GoKitPlan, GoOperationPlan } from "../emit/go/harness-plan.js";

/** The struct fields the README's example output reads. */
export interface GoReadmeModels {
  structFields(typeText: string): readonly { readonly wire: string; readonly name: string; readonly required: boolean; readonly nullable: boolean; readonly type: { readonly kind: string } }[] | undefined;
}

/** What the README says about the product. */
export interface GoReadmeContext {
  readonly product: string;
}

const SAMPLE_DEPTH = 6;

/** A deterministic sample of a schema, for stub responses and expected output. */
export function goSample(schema: Schema, api: ApiIR, depth = 0, seen: Set<string> = new Set()): unknown {
  if (schema.kind === "ref") {
    const target = api.schemas[schema.name];
    if (!target || seen.has(schema.name) || depth > SAMPLE_DEPTH) return null;
    return goSample(target, api, depth + 1, new Set([...seen, schema.name]));
  }
  if (schema.kind === "string") return schema.enum?.[0] ?? "example";
  if (schema.kind === "integer" || schema.kind === "number") return 1;
  if (schema.kind === "boolean") return true;
  if (schema.kind === "array") return depth > SAMPLE_DEPTH ? [] : [goSample(schema.items, api, depth + 1, seen)];
  if (schema.kind === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(schema.properties)) {
      const value = goSample(prop, api, depth + 1, seen);
      if (value !== null || schema.required.includes(key)) out[key] = value;
    }
    return out;
  }
  if (schema.kind === "union") {
    const first = schema.variants.find((variant) => !(variant.kind === "object" && !Object.keys(variant.properties).length));
    return first ? goSample(first, api, depth + 1, seen) : {};
  }
  return {};
}

function resolve(schema: Schema, api: ApiIR): Schema {
  let current = schema;
  for (let i = 0; i < 16 && current.kind === "ref"; i += 1) {
    const next = api.schemas[current.name];
    if (!next) return { kind: "any" };
    current = next;
  }
  return current;
}

interface ExamplePick {
  plan: GoOperationPlan;
  op: Operation;
  call: string;
  print: string;
  output: string;
  response: unknown;
  emptyPage?: unknown;
  pagerParam?: string;
}

/** The value a stub returns and the line an example prints from it. */
function printable(plan: GoOperationPlan, op: Operation, api: ApiIR, models: GoReadmeModels): { print: string; output: string } | undefined {
  const sample = goSample(op.success, api);
  const resolved = resolve(op.success, api);
  if (plan.result.kind === "value" && resolved.kind === "array" && Array.isArray(sample)) {
    return { print: "len(out)", output: String(sample.length) };
  }
  if (plan.result.kind !== "pointer" || resolved.kind !== "object" || !sample || typeof sample !== "object") return undefined;
  const fields = models.structFields(plan.result.type) ?? [];
  const record = sample as Record<string, unknown>;
  for (const field of fields) {
    if (!field.required || field.nullable) continue;
    const value = record[field.wire];
    if (field.type.kind === "scalar" || field.type.kind === "enum") {
      if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
        return { print: `out.${field.name}`, output: String(value) };
      }
    }
  }
  for (const field of fields) {
    if (!field.required || field.nullable || field.type.kind !== "slice") continue;
    const value = record[field.wire];
    if (Array.isArray(value)) return { print: `len(out.${field.name})`, output: String(value.length) };
  }
  return undefined;
}

function argsFor(plan: GoOperationPlan): string | undefined {
  if (plan.body || plan.params?.byValue) return undefined;
  if (plan.pathArgs.some((arg) => arg.scalar !== "string")) return undefined;
  return ["ctx", ...plan.pathArgs.map(() => goString("example-id")), ...(plan.params ? ["nil"] : [])].join(", ");
}

function pickExamples(api: ApiIR, plan: GoKitPlan, models: GoReadmeModels): ExamplePick[] {
  const ops = operationsOf(api);
  const picks: ExamplePick[] = [];
  const seenServices = new Set<string>();
  for (const row of plan.operations) {
    if (seenServices.has(row.service)) continue;
    const op = ops[row.index]!;
    if (op.method !== "get" || row.result.kind === "stream" || row.result.kind === "download" || row.result.kind === "none") continue;
    const args = argsFor(row);
    if (!args) continue;
    const shown = printable(row, op, api, models);
    if (!shown) continue;
    seenServices.add(row.service);
    picks.push({ plan: row, op, call: `client.${row.service}.${row.method}(${args})`, ...shown, response: goSample(op.success, api) });
  }
  return picks;
}

function pickPager(api: ApiIR, plan: GoKitPlan): ExamplePick | undefined {
  const ops = operationsOf(api);
  for (const row of plan.operations) {
    if (!row.pager || row.params?.byValue || row.pathArgs.length) continue;
    const op = ops[row.index]!;
    const page = goSample(op.success, api);
    const path = (op.pagination?.itemsPath ?? "$").replace(/^\$\.?/, "").split(".").filter(Boolean);
    const empty = structuredClone(page) as unknown;
    let holder: unknown = empty;
    for (const [index, part] of path.entries()) {
      if (!holder || typeof holder !== "object") return undefined;
      const record = holder as Record<string, unknown>;
      if (index === path.length - 1) record[part] = [];
      else holder = record[part];
    }
    if (!path.length && !Array.isArray(page)) return undefined;
    let rows: unknown = page;
    for (const part of path) rows = rows && typeof rows === "object" ? (rows as Record<string, unknown>)[part] : undefined;
    if (!Array.isArray(rows)) return undefined;
    return {
      plan: row,
      op,
      call: `client.${row.service}.${row.pager}(ctx${row.params ? ", nil" : ""})`,
      print: "count",
      output: String(rows.length),
      response: page,
      emptyPage: path.length ? empty : [],
      pagerParam: op.pagination?.param,
    };
  }
  return undefined;
}

/** The go/README.md text of a Go kit. */
export function goReadme(api: ApiIR, plan: GoKitPlan, ctx: GoReadmeContext, models: GoReadmeModels): string {
  const pkg = plan.pkg;
  const picks = pickExamples(api, plan, models);
  const pager = pickPager(api, plan);
  const first = picks[0];
  const quickstart = first
    ? `out, err := ${first.call}\nif err != nil {\n\tlog.Fatal(err)\n}\nfmt.Println(${first.print})`
    : `_ = client`;
  const rows = plan.operations.map((row) => `| \`${row.route}\` | \`client.${row.service}.${row.method}\`${row.pager ? `, \`${row.pager}\`` : ""} |`);
  const placeholder = plan.module.startsWith("example.com/");
  return `# ${ctx.product} Go SDK

Generated by Lockstep from the ${ctx.product} API description (version ${api.version}). Standard library only. Go ${plan.floor} or newer.

## Install

\`\`\`sh
go get ${plan.module}
\`\`\`
${placeholder ? `
The module path \`${plan.module}\` is a placeholder. Set \`publish.repository\` in \`lockstep.yaml\` to the repository that will host this SDK and regenerate; the module path becomes \`<repository>/go\`.
` : ""}
## Quickstart

\`\`\`go
package main

import (
	"context"
	"fmt"
	"log"

	"${plan.module}"
)

func main() {
	client := ${pkg}.NewClient() // reads ${plan.tokenEnv} and ${plan.baseUrlEnv}
	ctx := context.Background()
	${quickstart.split("\n").join("\n\t")}
}
\`\`\`

## Configuration

| Option | Effect |
| --- | --- |
| \`WithAPIKey(key)\` | Credential for the declared security schemes. Wins over \`${plan.tokenEnv}\`. |
| \`WithCredential(scheme, value)\` | Credential for one named scheme, for operations that need two. |
| \`WithBaseURL(url)\` | Another server. Wins over \`${plan.baseUrlEnv}\`. Default \`${api.baseUrl}\`. |
| \`WithHTTPClient(doer)\` | Any \`Do(*http.Request)\`: proxies, mTLS, tracing, a test server. |
| \`WithHeader(name, value)\`, \`WithQuery(name, value)\` | Extra header or query parameter. |
| \`WithMaxRetries(n)\`, \`WithTimeout(d)\` | Retry budget and per-attempt timeout (default 2 and 60s). For a stream or a download the timeout bounds the wait for headers; the context bounds the body. |
| \`WithIdempotencyKey(key)\` | Key for one write, which also lets the client retry it. Pass it to the call: \`NewClient\` ignores it, because one key on every write makes each a replay of the first. |
| \`WithResponseInto(&res)\` | The final \`*http.Response\`, for headers. |
| \`WithAPIKeyFunc(fn)\` | Asks \`fn\` for the credential before every attempt, for rotated or refreshed tokens. |
| \`WithLogger(logger)\` | One \`log/slog\` debug record per attempt: method, route, status, attempt, duration, request ID. Never header or query values. |

Every option works in \`NewClient\` and on a single call, except \`WithIdempotencyKey\`, which only a single call takes.

## Request fields

Required fields are values. Optional fields are pointers (\`${pkg}.Ptr(int64(20))\`) or slices; leave them nil to omit them. A field that is optional and nullable is a \`${pkg}.Opt[T]\`, so "leave it" and "clear it" stay different requests: \`${pkg}.Null[string]()\` sends \`null\`, \`${pkg}.Some(v)\` sends the value. Members a struct does not declare are kept in \`ExtraFields\` on decode and written back on encode. Member names match exactly: \`{"ID": ...}\` is an extra member, not the \`id\` field. A required field the server leaves out or sends as \`null\` decodes to its zero value, and encoding writes that zero value back, not \`null\`.

## Errors

Every status outside 2xx returns \`*${pkg}.APIError\` with \`StatusCode\`, \`Code\`, \`Message\`, \`Param\`, \`RequestID\`, \`RetryAfter\` and the raw \`Body\`. \`Error()\` names the method, the route template and the status, never the filled path or a header value, so it is safe to log.

\`\`\`go
var apiErr *${pkg}.APIError
if errors.As(err, &apiErr) {
	log.Printf("status %d, request %s", apiErr.StatusCode, apiErr.RequestID)
}
if ${pkg}.IsRateLimited(err) { /* back off */ }
\`\`\`

Network and context errors name the method and the route template, never the URL, so a query credential or a filled path cannot reach a log. They wrap the cause, so \`errors.Is(err, context.Canceled)\` and \`errors.Is(err, context.DeadlineExceeded)\` work.

## Retries and idempotency

Reads, writes the API description calls idempotent, and writes that carry an idempotency key are retried twice on connection errors, 408, 409, 429 and 5xx, with exponential backoff and jitter, honoring \`Retry-After\` and \`Retry-After-Ms\`. Other writes are never retried: a replayed write without a key can apply twice. The client does not mint idempotency keys: \`WithIdempotencyKey\` sets your own, and every retry of that call sends it.
${pager ? `
## Pagination

\`\`\`go
for item, err := range ${pager.call.replace(/\bctx\b/, "ctx")} {
	if err != nil {
		return err
	}
	_ = item
}
\`\`\`

The iterator sends no request until the loop starts, fetches one page at a time, and stops with an error if the server repeats a page.
` : ""}
## Operations

| Route | Method |
| --- | --- |
${rows.join("\n")}

## Verification

This module is gated by \`gofmt -l\`, \`go vet\`, \`go build\` and \`go test\` (the runtime's tests and three tests per operation) every time Lockstep generates it, and \`lockstep check\` replays the same scenarios through this SDK, TypeScript and Python against HTTP.
`;
}
