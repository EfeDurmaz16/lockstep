import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runLocalCheck } from "../src/check.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { goModulePath } from "../src/go/emit.js";
import { goCandidates, type SpellRow } from "../src/client/names/collisions.js";

/** The Go method ladder, now in the client model (src/client/names/collisions.ts goCandidates), with the old call shape. */
function goMethodNames(tsMethod: string, op: { id: string; stream?: boolean }, serviceField: string, rows: boolean): string[] {
  return goCandidates(tsMethod, { operationId: op.id, stream: Boolean(op.stream), rows } as SpellRow, serviceField);
}
import { goFormat } from "../src/go/format.js";
import { runGoGate } from "../src/go/gate.js";
import { goPlanFor, runGo } from "../src/go/harness.js";
import { startReferenceServer } from "../src/serve.js";
import { goExported, goPackageName, sanitizeDoc } from "../src/go/names.js";
import { writeGenerated } from "../src/write.js";

const HARBOR = "examples/harbor/openapi.yaml";
const ADYEN = "corpus/raw/adyen-checkout.json";

function kit(path: string, text = readFileSync(path, "utf8")): Record<string, string> {
  return generateSurfaces(parseOpenApi(path, text), { sanitizeIds: true }).files;
}

function goSources(files: Record<string, string>): string {
  return Object.entries(files).filter(([name]) => name.startsWith("go/") && name.endsWith(".go") && !name.endsWith("_test.go")).map(([, text]) => text).join("\n");
}

function gate(files: Record<string, string>, test = true) {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-go-test-"));
  writeGenerated(dir, files);
  return runGoGate(join(dir, "go"), { test });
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

describe("generated Go module", () => {
  it("passes gofmt -l, go vet, go build and go test on Harbor", () => {
    const result = gate(kit(HARBOR));
    expect(result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok)).toEqual([]);
    expect(result.status).toBe("clean");
  }, 180_000);

  it("passes the same gate on a mid-size spec (Adyen Checkout, 28 operations)", () => {
    const result = gate(kit(ADYEN));
    expect(result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok)).toEqual([]);
  }, 240_000);

  it("takes context.Context first on every operation and never any in a signature", () => {
    for (const path of [HARBOR, ADYEN]) {
      const source = goSources(kit(path));
      const methods = [...source.matchAll(/^func \(s \*\w+Service\) ([A-Z]\w*)\(([^)]*)\) ([^{]+)\{/gm)];
      expect(methods.length).toBeGreaterThan(5);
      for (const [, name, args, returns] of methods) {
        expect(args!.startsWith("ctx context.Context"), `${name}(${args})`).toBe(true);
        expect(`${args} ${returns}`, name).not.toMatch(/\bany\b|interface\{\}/);
      }
    }
  });

  it("carries the customer's brand, never Lockstep's", () => {
    const files = kit(HARBOR);
    const go = Object.entries(files).filter(([name]) => name.startsWith("go/")).map(([, text]) => text).join("\n");
    expect(go).not.toMatch(/LOCKSTEP_|lockstep-generated|package lockstep/);
    expect(files["go/go.mod"]).toBe("module example.com/harbor\n\ngo 1.24\n");
    expect(files["go/client.go"]).toContain('EnvAPIKey = "HARBOR_API_KEY"');
    expect(files["go/client.go"]).toMatch(/var userAgent = "Harbor\/Go /);
  });

  it("keeps absent, null and value apart and encodes integers as int64", () => {
    const models = kit(HARBOR)["go/models.go"]!;
    expect(models).toMatch(/Phone +Nullable\[string\] +`json:"phone,omitzero"`/);
    expect(models).toMatch(/Total +int64 +`json:"total"`/);
    expect(models).toMatch(/NextCursor Nullable\[string\] `json:"next_cursor,omitzero"`/);
    expect(models).toMatch(/ExtraFields map\[string\]json\.RawMessage `json:"-"`/);
  });

  it("reaches every query parameter through a params struct", () => {
    const orders = kit(HARBOR)["go/orders.go"]!;
    expect(orders).toContain("func (s *OrdersService) List(ctx context.Context, params *ListOrdersParams, opts ...Option) (*OrderPage, error)");
    for (const field of [/Cursor \*string/, /Limit +\*int64/, /Status \*OrderStatus/, /Sort +\*string/]) expect(orders).toMatch(field);
    expect(orders).toContain('r.query.Add("limit", strconv.FormatInt(*p.Limit, 10))');
    expect(orders).toContain("func (s *OrdersService) ListAutoPaging(ctx context.Context, params *ListOrdersParams, opts ...Option) iter.Seq2[Order, error]");
  });

  it("gives identical inline enums one Go type", () => {
    const files = kit(HARBOR);
    const go = goSources(files);
    expect(go.match(/^type OrderStatus string$/gm)?.length).toBe(1);
    expect(files["go/models.go"]).toMatch(/Status +\*OrderStatus +`json:"status,omitempty"`/);
  });

  it("mints an Idempotency-Key when the operation declares the header, and only then", () => {
    const text = spec({
      "/charges": {
        post: {
          operationId: "createCharge",
          parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { amount: { type: "integer" } } } } } },
          responses: ok({ type: "object", properties: { id: { type: "string" } } }),
        },
      },
      "/refunds": {
        post: { operationId: "createRefund", responses: ok({ type: "object", properties: { id: { type: "string" } } }) },
      },
    });
    const source = goSources(kit("fixture.json", text));
    expect(source).toMatch(/route: +"\/charges",[\s\S]{0,200}mintKey: +true/);
    expect(source).not.toMatch(/route: +"\/refunds",[\s\S]{0,120}mintKey/);
  });

  it("compiles a schema that contains itself by making the self field a pointer", () => {
    const text = spec(
      { "/nodes/{id}": { get: { operationId: "getNode", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: ok({ $ref: "#/components/schemas/Node" }) } } },
      { Node: { type: "object", required: ["id", "parent"], properties: { id: { type: "string" }, parent: { $ref: "#/components/schemas/Node" } } } },
    );
    const files = kit("fixture.json", text);
    const result = gate(files, false);
    expect(result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok)).toEqual([]);
  }, 120_000);

  it("keeps a member a struct tag cannot spell in ExtraFields, never in a raw tag (review: a,b sent as a)", () => {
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
    const files = kit("fixture.json", text);
    const models = files["go/models.go"]!;
    expect(models).toMatch(/\tID +string +`json:"id"`/);
    expect(models).toMatch(/\tField +int64 +`json:"-,"`/);
    for (const name of odd.slice(0, 4)) expect(models, name).not.toContain(`json:${JSON.stringify(name)}`);
    const pkg = /^package (\w+)$/m.exec(files["go/client.go"]!)![1];
    const wire = JSON.stringify(Object.fromEntries([["id", "o_1"], ...odd.map((name, index) => [name, index + 1])]));
    files["go/odd_test.go"] = [
      `package ${pkg}`,
      "",
      "import (",
      '\t"encoding/json"',
      '\t"reflect"',
      '\t"testing"',
      ")",
      "",
      "func TestOddMembersRoundTrip(t *testing.T) {",
      `\tin := []byte(${JSON.stringify(wire)})`,
      "\tvar v Odd",
      "\tif err := json.Unmarshal(in, &v); err != nil {",
      "\t\tt.Fatal(err)",
      "\t}",
      "\tout, err := json.Marshal(v)",
      "\tif err != nil {",
      "\t\tt.Fatal(err)",
      "\t}",
      "\tvar want, got any",
      "\t_ = json.Unmarshal(in, &want)",
      "\t_ = json.Unmarshal(out, &got)",
      `\tif !reflect.DeepEqual(want, got) || v.ID != "o_1" {`,
      '\t\tt.Fatalf("round trip = %s, want %s", out, in)',
      "\t}",
      "}",
      "",
    ].join("\n");
    const result = gate(files);
    expect(result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok)).toEqual([]);
  }, 120_000);

  it("keeps markdown spec prose gofmt clean", () => {
    const description = "# Orders\n\nList orders.\n\n- first item\n- second item\n    indented code\n1. numbered\n\nSingle line heading\n\n[docs]: https://example.com";
    const text = spec({ "/orders": { get: { operationId: "listOrders", summary: "List orders", description, responses: ok({ type: "array", items: { type: "object", properties: { id: { type: "string" } } } }) } } }, {}, { description });
    const result = gate(kit("fixture.json", text), false);
    expect(result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok)).toEqual([]);
    expect(sanitizeDoc("Liveness")).toBe("Liveness.");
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

  it("builds, and spells a union query value the way the TypeScript client does", () => {
    const files = kit("fixture.json", text);
    const source = goSources(files);
    expect(source).toMatch(/func \(s \*\w+\) Get\(ctx context\.Context, workflowID string,/);
    expect(source.match(/^func paramValues\(/gm)?.length).toBe(1);
    const unionType = /Has (\w+) `json:"has,omitempty"`/.exec(source)?.[1];
    const service = /func \(s \*(\w+)\) \w+\(ctx context\.Context, org string/.exec(source)?.[1];
    const method = /func \(s \*\w+\) (\w+)\(ctx context\.Context, org string/.exec(source)?.[1];
    const params = /org string, params \*(\w+),/.exec(source)?.[1];
    expect([unionType, service, method, params].every(Boolean), source.slice(0, 400)).toBe(true);
    const field = /^\t(\w+) +\*?(\w+)\n/m.exec(files["go/client.go"]!.split("type Client struct {")[1]!.split("}")[0]!.split("\n").filter((line) => line.includes(`*${service}`)).join("\n") + "\n")?.[1];
    expect(field).toBeTruthy();
    const pkg = /^package (\w+)$/m.exec(files["go/client.go"]!)![1];
    files["go/wire_test.go"] = [
      `package ${pkg}`,
      "",
      "import (",
      '\t"context"',
      '\t"net/http"',
      '\t"net/http/httptest"',
      '\t"testing"',
      ")",
      "",
      "func TestUnionWire(t *testing.T) {",
      "\tvar seen []string",
      "\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {",
      "\t\tseen = append(seen, r.URL.RequestURI())",
      '\t\t_, _ = w.Write([]byte("[]"))',
      "\t}))",
      "\tdefer srv.Close()",
      "\tc := NewClient(WithBaseURL(srv.URL))",
      `\tone, _ := ${unionType}FromString("patch")`,
      `\tif _, err := c.${field}.${method}(context.Background(), "acme", &${params}{Has: one}); err != nil {`,
      "\t\tt.Fatal(err)",
      "\t}",
      `\tif _, err := c.${field}.${method}(context.Background(), "acme", &${params}{}); err != nil {`,
      "\t\tt.Fatal(err)",
      "\t}",
      '\tif len(seen) != 2 || seen[0] != "/orgs/acme/alerts?has=patch" || seen[1] != "/orgs/acme/alerts" {',
      '\t\tt.Fatalf("wire %q", seen)',
      "\t}",
      "}",
      "",
    ].join("\n");
    const result = gate(files);
    expect(result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok)).toEqual([]);
  }, 180_000);
});

describe("Go names", () => {
  it("spells initialisms the Go way", () => {
    expect(goExported("customer_id")).toBe("CustomerID");
    expect(goExported("listOrders")).toBe("ListOrders");
    expect(goExported("api_url")).toBe("APIURL");
    expect(goExported("2fa")).toBe("V2fa");
  });

  it("names the package after the product, never a keyword or a shadowed import", () => {
    expect(goPackageName("Harbor")).toBe("harbor");
    expect(goPackageName("Whop API")).toBe("whop");
    expect(goPackageName("HTTP")).toBe("httpapi");
    expect(goPackageName("Type")).toBe("typeapi");
  });

  it("derives the module path from publish.repository", () => {
    expect(goModulePath("harbor", "https://github.com/Acme/harbor-sdk.git")).toBe("github.com/acme/harbor-sdk/go");
    expect(goModulePath("harbor", "git@github.com:acme/harbor-sdk.git")).toBe("github.com/acme/harbor-sdk/go");
    expect(goModulePath("harbor")).toBe("example.com/harbor");
    // From v2 on the major version is part of the path, or go get refuses the tag.
    expect(goModulePath("harbor", "https://github.com/acme/harbor-sdk", "2.3.0")).toBe("github.com/acme/harbor-sdk/go/v2");
    expect(goModulePath("harbor", undefined, "1.9.0")).toBe("example.com/harbor");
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

  it("formats idempotently", () => {
    const once = goFormat("type T struct {\n\tID string `json:\"id\"`\n\tPhoneNumber *string `json:\"phone\"`\n}\n\nvar v = T{\n\tID: \"a  b\",\n\tPhoneNumber: nil,\n}\n");
    expect(goFormat(once)).toBe(once);
    expect(once).toContain('\tID:          "a  b",');
  });

  it("does not read a backtick inside a quoted string as a raw string (f`x stopped alignment)", () => {
    const source = 'func f(r *request) {\n\tr.query.Add("f`x", v)\n}\n\nvar r = &request{\n\tmethod: "POST",\n\troute: "/odd",\n}\n';
    expect(goFormat(source)).toContain('\tmethod: "POST",\n\troute:  "/odd",');
    const raw = "var s = `a\nb \"`\nvar t = T{\n\tA: 1,\n\tBB: 2,\n}\n";
    expect(goFormat(raw)).toContain("\tA:  1,\n\tBB: 2,");
  });
});

describe("check runs the Go SDK against HTTP", () => {
  const ir = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8"));

  it("reports a Go column that passes on Harbor", async () => {
    const report = await runLocalCheck(ir, { claims: false });
    expect(report.claims[0]?.ok, report.claims[0]?.detail).toBe(true);
    expect(report.claims[0]?.detail).toContain("async Python, and Go matched HTTP");
    expect(report.go).toEqual({ ran: true, detail: `${report.scenarios} scenarios replayed through the generated Go SDK` });
  }, 180_000);

  it("passes on an API at 2.x, whose module path ends in /v2 (review blocker: go.mod required v0.0.0)", async () => {
    const v2 = parseOpenApi(HARBOR, readFileSync(HARBOR, "utf8").replace(/^ {2}version: .*$/m, '  version: "2.0.0"'));
    expect(v2.version).toBe("2.0.0");
    const report = await runLocalCheck(v2, { claims: false });
    expect(report.claims[0]?.ok, report.claims[0]?.detail).toBe(true);
    expect(report.claims[0]?.detail).toContain("async Python, and Go matched HTTP");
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
    expect(report.claims[0]?.detail).toContain("generated Go did not build");
  }, 180_000);

  it("goes red when the Go SDK calls the wrong path", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const before = files["go/customers.go"]!;
    files["go/customers.go"] = before.replace('"/v1/customers/" + escapePathParam(id)', '"/v1/customerz/" + escapePathParam(id)');
    expect(files["go/customers.go"]).not.toBe(before);
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(report.claims[0]?.detail).toMatch(/generated Go .*path: expected \/v1\/customers\//);
  }, 180_000);

  it("goes red when a Go model misnames a JSON field", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const before = files["go/models.go"]!;
    files["go/models.go"] = before.replace('`json:"email"`', '`json:"mail"`');
    expect(files["go/models.go"]).not.toBe(before);
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(report.claims[0]?.detail).toContain("generated Go");
  }, 180_000);

  it("goes red when the emitter drops a declared query parameter (review: WithQueryParam sent it and check passed)", async () => {
    // What an emitter that loses `limit` writes: no field, no apply line, and
    // no row in the plan the harness reads.
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const before = files["go/orders.go"]!;
    let orders = before
      .replace(/\t\/\/ Limit is the "limit" query parameter\.\n\tLimit +\*int64 +`json:"limit,omitempty"`\n/, "")
      .replace(/\tif p\.Limit != nil \{\n\t\tr\.query\.Add\("limit", strconv\.FormatInt\(\*p\.Limit, 10\)\)\n\t\}\n/, "");
    if (!orders.includes("strconv.")) orders = orders.replace('\t"strconv"\n', "");
    expect(orders).not.toMatch(/\tLimit |p\.Limit/);
    files["go/orders.go"] = orders;
    const plan = goPlanFor(ir, files);
    const row = plan.operations.find((item) => item.route === "GET /v1/orders")!;
    expect(row.params?.fields.some((field) => field.wire === "limit")).toBe(true);
    row.params!.fields = row.params!.fields.filter((field) => field.wire !== "limit");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-go-test-"));
    writeGenerated(dir, files);
    const server = await startReferenceServer(ir);
    try {
      const [observed] = await runGo(join(dir, "go"), plan, ir, [{ name: "list orders", operationId: "listOrders", args: {}, query: { limit: 2 } }], { baseUrl: server.url, token: server.token });
      expect(observed?.ok, JSON.stringify(observed?.request)).toBe(false);
      expect(observed?.error).toContain("the Go params struct has no field for query parameter limit");
    } finally {
      await server.close();
    }
  }, 180_000);

  it("goes red when a Go model is missing a declared field (review: ExtraFields carried it and check passed)", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const before = files["go/models.go"]!;
    const models = before
      .replace(/(type NewCustomer struct \{\n)\tEmail +string +`json:"email"`\n/, "$1")
      .replace(/(type Order struct \{\n(?:\t.*\n){3})\tTotal +int64 +`json:"total"`\n/, "$1")
      .replace('var newCustomerFields = map[string]struct{}{"email": {}, ', "var newCustomerFields = map[string]struct{}{")
      .replace('"total": {}, ', "");
    expect(models.match(/json:"email"|json:"total"|"total": \{\}/g)?.length ?? 0, "every mutation applied").toBe((before.match(/json:"email"|json:"total"|"total": \{\}/g)?.length ?? 0) - 3);
    files["go/models.go"] = models;
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(report.claims[0]?.detail).toContain("Go type NewCustomer has no field for declared property email");
    expect(report.claims[0]?.detail).toContain("Go type Order has no field for declared property total");
  }, 180_000);

  it("goes red when the Go pager walks the wrong continuation", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    const before = files["go/pagination.go"]!;
    files["go/pagination.go"] = before.replace("q.Set(spec.param, cursor)", 'q.Set(spec.param, cursor+"x")');
    expect(files["go/pagination.go"]).not.toBe(before);
    const report = await runLocalCheck(ir, { files, claims: false });
    expect(report.claims[0]?.ok).toBe(false);
    expect(report.claims[0]?.detail).toMatch(/generated Go .*pagination/);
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

  /** Generate the kit, add one test file that calls the generated methods, run the gate. */
  function probe(text: string, name: string, body: (names: { pkg: string; call: (result: RegExp) => string }) => string, path = "fixture.json") {
    const files = kit(path, text);
    const source = goSources(files);
    const pkg = /^package (\w+)$/m.exec(files["go/client.go"]!)![1]!;
    const fields = files["go/client.go"]!.split("type Client struct {")[1]!.split("\n}")[0]!;
    const call = (result: RegExp): string => {
      const match = new RegExp(String.raw`^func \(s \*(\w+)\) (\w+)\(ctx context\.Context[^)]*\) \(${result.source}, error\)`, "m").exec(source);
      expect(match, `no method returns ${result.source}`).toBeTruthy();
      const field = new RegExp(String.raw`^\t(\w+) +\*${match![1]}$`, "m").exec(fields)?.[1];
      expect(field, `no Client field of type *${match![1]}`).toBeTruthy();
      return `c.${field}.${match![2]}`;
    };
    files[`go/${name}_test.go`] = body({ pkg, call });
    const result = gate(files);
    return result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok);
  }

  it("lets a stream and a download outlive the per-attempt timeout (review: 3 of 10 events, then deadline exceeded)", () => {
    const failing = probe(relay, "slow_body", ({ pkg, call }) => `package ${pkg}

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
\tst, err := ${call(/\*Stream\[.+\]/)}(context.Background())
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
\tbody, err := ${call(/io\.ReadCloser/)}(context.Background(), "file_1")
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
\t_, err := ${call(/\*Stream\[.+\]/)}(context.Background())
\tif !errors.Is(err, context.DeadlineExceeded) || time.Since(started) > 2*time.Second {
\t\tt.Fatalf("err = %v after %v, want context.DeadlineExceeded after about 50ms", err, time.Since(started))
\t}
}
`);
    expect(failing).toEqual([]);
  }, 180_000);

  it("keeps the query credential and the filled path out of a transport error (review: *url.Error spelled the URL)", () => {
    const failing = probe(relay, "transport_error", ({ pkg, call }) => `package ${pkg}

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
\t_, err := ${call(/\*[A-Z]\w*/)}(context.Background(), "cus_private_123")
\tleaks(t, err)
}

func TestTimeoutKeepsTheURLOutAndItsIdentity(t *testing.T) {
\tsrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
\tdefer srv.Close()
\tc := NewClient(WithBaseURL(srv.URL), WithAPIKey("sk_live_SECRET"), WithMaxRetries(0), WithTimeout(50*time.Millisecond))
\t_, err := ${call(/\*[A-Z]\w*/)}(context.Background(), "cus_private_123")
\tleaks(t, err)
\tif !errors.Is(err, context.DeadlineExceeded) {
\t\tt.Fatalf("err = %v, want context.DeadlineExceeded", err)
\t}
\tctx, cancel := context.WithCancel(context.Background())
\tcancel()
\t_, err = ${call(/\*[A-Z]\w*/)}(ctx, "cus_private_123")
\tleaks(t, err)
\tif !errors.Is(err, context.Canceled) {
\t\tt.Fatalf("err = %v, want context.Canceled", err)
\t}
}
`);
    expect(failing).toEqual([]);
  }, 180_000);

  it("walks pages through an HTTPDoer that leaves Response.Request unset (review: nil pointer panic)", () => {
    const failing = probe(readFileSync(HARBOR, "utf8"), "bare_doer", ({ pkg }) => `package ${pkg}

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
    expect(failing).toEqual([]);
  }, 180_000);
});

