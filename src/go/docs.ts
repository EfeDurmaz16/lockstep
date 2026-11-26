/**
 * The reader-facing half of the Go module: the package comment, the README a
 * buyer opens first, Example functions that compile and run under `go test`,
 * and runtime tests for the behavior that breaks silently in production
 * (retries, Retry-After, idempotency keys, cancellation, error fields).
 *
 * Examples run against an in-file stub server, so `go test` needs no network
 * and no credential, and their `// Output:` lines are checked by the toolchain.
 */

import type { ApiIR, Operation, Schema } from "../ir.js";
import { operationsOf } from "../ir.js";
import { compileRoutes, matchAll, pathShape } from "../match/route.js";
import type { GoKitPlan, GoOperationPlan } from "./emit.js";
import type { GoModels } from "./model.js";
import { goString, sanitizeDoc } from "./names.js";
import { GO_HEADER, type GoRuntimeContext } from "./runtime.js";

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
function printable(plan: GoOperationPlan, op: Operation, api: ApiIR, models: GoModels): { print: string; output: string } | undefined {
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

function pickExamples(api: ApiIR, plan: GoKitPlan, models: GoModels): ExamplePick[] {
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

function routePattern(path: string): string {
  return `^${path.split(/\{[^}]+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]+")}$`;
}

/**
 * The stub answers with the first route whose pattern matches, so a route goes in front of every route that is
 * more general than it: GET /api_keys/permissions before GET /api_keys/{id}, which would otherwise answer it
 * with an API key. More general is the kernel's routing rule (a literal segment beats a hole, left to right);
 * every other pair keeps its order.
 */
function stubRouteOrder<T extends { op: Operation }>(routes: readonly T[]): T[] {
  const table = compileRoutes(routes.map((route, index) => ({ method: route.op.method, path: route.op.path, value: index })));
  const order: number[] = [];
  routes.forEach((route, index) => {
    const hits = matchAll(table, route.op.method, route.op.path.replace(/\{[^}]*\}/g, "~")).map((hit) => hit.value);
    const shape = pathShape(route.op.path);
    const wider = new Set(hits.slice(hits.indexOf(index) + 1).filter((other) => pathShape(routes[other]!.op.path) !== shape));
    const at = order.findIndex((other) => wider.has(other));
    order.splice(at < 0 ? order.length : at, 0, index);
  });
  return order.map((index) => routes[index]!);
}

function exampleFile(api: ApiIR, plan: GoKitPlan, models: GoModels): string {
  const pkg = plan.pkg;
  const picks = pickExamples(api, plan, models);
  const pager = pickPager(api, plan);
  // The pager route goes first among routes of one shape: it answers its follow-up page with an empty page,
  // and the first matching route wins.
  const routes = stubRouteOrder([...(pager ? [pager] : []), ...picks]);
  const routeRows = routes.map((pick) => {
    const op = pick.op;
    const row = [
      `\t{method: ${goString(op.method.toUpperCase())}, pattern: regexp.MustCompile(${goString(routePattern(op.path))}), body: ${goString(JSON.stringify(pick.response))}`,
      pick.emptyPage !== undefined ? `, empty: ${goString(JSON.stringify(pick.emptyPage))}, pageParam: ${goString(pick.pagerParam ?? "")}` : "",
      "},",
    ];
    return row.join("");
  });
  const examples = picks.map((pick) => `
// Example${pick.plan.serviceType}_${pick.plan.method} calls ${pick.plan.route}
// against a local stub that answers with a sample record.
func Example${pick.plan.serviceType}_${pick.plan.method}() {
	server := newExampleServer()
	defer server.Close()

	client := ${pkg}.NewClient(${pkg}.WithBaseURL(server.URL), ${pkg}.WithAPIKey("example-key"))
	ctx := context.Background()
	out, err := ${pick.call}
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(${pick.print})
	// Output: ${pick.output}
}
`);
  const pagerExample = pager ? `
// Example${pager.plan.serviceType}_${pager.plan.pager} walks every page of
// ${pager.plan.route}. The stub serves one record, then an empty page.
func Example${pager.plan.serviceType}_${pager.plan.pager}() {
	server := newExampleServer()
	defer server.Close()

	client := ${pkg}.NewClient(${pkg}.WithBaseURL(server.URL), ${pkg}.WithAPIKey("example-key"))
	ctx := context.Background()
	count := 0
	for _, err := range ${pager.call} {
		if err != nil {
			log.Fatal(err)
		}
		count++
	}
	fmt.Println(count)
	// Output: ${pager.output}
}
` : "";
  const logImport = picks.length || pager ? `\t"log"\n` : "";
  return `${GO_HEADER}

package ${pkg}_test

import (
	"context"
	"errors"
	"fmt"
${logImport}	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"time"

	${goString(plan.module)}
)

type exampleRoute struct {
	method    string
	pattern   *regexp.Regexp
	body      string
	empty     string
	pageParam string
}

var exampleRoutes = []exampleRoute{${routeRows.length ? `\n${routeRows.join("\n")}\n` : ""}}

// newExampleServer answers the routes above with sample JSON and every other
// path with a 404 that carries a request ID, the way a real API does.
func newExampleServer() *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		for _, route := range exampleRoutes {
			if route.method != r.Method || !route.pattern.MatchString(r.URL.Path) {
				continue
			}
			if route.pageParam != "" && r.URL.Query().Get(route.pageParam) != "" {
				_, _ = w.Write([]byte(route.empty))
				return
			}
			_, _ = w.Write([]byte(route.body))
			return
		}
		w.Header().Set("X-Request-Id", "req_example")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(${goString('{"error":{"code":"not_found","message":"no such record"}}')}))
	}))
}

// ExampleNewClient shows the options most integrations set. The credential
// comes from the environment, never from source.
func ExampleNewClient() {
	client := ${pkg}.NewClient(
		${pkg}.WithAPIKey(os.Getenv(${pkg}.EnvAPIKey)),
		${pkg}.WithMaxRetries(3),
		${pkg}.WithTimeout(30*time.Second),
	)
	_ = client
}

// ExampleAPIError reads the status, code and request ID of a failed call.
func ExampleAPIError() {
	server := newExampleServer()
	defer server.Close()

	client := ${pkg}.NewClient(${pkg}.WithBaseURL(server.URL), ${pkg}.WithAPIKey("example-key"))
	err := client.Do(context.Background(), http.MethodGet, "/no/such/route", nil, nil)
	var apiErr *${pkg}.APIError
	if errors.As(err, &apiErr) {
		fmt.Println(apiErr.StatusCode, apiErr.Code, apiErr.RequestID, ${pkg}.IsNotFound(err))
	}
	// Output: 404 not_found req_example true
}
${examples.join("")}${pagerExample}`;
}

function runtimeTestFile(ctx: GoRuntimeContext, plan: GoKitPlan, pagination: boolean): string {
  const pkg = plan.pkg;
  const credential = ctx.legacyScheme
    ? `
func TestMissingCredentialSendsNothing(t *testing.T) {
	t.Setenv(EnvAPIKey, "")
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests++ }))
	defer server.Close()
	client := NewClient(WithBaseURL(server.URL))
	err := client.Do(context.Background(), http.MethodGet, "/anything", nil, nil)
	if !errors.Is(err, ErrMissingCredential) {
		t.Fatalf("err = %v, want ErrMissingCredential", err)
	}
	if requests != 0 {
		t.Fatalf("sent %d requests without a credential", requests)
	}
}

func TestCredentialFuncRunsPerAttempt(t *testing.T) {
	var seen []string
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, fmt.Sprint(r.Header.Get("Authorization"), r.Header, r.URL.RawQuery))
		if len(seen) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	})
	calls := 0
	rotate := WithAPIKeyFunc(func(ctx context.Context) (string, error) {
		calls++
		return fmt.Sprintf("rotated-%d", calls), nil
	})
	if err := client.Do(context.Background(), http.MethodGet, "/anything", nil, nil, rotate); err != nil {
		t.Fatal(err)
	}
	if calls != 2 || len(seen) != 2 || seen[0] == seen[1] {
		t.Fatalf("calls = %d, attempts = %q; want a fresh credential on each attempt", calls, seen)
	}
	failing := WithAPIKeyFunc(func(ctx context.Context) (string, error) { return "", errors.New("vault sealed") })
	if err := client.Do(context.Background(), http.MethodGet, "/anything", nil, nil, failing); err == nil || len(seen) != 2 {
		t.Fatalf("err = %v after %d attempts; want the source error and no request", err, len(seen))
	}
}
`
    : "";
  const pager = pagination
    ? `
func TestPagerStopsOnARepeatedPage(t *testing.T) {
	requests := 0
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		requests++
		_, _ = w.Write([]byte(${goString('{"data":[{"id":"a"}],"next_cursor":"same"}')}))
	})
	r := &request{method: http.MethodGet, route: "/items", path: "/items", idempotent: true, auth: defaultAuth}
	spec := pageSpec{style: "cursor", param: "cursor", itemsPath: "$.data", cursorPath: "$.next_cursor"}
	var got []string
	var last error
	for item, err := range paginate[map[string]any](context.Background(), client, r, spec, nil) {
		if err != nil {
			last = err
			break
		}
		got = append(got, item["id"].(string))
	}
	if !errors.Is(last, ErrPageLoop) || requests != 2 || len(got) != 2 {
		t.Fatalf("err = %v after %d requests and %d items, want ErrPageLoop after 2", last, requests, len(got))
	}
}

func TestPagerIsLazy(t *testing.T) {
	requests := 0
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		requests++
		_, _ = w.Write([]byte(${goString('{"data":[]}')}))
	})
	r := &request{method: http.MethodGet, route: "/items", path: "/items", idempotent: true, auth: defaultAuth}
	seq := paginate[map[string]any](context.Background(), client, r, pageSpec{style: "cursor", param: "cursor", itemsPath: "$.data"}, nil)
	if requests != 0 {
		t.Fatalf("building the iterator sent %d requests", requests)
	}
	for range seq {
	}
	if requests != 1 {
		t.Fatalf("one empty page took %d requests", requests)
	}
}
`
    : "";
  return `${GO_HEADER}

package ${pkg}

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

func testClient(t *testing.T, handler http.HandlerFunc, opts ...Option) (*Client, *[]time.Duration) {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	var slept []time.Duration
	record := func(c *config) {
		c.sleep = func(ctx context.Context, d time.Duration) error {
			slept = append(slept, d)
			return ctx.Err()
		}
	}
	base := []Option{WithBaseURL(server.URL), WithAPIKey("test-key"), record}
	return NewClient(append(base, opts...)...), &slept
}

func TestReadsRetryWithGrowingBackoff(t *testing.T) {
	attempts := 0
	client, slept := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts < 3 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("{}"))
	})
	if err := client.Do(context.Background(), http.MethodGet, "/health", nil, nil); err != nil {
		t.Fatal(err)
	}
	if attempts != 3 || len(*slept) != 2 || (*slept)[1] <= (*slept)[0] {
		t.Fatalf("attempts = %d, sleeps = %v; want 3 attempts and growing sleeps", attempts, *slept)
	}
}

func TestRetryAfterIsHonored(t *testing.T) {
	attempts := 0
	client, slept := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts == 1 {
			w.Header().Set("Retry-After", "3")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		_, _ = w.Write([]byte("{}"))
	})
	if err := client.Do(context.Background(), http.MethodGet, "/limited", nil, nil); err != nil {
		t.Fatal(err)
	}
	if len(*slept) != 1 || (*slept)[0] != 3*time.Second {
		t.Fatalf("sleeps = %v, want [3s]", *slept)
	}
}

func TestUnkeyedWriteIsNotRetried(t *testing.T) {
	attempts := 0
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		w.WriteHeader(http.StatusBadGateway)
	})
	err := client.Do(context.Background(), http.MethodPost, "/charges", map[string]any{"amount": 1}, nil)
	if !IsServerError(err) || attempts != 1 {
		t.Fatalf("err = %v after %d attempts; a write without a key must not replay", err, attempts)
	}
}

func TestKeyedWriteRetriesWithOneKey(t *testing.T) {
	var keys []string
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		keys = append(keys, r.Header.Get("Idempotency-Key"))
		if len(keys) < 3 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = w.Write([]byte("{}"))
	})
	err := client.Do(context.Background(), http.MethodPost, "/charges", map[string]any{"amount": 1}, nil, WithIdempotencyKey("key-1"))
	if err != nil {
		t.Fatal(err)
	}
	if len(keys) != 3 || keys[0] != "key-1" || keys[1] != "key-1" || keys[2] != "key-1" {
		t.Fatalf("keys = %v, want the same key on every attempt", keys)
	}
}

func TestMintedKeyIsStableAcrossRetries(t *testing.T) {
	var keys []string
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		keys = append(keys, r.Header.Get("Idempotency-Key"))
		if len(keys) < 2 {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte("{}"))
	})
	r := &request{method: http.MethodPost, route: "/orders", path: "/orders", body: map[string]any{}, hasBody: true, mintKey: true, auth: defaultAuth}
	if err := client.call(context.Background(), r, nil, nil); err != nil {
		t.Fatal(err)
	}
	if len(keys) != 2 || keys[0] == "" || keys[0] != keys[1] {
		t.Fatalf("keys = %v, want one minted key reused", keys)
	}
}

func TestClientLevelIdempotencyKeyIsIgnored(t *testing.T) {
	var keys []string
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		keys = append(keys, r.Header.Get("Idempotency-Key"))
		_, _ = w.Write([]byte("{}"))
	}, WithIdempotencyKey("shared"))
	for i := 0; i < 2; i++ {
		if err := client.Do(context.Background(), http.MethodPost, "/charges", map[string]any{"n": i}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if len(keys) != 2 || keys[0] == "shared" || keys[1] == "shared" {
		t.Fatalf("keys = %q; one key on every write makes each a replay of the first", keys)
	}
}

func TestMaxRetriesZeroMeansOneAttempt(t *testing.T) {
	attempts := 0
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		w.WriteHeader(http.StatusServiceUnavailable)
	}, WithMaxRetries(0))
	_ = client.Do(context.Background(), http.MethodGet, "/health", nil, nil)
	if attempts != 1 {
		t.Fatalf("attempts = %d, want 1", attempts)
	}
}

func TestContextCancelStopsTheCall(t *testing.T) {
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	})
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	started := time.Now()
	err := client.Do(ctx, http.MethodGet, "/slow", nil, nil)
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want context.DeadlineExceeded", err)
	}
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Fatalf("returned after %v; the deadline was 50ms", elapsed)
	}
}

func TestAPIErrorCarriesFieldsAndIsSafeToLog(t *testing.T) {
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Request-Id", "req_123")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(${goString('{"error":{"code":"not_found","message":"no such customer","param":"id","documentation_url":"https://docs.example.com/errors#not_found"}}')}))
	}, WithAPIKey("secret-token-value"))
	err := client.Do(context.Background(), http.MethodGet, "/customers/someone@example.com", nil, nil)
	var apiErr *APIError
	if !errors.As(err, &apiErr) {
		t.Fatalf("err = %T, want *APIError", err)
	}
	if apiErr.StatusCode != 404 || apiErr.Code != "not_found" || apiErr.Message != "no such customer" || apiErr.Param != "id" || apiErr.RequestID != "req_123" || apiErr.DocURL != "https://docs.example.com/errors#not_found" {
		t.Fatalf("fields = %+v", apiErr)
	}
	text := fmt.Sprintf("%v %s", err, apiErr.LogValue())
	if strings.Contains(text, "secret-token-value") || strings.Contains(text, "no such customer") {
		t.Fatalf("error text leaks a credential or the body: %s", text)
	}
	if !IsNotFound(err) || IsServerError(err) {
		t.Fatal("status predicates disagree with the status")
	}
}

func TestUserAgentNamesThisSDK(t *testing.T) {
	var agent string
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		agent = r.Header.Get("User-Agent")
		_, _ = w.Write([]byte("{}"))
	})
	if err := client.Do(context.Background(), http.MethodGet, "/health", nil, nil); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(agent, ${goString(`${ctx.product}/Go `)}+Version) {
		t.Fatalf("User-Agent = %q", agent)
	}
}

func TestPathParamsAreEscaped(t *testing.T) {
	cases := map[string]string{"..": "%2E%2E", ".": "%2E", "a/b": "a%2Fb", "c?x=1": "c%3Fx%3D1", "ok_1": "ok_1"}
	for in, want := range cases {
		if got := escapePathParam(in); got != want {
			t.Errorf("escapePathParam(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestNullableKeepsAbsentNullAndValueApart(t *testing.T) {
	type record struct {
		Phone Nullable[string] ${"`"}json:"phone,omitzero"${"`"}
	}
	for _, tc := range []struct {
		in   record
		want string
	}{
		{record{}, "{}"},
		{record{Phone: Null[string]()}, ${goString('{"phone":null}')}},
		{record{Phone: NullableOf("1")}, ${goString('{"phone":"1"}')}},
	} {
		raw, err := json.Marshal(tc.in)
		if err != nil || string(raw) != tc.want {
			t.Fatalf("marshal = %s %v, want %s", raw, err, tc.want)
		}
		var back record
		if err := json.Unmarshal(raw, &back); err != nil || back.Phone.IsNull() != tc.in.Phone.IsNull() || back.Phone.IsZero() != tc.in.Phone.IsZero() {
			t.Fatalf("round trip of %s lost its state", raw)
		}
	}
}

func TestUnknownMembersSurviveARoundTrip(t *testing.T) {
	type plain struct {
		ID string ${"`"}json:"id"${"`"}
	}
	in := []byte(${goString('{"id":"a","added_later":{"n":9007199254740993}}')})
	var p plain
	extra, err := unmarshalObject(in, &p, map[string]struct{}{"id": {}})
	if err != nil {
		t.Fatal(err)
	}
	out, err := marshalObject(p, extra)
	if err != nil {
		t.Fatal(err)
	}
	var want, got any
	if decodeJSON(in, &want) != nil || decodeJSON(out, &got) != nil || !reflect.DeepEqual(want, got) {
		t.Fatalf("round trip = %s, want %s", out, in)
	}
}

func TestDecodeMatchesMembersExactly(t *testing.T) {
	type plain struct {
		ID string ${"`"}json:"id"${"`"}
	}
	var p plain
	extra, err := unmarshalObject([]byte(${goString('{"ID":"x"}')}), &p, map[string]struct{}{"id": {}})
	if err != nil {
		t.Fatal(err)
	}
	if p.ID != "" || string(extra["ID"]) != ${goString('"x"')} {
		t.Fatalf("ID = %q, extra = %s; encoding/json matches keys without case, the wire does not", p.ID, extra)
	}
	if err := json.Unmarshal([]byte("[1]"), &p); err == nil {
		t.Fatal("decoded an array into a struct")
	}
}

func TestLoggerKeepsValuesOut(t *testing.T) {
	attempts := 0
	client, _ := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		attempts++
		w.Header().Set("X-Request-Id", "req_log")
		if attempts == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	})
	var buf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	err := client.Do(context.Background(), http.MethodGet, "/anything", nil, nil,
		WithLogger(logger), WithAPIKey("s3cret-key"), WithHeader("X-Secret", "s3cret-header"), WithQueryParam("token", "s3cret-query"))
	if err != nil {
		t.Fatal(err)
	}
	text := buf.String()
	for _, want := range []string{"route=/anything", "attempt=0", "status=503", "retry_in=", "attempt=1", "status=200", "request_id=req_log"} {
		if !strings.Contains(text, want) {
			t.Fatalf("log lacks %q:\\n%s", want, text)
		}
	}
	if strings.Contains(text, "s3cret") {
		t.Fatalf("log carries a credential:\\n%s", text)
	}
}

func TestATextBodyIsNotDecodedAsItsLeadingNumber(t *testing.T) {
	var out json.RawMessage
	if err := decodeJSON([]byte(${goString("2026-11-17T00:00:00Z step 1 ok\n")}), &out); err == nil {
		t.Fatalf("decoded %s from a text body", out)
	}
	if err := decodeJSON([]byte(${goString(' {"ok":true}\n')}), &out); err != nil {
		t.Fatalf("JSON with surrounding space: %v", err)
	}
}
${credential}${pager}`;
}

function docFile(api: ApiIR, plan: GoKitPlan, ctx: GoRuntimeContext): string {
  const description = sanitizeDoc(api.description);
  const first = plan.operations.find((row) => row.result.kind === "pointer" && !row.body && !row.params?.byValue && row.pathArgs.every((arg) => arg.scalar === "string"));
  const call = first ? `client.${first.service}.${first.method}(ctx${first.pathArgs.map(() => ', "id"').join("")}${first.params ? ", nil" : ""})` : undefined;
  return `${GO_HEADER}

// Package ${plan.pkg} is the Go client for the ${ctx.product} API (version ${api.version}).
${description ? `//\n${description.split("\n").map((line) => (line ? `// ${line}` : "//")).join("\n")}\n` : ""}//
// Create one client and share it. It reads the credential from
// ${plan.tokenEnv} and the base URL from ${plan.baseUrlEnv}:
//
//	client := ${plan.pkg}.NewClient()
${call ? `//	out, err := ${call}\n` : ""}//
// Every method takes a [context.Context] first. Failed calls return an
// [*APIError]; reads are retried with backoff, writes only when they carry an
// idempotency key. List operations that page have an AutoPaging iterator.
//
// This package was generated by Lockstep from the API description and is
// checked against HTTP with lockstep check. Do not edit it by hand: change the
// description or the generator and regenerate.
package ${plan.pkg}
`;
}

function readme(api: ApiIR, plan: GoKitPlan, ctx: GoRuntimeContext, models: GoModels): string {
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
| \`WithHeader(name, value)\`, \`WithQueryParam(name, value)\` | Extra header or query parameter. |
| \`WithMaxRetries(n)\`, \`WithTimeout(d)\` | Retry budget and per-attempt timeout (default 2 and 80s). For a stream or a download the timeout bounds the wait for headers; the context bounds the body. |
| \`WithIdempotencyKey(key)\` | Key for one write, which also lets the client retry it. Pass it to the call: \`NewClient\` ignores it, because one key on every write makes each a replay of the first. |
| \`WithResponseInto(&res)\` | The final \`*http.Response\`, for headers. |
| \`WithAPIKeyFunc(fn)\` | Asks \`fn\` for the credential before every attempt, for rotated or refreshed tokens. |
| \`WithLogger(logger)\` | One \`log/slog\` debug record per attempt: method, route, status, attempt, duration, request ID. Never header or query values. |

Every option works in \`NewClient\` and on a single call, except \`WithIdempotencyKey\`, which only a single call takes.

## Request fields

Required fields are values. Optional fields are pointers (\`${pkg}.Ptr(int64(20))\`) or slices; leave them nil to omit them. A field that is optional and nullable is a \`${pkg}.Nullable[T]\`, so "leave it" and "clear it" stay different requests: \`${pkg}.Null[string]()\` sends \`null\`, \`${pkg}.NullableOf(v)\` sends the value. Members a struct does not declare are kept in \`ExtraFields\` on decode and written back on encode. Member names match exactly: \`{"ID": ...}\` is an extra member, not the \`id\` field. A required field the server leaves out or sends as \`null\` decodes to its zero value, and encoding writes that zero value back, not \`null\`.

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

Reads, writes the API description calls idempotent, and writes that carry an idempotency key are retried twice on connection errors, 408, 409, 429 and 5xx, with exponential backoff and jitter, honoring \`Retry-After\` and \`Retry-After-Ms\`. Other writes are never retried: a replayed write without a key can apply twice. When an operation declares an \`Idempotency-Key\` header, the client mints one per call and reuses it on every retry; \`WithIdempotencyKey\` sets your own.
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

The iterator sends no request until the loop starts, fetches one page at a time, and stops with \`${pkg}.ErrPageLoop\` if the server repeats a page.
` : ""}
## Operations

| Route | Method |
| --- | --- |
${rows.join("\n")}

## Verification

This module is gated by \`gofmt -l\`, \`go vet\`, \`go build\` and \`go test\` (runtime tests and the Example functions in \`example_test.go\`) every time Lockstep generates it, and \`lockstep check\` replays the same scenarios through this SDK, TypeScript and Python against HTTP.
`;
}

export function goDocsFiles(api: ApiIR, plan: GoKitPlan, models: GoModels, ctx: GoRuntimeContext): Record<string, string> {
  const pagination = plan.operations.some((row) => row.pager);
  return {
    "go/doc.go": docFile(api, plan, ctx),
    "go/README.md": readme(api, plan, ctx, models),
    "go/example_test.go": exampleFile(api, plan, models),
    "go/client_test.go": runtimeTestFile(ctx, plan, pagination),
  };
}
