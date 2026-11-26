/**
 * The generated Go module as a user meets it: it builds and passes its own
 * tests, its public shapes are checked through the Go compiler and
 * reflection inside the kit's package (never against file text), and
 * `lockstep check` replays scenarios through it against HTTP and goes red
 * when the kit is mutated.
 *
 * Names are read from the kit's surface manifest (surface-manifest.v2.json),
 * the contract a user and the harness bind to.
 */
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runLocalCheck } from "../src/check.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { goCandidates, goLegacyExported, type SpellRow } from "../src/client/names/collisions.js";
import { kitIdentity } from "../src/client/identity.js";
import { runKitGates, type GateOutcome } from "../src/emit/gates.js";
import type { KitIdentity } from "../src/client/model.js";
import { createRuntimeContext } from "../src/runtime/index.js";
import { goPlanFor, runGo } from "../src/go/harness.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";
import { planClient } from "../src/client/plan.js";
import { goPack } from "../src/emit/go/index.js";
import { emitContextOf } from "../src/emit/registry.js";
import { indexGraph } from "../src/graph/index.js";
import { openApi } from "../src/graph/lower.js";
import { inputsOf } from "../src/kit/inputs.js";
import { literalGraph } from "./support/graph-literal.js";

/** The Go method ladder, now in the client model (src/client/names/collisions.ts goCandidates), with the old call shape. */
function goMethodNames(tsMethod: string, op: { id: string; stream?: boolean }, serviceField: string, rows: boolean): string[] {
  return goCandidates(tsMethod, { operationId: op.id, stream: Boolean(op.stream), rows } as SpellRow, serviceField);
}

const HARBOR = "examples/harbor/openapi.yaml";
const ADYEN = "corpus/raw/adyen-checkout.json";

interface GoBindingRow {
  readonly service: string;
  readonly method: string;
  readonly pager?: string;
  readonly pathArgs: readonly { readonly wire: string; readonly scalar: string }[];
  readonly body?: { readonly type: string };
  readonly params?: { readonly type: string; readonly byValue: boolean };
}

interface GoSurface {
  readonly pkg: string;
  readonly module: string;
  op(key: string): GoBindingRow;
  call(key: string): string;
}

/**
 * The Go module alone, from the Go pack the native switch runs inside generate, with the package and the
 * per-operation bindings the pack reports (the rows the kit's surface manifest carries).
 */
function goKit(specPath: string, text = readFileSync(specPath, "utf8")): { files: Record<string, string>; surface: GoSurface } {
  const path = resolve(specPath);
  const graph = openApi(path, { text }).graph;
  const inputs = inputsOf({}, { cwd: resolve("."), project: null, specOverride: path, specText: text });
  const model = planClient(graph, inputs.client, inputs.lock);
  const result = goPack.emit(emitContextOf(model, graph, indexGraph(graph), inputs, "go"));
  const files = Object.fromEntries(result.files.map((file) => [file.path, file.text()]));
  const rows = new Map(result.emitted.operations.map((row) => [row.key as string, row.binding as unknown as GoBindingRow]));
  const op = (key: string): GoBindingRow => {
    const row = rows.get(key);
    expect(row, `the Go pack reports no binding for ${key}`).toBeTruthy();
    return row!;
  };
  const surface: GoSurface = { pkg: model.identity.packages.goPackage, module: model.identity.packages.goModule, op, call: (key) => `c.${op(key).service}.${op(key).method}` };
  return { files, surface };
}

/** generate's Go gate (src/emit/gates.ts): gofmt -l, go vet, go build, and go test at the full level. */
async function gate(files: Record<string, string>, test = true): Promise<GateOutcome[]> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-go-test-"));
  writeGenerated(dir, files);
  // The Go pack's commands read only the kit folder; the Spawner gets the caller's PATH and Go caches.
  const spawn = createRuntimeContext({ processEnv: process.env }).spawn;
  return runKitGates(dir, {} as KitIdentity, { level: test ? "full" : "offline", spawn, targets: ["go"] });
}

/** The failing commands with their output, or why the gate did not run. [] is a clean gate. */
function failing(outcomes: readonly GateOutcome[]): unknown {
  if (outcomes.every((outcome) => outcome.skipped)) return outcomes[0]?.skipped ?? "no Go gate ran";
  return outcomes.filter((outcome) => !outcome.ok && !outcome.skipped).map((outcome) => ({ id: outcome.id, output: outcome.output }));
}

/** Add one Go test file to the kit's root package and run the full gate. */
async function withGoTest(files: Record<string, string>, name: string, source: string): Promise<unknown> {
  files[`go/${name}_test.go`] = source;
  return failing(await gate(files));
}

function spec(paths: Record<string, unknown>, schemas: Record<string, unknown> = {}, info: Record<string, unknown> = {}): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Fixture", version: "1", ...info },
    servers: [{ url: "https://api.example.com" }],
    components: { schemas },
    paths,
  });
}

const ok = (schema: unknown) => ({ "200": { description: "ok", content: { "application/json": { schema } } } });

/** A Go test that walks every service reachable from Client and checks each method's signature by reflection. */
function signatureTest(pkg: string): string {
  return `package ${pkg}

import (
\t"context"
\t"reflect"
\t"strings"
\t"testing"
)

var (
\tctxType = reflect.TypeOf((*context.Context)(nil)).Elem()
\terrType = reflect.TypeOf((*error)(nil)).Elem()
)

// bare reports an empty interface (any) under pointers, slices and maps.
func bare(t reflect.Type) bool {
\tfor t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice || t.Kind() == reflect.Map {
\t\tt = t.Elem()
\t}
\treturn t.Kind() == reflect.Interface && t.NumMethod() == 0
}

func services(t reflect.Type, seen map[reflect.Type]bool) []reflect.Type {
\tout := []reflect.Type{}
\tfor i := 0; i < t.Elem().NumField(); i++ {
\t\tfield := t.Elem().Field(i)
\t\tif !field.IsExported() || field.Type.Kind() != reflect.Pointer || field.Type.Elem().Kind() != reflect.Struct || !strings.HasSuffix(field.Type.Elem().Name(), "Service") || seen[field.Type] {
\t\t\tcontinue
\t\t}
\t\tseen[field.Type] = true
\t\tout = append(out, field.Type)
\t\tout = append(out, services(field.Type, seen)...)
\t}
\treturn out
}

func TestEveryMethodTakesContextFirstAndNeverAny(t *testing.T) {
\tmethods := 0
\tfor _, service := range services(reflect.TypeOf(&Client{}), map[reflect.Type]bool{}) {
\t\tfor i := 0; i < service.NumMethod(); i++ {
\t\t\tm := service.Method(i)
\t\t\tsig := m.Type
\t\t\tif sig.NumIn() < 2 || sig.In(1) != ctxType {
\t\t\t\tt.Errorf("%s.%s does not take context.Context first: %v", service.Elem().Name(), m.Name, sig)
\t\t\t}
\t\t\tfor k := 2; k < sig.NumIn(); k++ {
\t\t\t\tif bare(sig.In(k)) {
\t\t\t\t\tt.Errorf("%s.%s takes any: %v", service.Elem().Name(), m.Name, sig)
\t\t\t\t}
\t\t\t}
\t\t\tfor k := 0; k < sig.NumOut(); k++ {
\t\t\t\tif sig.Out(k) != errType && bare(sig.Out(k)) {
\t\t\t\t\tt.Errorf("%s.%s returns any: %v", service.Elem().Name(), m.Name, sig)
\t\t\t\t}
\t\t\t}
\t\t\tmethods++
\t\t}
\t}
\tif methods < 6 {
\t\tt.Fatalf("found %d service methods", methods)
\t}
}
`;
}

describe("generated Go module", () => {
  it("passes gofmt -l, go vet, go build and go test on Harbor", async () => {
    const result = await gate(goKit(HARBOR).files);
    expect(failing(result)).toEqual([]);
    expect(result.map((outcome) => outcome.id)).toEqual(["gofmt", "go-vet", "go-build", "go-test"]);
  }, 180_000);

  it("passes the same gate on a mid-size spec (Adyen Checkout, 28 operations)", async () => {
    expect(failing(await gate(goKit(ADYEN).files))).toEqual([]);
  }, 240_000);

  it("takes context.Context first on every operation and never any in a signature", async () => {
    for (const path of [HARBOR, ADYEN]) {
      const { files, surface } = goKit(path);
      expect(await withGoTest(files, "signature", signatureTest(surface.pkg)), path).toEqual([]);
    }
  }, 300_000);

  it("carries the customer's brand, never Lockstep's", async () => {
    const { files, surface } = goKit(HARBOR);
    expect({ pkg: surface.pkg, module: surface.module }).toEqual({ pkg: "harbor", module: "example.com/harbor" });
    expect(files["go/go.mod"]).toBe("module example.com/harbor\n\ngo 1.24\n");
    expect(await withGoTest(files, "brand", `package harbor

import (
\t"fmt"
\t"strings"
\t"testing"

\t"example.com/harbor/internal/runtime"
)

func TestBrand(t *testing.T) {
\tk := runtime.KitConstants
\tif k.Product != "Harbor" || k.CredentialEnv != "HARBOR_API_KEY" || k.BaseURLEnv != "HARBOR_BASE_URL" || !strings.HasPrefix(k.UserAgent, "harbor-go/") {
\t\tt.Fatalf("constants %+v", k)
\t}
\tif text := fmt.Sprintf("%+v", k); strings.Contains(text, "LOCKSTEP_") || strings.Contains(text, "lockstep-generated") {
\t\tt.Fatalf("the constants carry Lockstep's brand: %s", text)
\t}
}
`)).toEqual([]);
  }, 180_000);

  it("keeps absent, null and value apart, encodes integers as int64 and keeps undeclared members", async () => {
    expect(await withGoTest(goKit(HARBOR).files, "shapes", `package harbor

import (
\t"context"
\t"encoding/json"
\t"net/http"
\t"net/http/httptest"
\t"reflect"
\t"strings"
\t"testing"
)

func fieldType(t *testing.T, v any, name string) reflect.Type {
\tt.Helper()
\tfield, ok := reflect.TypeOf(v).FieldByName(name)
\tif !ok {
\t\tt.Fatalf("%T has no field %s", v, name)
\t}
\treturn field.Type
}

func TestFieldShapes(t *testing.T) {
\tif got := fieldType(t, Customer{}, "Phone"); got != reflect.TypeOf(Opt[string]{}) {
\t\tt.Errorf("Customer.Phone is %v", got)
\t}
\tif got := fieldType(t, OrderPage{}, "NextCursor"); got != reflect.TypeOf(Opt[string]{}) {
\t\tt.Errorf("OrderPage.NextCursor is %v", got)
\t}
\tif got := fieldType(t, Order{}, "Total"); got.Kind() != reflect.Int64 {
\t\tt.Errorf("Order.Total is %v", got)
\t}
\tif got := fieldType(t, Customer{}, "ExtraFields"); got != reflect.TypeOf(map[string]json.RawMessage(nil)) {
\t\tt.Errorf("Customer.ExtraFields is %v", got)
\t}
}

func TestAbsentNullAndValueStayApart(t *testing.T) {
\tfor _, tc := range []struct {
\t\tphone Opt[string]
\t\twant  string
\t}{{Opt[string]{}, ""}, {Null[string](), \`"phone":null\`}, {Some("555"), \`"phone":"555"\`}} {
\t\tdata, err := json.Marshal(NewCustomer{Email: "a@b.c", Phone: tc.phone})
\t\tif err != nil {
\t\t\tt.Fatal(err)
\t\t}
\t\tif tc.want == "" && strings.Contains(string(data), "phone") || tc.want != "" && !strings.Contains(string(data), tc.want) {
\t\t\tt.Errorf("encoded %s, want %q", data, tc.want)
\t\t}
\t}
}

func TestUndeclaredMembersSurviveARoundTrip(t *testing.T) {
\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\tw.Header().Set("Content-Type", "application/json")
\t\t_, _ = w.Write([]byte(\`{"id":"o_1","customer_id":"c","status":"pending","total":9007199254740993,"created_at":"t","added_later":{"a":1}}\`))
\t}))
\tdefer srv.Close()
\torder, err := NewClient(WithBaseURL(srv.URL), WithAPIKey("k")).Orders.Get(context.Background(), "o_1")
\tif err != nil {
\t\tt.Fatal(err)
\t}
\tif order.Total != 9007199254740993 || string(order.ExtraFields["added_later"]) != \`{"a":1}\` {
\t\tt.Fatalf("decoded %+v", order)
\t}
\tdata, err := json.Marshal(order)
\tif err != nil || !strings.Contains(string(data), \`"added_later":{"a":1}\`) || !strings.Contains(string(data), "9007199254740993") {
\t\tt.Fatalf("encoded %s, %v", data, err)
\t}
}
`)).toEqual([]);
  }, 180_000);

  it("reaches every query parameter through a params struct and pages with an iterator", async () => {
    const { files, surface } = goKit(HARBOR);
    expect(surface.op("GET /v1/orders")).toMatchObject({ service: "Orders", method: "List", pager: "ListAutoPaging", params: { type: "OrdersListParams" } });
    expect(await withGoTest(files, "params", `package harbor

import (
\t"context"
\t"iter"
\t"testing"
)

var _ func(context.Context, *OrdersListParams, ...Option) (*OrderPage, error) = (&OrdersService{}).List

var _ func(context.Context, *OrdersListParams, ...Option) iter.Seq2[Order, error] = (&OrdersService{}).ListAutoPaging

// One enum type for the order status, in the model and in the list filter.
func TestParamsStructHoldsEveryQueryParameter(t *testing.T) {
\tstatus := Order{}.Status
\t_ = OrdersListParams{Cursor: Ptr("c"), Limit: Ptr(int64(2)), Status: &status, Sort: Ptr("created_at")}
}
`)).toEqual([]);
  }, 180_000);

  it("compiles a schema that contains itself by making the self field a pointer", async () => {
    const text = spec(
      { "/nodes/{id}": { get: { operationId: "getNode", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: ok({ $ref: "#/components/schemas/Node" }) } } },
      { Node: { type: "object", required: ["id", "parent"], properties: { id: { type: "string" }, parent: { $ref: "#/components/schemas/Node" } } } },
    );
    expect(failing(await gate(goKit("fixture.json", text).files, false))).toEqual([]);
  }, 120_000);

  it("keeps a member a struct tag cannot spell in ExtraFields, never in a raw tag (review: a,b sent as a)", async () => {
    const odd = ["a,b", 'q"uote', "back`tick", "back\\slash", "-"];
    const text = spec(
      {
        "/odd": {
          post: {
            operationId: "createOdd",
            parameters: [{ name: "f`x", in: "query", schema: { type: "string" } }],
            requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/Odd" } } } },
            responses: ok({ $ref: "#/components/schemas/Odd" }),
          },
        },
      },
      { Odd: { type: "object", required: ["id", "-"], properties: { id: { type: "string" }, ...Object.fromEntries(odd.map((name) => [name, { type: "integer" }])) } } },
    );
    const { files, surface } = goKit("fixture.json", text);
    const { pkg } = surface;
    const create = surface.call("POST /odd");
    const row = surface.op("POST /odd");
    const pointer = row.body?.type.startsWith("*") === true;
    const bodyArg = (value: "Odd{}" | "*v") => (pointer ? (value === "*v" ? "v" : "&Odd{}") : value);
    const paramsArg = row.params ? (row.params.byValue ? `, ${row.params.type}{}` : ", nil") : "";
    const wire = JSON.stringify(Object.fromEntries([["id", "o_1"], ...odd.map((name, index) => [name, index + 1])]));
    expect(await withGoTest(files, "odd", `package ${pkg}

import (
\t"bytes"
\t"context"
\t"encoding/json"
\t"io"
\t"net/http"
\t"net/http/httptest"
\t"reflect"
\t"strings"
\t"testing"
)

func TestOddMembersRideExtraFields(t *testing.T) {
\ttags := map[string]bool{}
\ttyp := reflect.TypeOf(Odd{})
\tfor i := 0; i < typ.NumField(); i++ {
\t\ttags[strings.Split(typ.Field(i).Tag.Get("json"), ",omit")[0]] = true
\t}
\tif !tags["id"] || !tags["-,"] {
\t\tt.Fatalf("tags %v: want id and the member named -", tags)
\t}
\tvar names []string
\tif err := json.Unmarshal([]byte(${JSON.stringify(JSON.stringify(odd.slice(0, 4)))}), &names); err != nil {
\t\tt.Fatal(err)
\t}
\tfor _, name := range names {
\t\tif tags[name] {
\t\t\tt.Errorf("a raw tag spells %q", name)
\t\t}
\t}
}

func sameJSON(t *testing.T, a, b []byte) {
\tt.Helper()
\tvar want, got any
\t_ = json.Unmarshal(a, &want)
\t_ = json.Unmarshal(b, &got)
\tif !reflect.DeepEqual(want, got) {
\t\tt.Fatalf("round trip = %s, want %s", b, a)
\t}
}

// The decoded answer keeps every member, and sending it back carries every member.
func TestOddMembersRoundTrip(t *testing.T) {
\tin := []byte(${JSON.stringify(wire)})
\tvar sent []byte
\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\tsent, _ = io.ReadAll(r.Body)
\t\tw.Header().Set("Content-Type", "application/json")
\t\t_, _ = w.Write(in)
\t}))
\tdefer srv.Close()
\tc := NewClient(WithBaseURL(srv.URL))
\tv, err := ${create}(context.Background(), ${bodyArg("Odd{}")}${paramsArg})
\tif err != nil {
\t\tt.Fatal(err)
\t}
\tif v.ID != "o_1" {
\t\tt.Fatalf("decoded %+v", v)
\t}
\tout, err := json.Marshal(v)
\tif err != nil {
\t\tt.Fatal(err)
\t}
\tsameJSON(t, in, out)
\tif _, err := ${create}(context.Background(), ${bodyArg("*v")}${paramsArg}); err != nil {
\t\tt.Fatal(err)
\t}
\tsameJSON(t, in, bytes.TrimSpace(sent))
}
`)).toEqual([]);
  }, 120_000);

  it("keeps markdown spec prose gofmt clean", async () => {
    const description = "# Orders\n\nList orders.\n\n- first item\n- second item\n    indented code\n1. numbered\n\nSingle line heading\n\n[docs]: https://example.com";
    const text = spec({ "/orders": { get: { operationId: "listOrders", summary: "List orders", description, responses: ok({ type: "array", items: { type: "object", properties: { id: { type: "string" } } } }) } } }, {}, { description });
    expect(failing(await gate(goKit("fixture.json", text).files, false))).toEqual([]);
  }, 120_000);
});

describe("unions in parameters and bodies (GitHub REST, 1278 operations, did not build)", () => {
  // Trimmed from GitHub's spec: dependabot `has` (string or list), actions
  // `workflow_id` (integer or file name) and issues `labels` (an optional body
  // that is an object or a list). Two services carry a union query parameter.
  const has = { name: "has", in: "query", schema: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string", enum: ["patch"] } }] } };
  const text = spec({
    "/orgs/{org}/alerts": {
      get: { operationId: "listOrgAlerts", parameters: [{ name: "org", in: "path", required: true, schema: { type: "string" } }, has], responses: ok({ type: "array", items: { type: "object", properties: { id: { type: "integer" } } } }) },
    },
    "/enterprises/{enterprise}/alerts": {
      get: { operationId: "listEnterpriseAlerts", parameters: [{ name: "enterprise", in: "path", required: true, schema: { type: "string" } }, has], responses: ok({ type: "array", items: { type: "object", properties: { id: { type: "integer" } } } }) },
    },
    "/workflows/{workflow_id}": {
      get: { operationId: "getWorkflow", parameters: [{ name: "workflow_id", in: "path", required: true, schema: { oneOf: [{ type: "integer" }, { type: "string" }] } }], responses: ok({ type: "object", properties: { id: { type: "integer" } } }) },
    },
    "/issues/{number}/labels": {
      put: {
        operationId: "setLabels",
        parameters: [{ name: "number", in: "path", required: true, schema: { type: "integer" } }],
        requestBody: { required: false, content: { "application/json": { schema: { oneOf: [{ type: "object", properties: { labels: { type: "array", items: { type: "string" } } } }, { type: "array", items: { type: "string" } }] } } } },
        responses: ok({ type: "array", items: { type: "object", properties: { name: { type: "string" } } } }),
      },
    },
  });

  it("builds, and spells a union query value the way the TypeScript client does", async () => {
    const { files, surface } = goKit("fixture.json", text);
    expect(surface.op("GET /workflows/{workflow_id}").pathArgs).toEqual([{ wire: "workflow_id", scalar: "string" }]);
    const params = surface.op("GET /orgs/{org}/alerts").params?.type;
    expect(params).toBeTruthy();
    const call = surface.call("GET /orgs/{org}/alerts");
    expect(await withGoTest(files, "wire", `package ${surface.pkg}

import (
\t"context"
\t"encoding/json"
\t"net/http"
\t"net/http/httptest"
\t"testing"
)

func TestUnionWire(t *testing.T) {
\tvar seen []string
\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\tseen = append(seen, r.URL.RequestURI())
\t\tw.Header().Set("Content-Type", "application/json")
\t\t_, _ = w.Write([]byte("[]"))
\t}))
\tdefer srv.Close()
\tc := NewClient(WithBaseURL(srv.URL))
\tvar one ${params}
\tif err := json.Unmarshal([]byte(\`{"has":"patch"}\`), &one); err != nil {
\t\tt.Fatal(err)
\t}
\tif _, err := ${call}(context.Background(), "acme", &one); err != nil {
\t\tt.Fatal(err)
\t}
\tif _, err := ${call}(context.Background(), "acme", &${params}{}); err != nil {
\t\tt.Fatal(err)
\t}
\tif len(seen) != 2 || seen[0] != "/orgs/acme/alerts?has=patch" || seen[1] != "/orgs/acme/alerts" {
\t\tt.Fatalf("wire %q", seen)
\t}
}
`)).toEqual([]);
  }, 180_000);
});

describe("Go names", () => {
  it("spells initialisms the Go way", () => {
    expect(goLegacyExported("customer_id", "Value")).toBe("CustomerID");
    expect(goLegacyExported("listOrders", "Value")).toBe("ListOrders");
    expect(goLegacyExported("api_url", "Value")).toBe("APIURL");
    expect(goLegacyExported("2fa", "Value")).toBe("V2fa");
  });

  it("names the package after the product, never a keyword or a shadowed import", () => {
    const pkg = (title: string) => kitIdentity(literalGraph({ title, operations: [] })).packages.goPackage;
    expect(pkg("Harbor")).toBe("harbor");
    expect(pkg("Whop API")).toBe("whop");
    expect(pkg("HTTP")).toBe("httpapi");
    expect(pkg("Type")).toBe("typeapi");
  });

  it("derives the module path from publish.repository", () => {
    const module = (repository?: string, version?: string) =>
      kitIdentity(literalGraph({ title: "Harbor", operations: [] }), { ...(repository ? { publish: { repository } } : {}), ...(version ? { version } : {}) }).packages.goModule;
    expect(module("https://github.com/Acme/harbor-sdk.git")).toBe("github.com/acme/harbor-sdk/go");
    expect(module("git@github.com:acme/harbor-sdk.git")).toBe("github.com/acme/harbor-sdk/go");
    expect(module()).toBe("example.com/harbor");
    // From v2 on the major version is part of the path, or go get refuses the tag.
    expect(module("https://github.com/acme/harbor-sdk", "2.3.0")).toBe("github.com/acme/harbor-sdk/go/v2");
    expect(module(undefined, "1.9.0")).toBe("example.com/harbor");
  });

  it("drops the operationId namespace and the service from a fallback name, and keeps List for rows (review: 64-character stutter)", () => {
    // GitHub: TypeScript's fallback is the namespaced operationId.
    expect(goMethodNames("actions_listSelectedRepositoriesSelfHostedRunnersOrganization", { id: "actions/list-selected-repositories-self-hosted-runners-organization" }, "Orgs", true))
      .toEqual(["ListSelectedRepositoriesSelfHostedRunnersOrganization", "ActionsListSelectedRepositoriesSelfHostedRunnersOrganization"]);
    expect(goMethodNames("orgs_customPropertiesForReposCreateOrUpdateOrganizationDefinition", { id: "orgs/custom-properties-for-repos-create-or-update-organization-definition" }, "Orgs", false)[0])
      .toBe("CustomPropertiesForReposCreateOrUpdateOrganizationDefinition");
    // List promises rows: a file is a Get, an event stream a Stream.
    expect(goMethodNames("list", { id: "meta/get-zen" }, "Zen", false)).toEqual(["Get", "List"]);
    expect(goMethodNames("list", { id: "streamEvents", stream: true }, "Events", false)).toEqual(["Stream", "List"]);
    expect(goMethodNames("listLogs", { id: "actions/download-job-logs-for-workflow-run" }, "Repos", false)).toEqual(["GetLogs", "ListLogs"]);
    expect(goMethodNames("list", { id: "listOrders" }, "Orders", true)).toEqual(["List"]);
    expect(goMethodNames("addItem", { id: "addOrderItem" }, "Orders", false)).toEqual(["AddItem"]);
  });
});

/** Replace `from` in the one kit file under `prefix` that holds it; the mutation must apply. */
function mutate(files: Record<string, string>, prefix: string, from: string | RegExp, to: string): void {
  const holds = (text: string) => (typeof from === "string" ? text.includes(from) : from.test(text));
  const path = Object.keys(files).find((name) => name.startsWith(prefix) && name.endsWith(".go") && holds(files[name]!));
  expect(path, `no file under ${prefix} holds ${String(from)}`).toBeTruthy();
  const before = files[path!]!;
  files[path!] = before.replace(from, to);
  expect(files[path!]).not.toBe(before);
}

/**
 * Every finding line of a check report that names the generated Go SDK. The first claim's detail lists only
 * its first findings, so the whole report is read: a Go finding behind other languages' findings still counts.
 */
function goFindings(report: unknown): string[] {
  const out = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value === "string") {
      for (const line of value.split("\n")) if (/ generated Go \/ |generated Go did not build|Go type /.test(line)) out.add(line.trim());
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(report);
  return [...out];
}

describe("check runs the Go SDK against HTTP", () => {
  const ir = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8"));

  it("reports a Go column that passes on Harbor", async () => {
    const report = await runLocalCheck(ir, { claims: false });
    expect(report.go).toEqual({ ran: true, detail: `${report.scenarios} scenarios replayed through the generated Go SDK` });
    expect(goFindings(report)).toEqual([]);
  }, 180_000);

  it("passes on an API at 2.x, whose module path ends in /v2 (review blocker: go.mod required v0.0.0)", async () => {
    const v2 = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8").replace(/^ {2}version: .*$/m, '  version: "2.0.0"'));
    expect(v2.version).toBe("2.0.0");
    const report = await runLocalCheck(v2, { claims: false });
    expect(report.go?.ran).toBe(true);
    expect(goFindings(report)).toEqual([]);
  }, 180_000);

  it("removes its harness directory and binary when the check ends (review: 155 dirs, 1.2 GB left behind)", async () => {
    const scratch = mkdtempSync(join(tmpdir(), "lockstep-go-tmp-"));
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = scratch;
    try {
      expect(tmpdir()).toBe(scratch);
      const report = await runLocalCheck(ir, { claims: false });
      expect(report.go?.ran).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
    expect(readdirSync(scratch).filter((name) => name.startsWith("lockstep-go-harness-"))).toEqual([]);
  }, 180_000);

  it("goes red when the Go SDK does not build (audit M01 passed green before)", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    files["go/customers.go"] = "package harbor\n\nthis is not Go\n";
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(goFindings(report).join("\n")).toContain("generated Go did not build");
  }, 180_000);

  it("goes red when the Go SDK calls the wrong path", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    mutate(files, "go/customers", 'Path:   "/v1/customers/{id}"', 'Path:   "/v1/customerz/{id}"');
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(goFindings(report).join("\n")).toMatch(/generated Go .*path: expected \/v1\/customers\//);
  }, 180_000);

  it("goes red when a Go model misnames a JSON field", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    mutate(files, "go/models_", '`json:"email"`', '`json:"mail"`');
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(goFindings(report)).not.toEqual([]);
  }, 180_000);

  it("goes red when the emitter drops a declared query parameter (review: WithQueryParam sent it and check passed)", async () => {
    // What an emitter that loses `limit` writes: no field, no descriptor row, and no row in the plan the harness reads.
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    mutate(files, "go/orders", /\tLimit +\*int64 +`json:"limit,omitempty"`\n/, "");
    mutate(files, "go/orders", /\t\t\{Wire: "limit", In: "query"\},\n/, "");
    const plan = goPlanFor(ir, files);
    const row = plan.operations.find((item) => item.route === "GET /v1/orders")!;
    expect(row.params?.fields.some((field) => field.wire === "limit")).toBe(true);
    const dropped = { ...plan, operations: plan.operations.map((item) => (item === row ? { ...row, params: { ...row.params!, fields: row.params!.fields.filter((field) => field.wire !== "limit") } } : item)) };
    const dir = mkdtempSync(join(tmpdir(), "lockstep-go-test-"));
    writeGenerated(dir, files);
    const server = await startReferenceServer(ir);
    try {
      const [observed] = await runGo(join(dir, "go"), dropped, ir, [{ name: "list orders", operationId: "listOrders", args: {}, query: { limit: 2 } }], { baseUrl: server.url, token: server.token });
      expect(observed?.ok, JSON.stringify(observed?.request)).toBe(false);
      expect(observed?.error).toContain("the Go params struct has no field for query parameter limit");
    } finally {
      await server.close();
    }
  }, 180_000);

  it("goes red when a Go model is missing a declared field (review: ExtraFields carried it and check passed)", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    mutate(files, "go/models_", /(type NewCustomer struct \{\n)\tEmail +string +`json:"email"`\n/, "$1");
    mutate(files, "go/models_", /(type Order struct \{\n(?:\t.*\n){3})\tTotal +int64 +`json:"total"`\n/, "$1");
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    // The harness decodes the scenario body with encoding/json, so a body member the struct lost is dropped
    // on the way out and the request body differs from HTTP; a decoded response keeps it in ExtraFields.
    expect(goFindings(report).join("\n")).toMatch(/create customer: request body: email/);
    expect(goFindings(report).join("\n")).toContain("Go type Order has no field for declared property total");
  }, 180_000);

  it("goes red when the Go pager walks the wrong continuation", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    mutate(files, "go/internal/runtime/pagination", "\t\tout.Query[slot.Name] = scalarText(plain(value))\n", '\t\tout.Query[slot.Name] = scalarText(plain(value)) + "x"\n');
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(goFindings(report).join("\n")).toMatch(/generated Go .*pagination/);
  }, 180_000);
});

describe("Go runtime under the review probes", () => {
  // One spec with the three shapes the probes need: an SSE stream, a binary
  // download and a JSON read, behind an API key sent in the query string.
  const relay = JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Relay", version: "1" },
    servers: [{ url: "https://api.example.com" }],
    security: [{ keyq: [] }],
    components: {
      securitySchemes: { keyq: { type: "apiKey", in: "query", name: "api_key" } },
      schemas: { Client: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
    },
    paths: {
      "/v1/events": { get: { tags: ["events"], operationId: "streamEvents", responses: { "200": { description: "ok", content: { "text/event-stream": { schema: { type: "object", additionalProperties: true } } } } } } },
      "/v1/files/{id}/content": {
        get: {
          tags: ["files"],
          operationId: "downloadFile",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "ok", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } } },
        },
      },
      "/v1/clients/{id}": {
        get: {
          tags: ["clients"],
          operationId: "getClient",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: ok({ $ref: "#/components/schemas/Client" }),
        },
      },
    },
  });
  const STREAM = "GET /v1/events";
  const DOWNLOAD = "GET /v1/files/{id}/content";
  const READ = "GET /v1/clients/{id}";

  /** Generate the kit, add one test file that calls the generated methods, run the gate. */
  async function probe(text: string, name: string, body: (names: { pkg: string; call: (key: string) => string }) => string, path = "fixture.json") {
    const { files, surface } = goKit(path, text);
    return withGoTest(files, name, body({ pkg: surface.pkg, call: surface.call }));
  }

  it("lets a stream and a download outlive the per-attempt timeout (review: 3 of 10 events, then deadline exceeded)", async () => {
    const result = await probe(relay, "slow_body", ({ pkg, call }) => `package ${pkg}

import (
\t"context"
\t"errors"
\t"fmt"
\t"io"
\t"net/http"
\t"net/http/httptest"
\t"strings"
\t"testing"
\t"time"
)

// slowServer writes ten chunks 40ms apart: 400ms in all, past a 150ms timeout.
func slowServer(t *testing.T, contentType, format string) *httptest.Server {
\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
\t\tw.Header().Set("Content-Type", contentType)
\t\tfor i := 0; i < 10; i++ {
\t\t\tfmt.Fprintf(w, format, i)
\t\t\tw.(http.Flusher).Flush()
\t\t\ttime.Sleep(40 * time.Millisecond)
\t\t}
\t}))
\tt.Cleanup(srv.Close)
\treturn srv
}

func TestStreamOutlivesTheAttemptTimeout(t *testing.T) {
\tsrv := slowServer(t, "text/event-stream", "data: {\\"n\\":%d}\\n\\n")
\tc := NewClient(WithBaseURL(srv.URL), WithAPIKey("k"), WithTimeout(150*time.Millisecond))
\tst, err := ${call(STREAM)}(context.Background())
\tif err != nil {
\t\tt.Fatal(err)
\t}
\tdefer st.Close()
\tevents := 0
\tfor st.Next() {
\t\tevents++
\t}
\tif events != 10 || st.Err() != nil {
\t\tt.Fatalf("events = %d of 10, err = %v", events, st.Err())
\t}
}

func TestDownloadOutlivesTheAttemptTimeout(t *testing.T) {
\tsrv := slowServer(t, "application/octet-stream", "chunk %d\\n")
\tc := NewClient(WithBaseURL(srv.URL), WithAPIKey("k"), WithTimeout(150*time.Millisecond))
\tbody, err := ${call(DOWNLOAD)}(context.Background(), "file_1")
\tif err != nil {
\t\tt.Fatal(err)
\t}
\tdefer body.Close()
\tdata, err := io.ReadAll(body)
\tif err != nil || strings.Count(string(data), "chunk") != 10 {
\t\tt.Fatalf("read %d chunks of 10, err = %v", strings.Count(string(data), "chunk"), err)
\t}
}

func TestTheTimeoutStillBoundsTheWaitForHeaders(t *testing.T) {
\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
\tdefer srv.Close()
\tc := NewClient(WithBaseURL(srv.URL), WithAPIKey("k"), WithTimeout(50*time.Millisecond), WithMaxRetries(0))
\tstarted := time.Now()
\t_, err := ${call(STREAM)}(context.Background())
\tif !errors.Is(err, context.DeadlineExceeded) || time.Since(started) > 2*time.Second {
\t\tt.Fatalf("err = %v after %v, want context.DeadlineExceeded after about 50ms", err, time.Since(started))
\t}
}
`);
    expect(result).toEqual([]);
  }, 180_000);

  it("keeps the query credential and the filled path out of a transport error (review: *url.Error spelled the URL)", async () => {
    const result = await probe(relay, "transport_error", ({ pkg, call }) => `package ${pkg}

import (
\t"context"
\t"errors"
\t"net/http"
\t"net/http/httptest"
\t"net/url"
\t"strings"
\t"testing"
\t"time"
)

func leaks(t *testing.T, err error) {
\tt.Helper()
\tif err == nil {
\t\tt.Fatal("no error")
\t}
\ttext := err.Error()
\tfor _, secret := range []string{"sk_live_SECRET", "cus_private_123", "api_key="} {
\t\tif strings.Contains(text, secret) {
\t\t\tt.Fatalf("error text carries %q: %s", secret, text)
\t\t}
\t}
\tif !strings.Contains(text, "GET /v1/clients/{id}") {
\t\tt.Fatalf("error text does not name the route template: %s", text)
\t}
\tvar urlErr *url.Error
\tif errors.As(err, &urlErr) {
\t\tt.Fatalf("returned a *url.Error, which spells the URL: %s", text)
\t}
}

func TestConnectionErrorKeepsTheURLOut(t *testing.T) {
\tc := NewClient(WithBaseURL("http://127.0.0.1:1"), WithAPIKey("sk_live_SECRET"), WithMaxRetries(0))
\t_, err := ${call(READ)}(context.Background(), "cus_private_123")
\tleaks(t, err)
}

func TestTimeoutKeepsTheURLOutAndItsIdentity(t *testing.T) {
\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
\tdefer srv.Close()
\tc := NewClient(WithBaseURL(srv.URL), WithAPIKey("sk_live_SECRET"), WithMaxRetries(0), WithTimeout(50*time.Millisecond))
\t_, err := ${call(READ)}(context.Background(), "cus_private_123")
\tleaks(t, err)
\tif !errors.Is(err, context.DeadlineExceeded) {
\t\tt.Fatalf("err = %v, want context.DeadlineExceeded", err)
\t}
\tctx, cancel := context.WithCancel(context.Background())
\tcancel()
\t_, err = ${call(READ)}(ctx, "cus_private_123")
\tleaks(t, err)
\tif !errors.Is(err, context.Canceled) {
\t\tt.Fatalf("err = %v, want context.Canceled", err)
\t}
}
`);
    expect(result).toEqual([]);
  }, 180_000);

  it("walks pages through an HTTPDoer that leaves Response.Request unset (review: nil pointer panic)", async () => {
    const result = await probe(readFileSync(HARBOR, "utf8"), "bare_doer", ({ pkg }) => `package ${pkg}

import (
\t"context"
\t"io"
\t"net/http"
\t"strings"
\t"testing"
)

// bareDoer answers the way a hand-written test double does: status, header,
// body, and no Request.
type bareDoer struct{ urls []string }

func (d *bareDoer) Do(req *http.Request) (*http.Response, error) {
\td.urls = append(d.urls, req.URL.String())
\tbody := ${"`"}{"data":[{"id":"ord_1","customer_id":"cus_1","status":"pending","total":1,"created_at":"t"}],"next_cursor":"c2"}${"`"}
\tif len(d.urls) > 1 {
\t\tbody = ${"`"}{"data":[{"id":"ord_2","customer_id":"cus_1","status":"pending","total":2,"created_at":"t"}],"next_cursor":null}${"`"}
\t}
\treturn &http.Response{StatusCode: http.StatusOK, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
}

func TestPagerAcceptsABareResponse(t *testing.T) {
\tdoer := &bareDoer{}
\tc := NewClient(WithHTTPClient(doer), WithAPIKey("secret-key"))
\tvar ids []string
\tfor order, err := range c.Orders.ListAutoPaging(context.Background(), nil) {
\t\tif err != nil {
\t\t\tt.Fatal(err)
\t\t}
\t\tids = append(ids, order.ID)
\t}
\tif strings.Join(ids, ",") != "ord_1,ord_2" || len(doer.urls) != 2 || !strings.Contains(doer.urls[1], "cursor=c2") {
\t\tt.Fatalf("ids = %v after %q", ids, doer.urls)
\t}
}
`, HARBOR);
    expect(result).toEqual([]);
  }, 180_000);
});
