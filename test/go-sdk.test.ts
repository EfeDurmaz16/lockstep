import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runLocalCheck } from "../src/check.js";
import { generateSurfaces } from "../src/generate.js";
import { goModulePath } from "../src/go/emit.js";
import { goFormat } from "../src/go/format.js";
import { runGoGate } from "../src/go/gate.js";
import { goExported, goPackageName, sanitizeDoc } from "../src/go/names.js";
import { parseOpenApi } from "../src/parse.js";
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

  it("keeps markdown spec prose gofmt clean", () => {
    const description = "# Orders\n\nList orders.\n\n- first item\n- second item\n    indented code\n1. numbered\n\nSingle line heading\n\n[docs]: https://example.com";
    const text = spec({ "/orders": { get: { operationId: "listOrders", summary: "List orders", description, responses: ok({ type: "array", items: { type: "object", properties: { id: { type: "string" } } } }) } } }, {}, { description });
    const result = gate(kit("fixture.json", text), false);
    expect(result.status === "skipped" ? result.reason : result.steps.filter((step) => !step.ok)).toEqual([]);
    expect(sanitizeDoc("Liveness")).toBe("Liveness.");
  }, 120_000);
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
  });

  it("formats idempotently", () => {
    const once = goFormat("type T struct {\n\tID string `json:\"id\"`\n\tPhoneNumber *string `json:\"phone\"`\n}\n\nvar v = T{\n\tID: \"a  b\",\n\tPhoneNumber: nil,\n}\n");
    expect(goFormat(once)).toBe(once);
    expect(once).toContain('\tID:          "a  b",');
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
