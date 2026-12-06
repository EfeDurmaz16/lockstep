// The native Go pack (design-pr6 E.1, E.2) on real specs: Harbor, Resend and every fixture spec of the
// vectors. Each kit is written to disk and checked by the Go toolchain itself: gofmt -l prints nothing,
// go vet, go build and go test pass (the emitted tests run against the runtime's loopback server, real
// sockets). bind accepts the pack's account, the surface manifest carries the pack's bindings, the
// resource files stay within 40 lines per operation and no file passes 50,000 lines. The pack is called
// directly, the way sdkGroups (src/emit/registry.ts) calls it inside generate.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bind } from "../src/client/bind.js";
import { surfaceManifestOf } from "../src/client/manifest.js";
import { planClient } from "../src/client/plan.js";
import { goApiMd, goPack } from "../src/emit/go/index.js";
import { emitContextOf } from "../src/emit/registry.js";
import { lineCount } from "../src/emit/stats.js";
import type { EmitContext, EmitResult } from "../src/emit/pack.js";
import { indexGraph } from "../src/graph/index.js";
import { openApi } from "../src/graph/lower.js";
import { inputsOf } from "../src/kit/inputs.js";
import { goToolEnv } from "../src/wirekit/env.js";
import { bodyJson, header } from "../src/wirekit/exchange.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { startWorker, type LoadSpec, type WorkerClient } from "../src/wirekit/worker.js";
import { runAsync } from "./helpers/run-async.js";
import { CREATE_CUSTOMER, GET_CUSTOMER, LIST_ORDERS, createCustomerScript, customer, getCustomerScript, notFoundScript, twoPageScript } from "./helpers/wirekit-harbor.js";

const ROOT = resolve(".");
const SCRATCH = process.env.LOCKSTEP_EMIT_GO_SCRATCH ?? join(tmpdir(), `emit-go-${process.pid}`);
const KEEP = process.env.LOCKSTEP_EMIT_GO_KEEP === "1";
const GO_ENV = goToolEnv({ GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOSUMDB: "off", GOWORK: "off", CGO_ENABLED: "0", ...(process.env.GOCACHE ? { GOCACHE: process.env.GOCACHE } : {}) });
const hasGo = spawnSync("go", ["version"], { env: GO_ENV }).status === 0;

const VECTOR_SPECS = readdirSync(join(ROOT, "runtime/vectors/specs")).filter((name) => name.endsWith(".yaml")).sort();
/**
 * `budget`: the kit is held to gate G6-08.go (40 resource lines per operation), which is measured on real API
 * kits. A vector fixture spec puts one or two operations in each service file, so the per-file header and
 * service type dominate; those kits are measured and reported, not held to the gate.
 */
const SPECS: readonly { id: string; path: string; budget: boolean }[] = [
  { id: "harbor", path: "examples/harbor/openapi.yaml", budget: true },
  { id: "resend", path: "test/fixtures/audit-corpus/resend.yaml", budget: true },
  ...VECTOR_SPECS.map((name) => ({ id: `vectors-${name.replace(/\.yaml$/, "")}`, path: `runtime/vectors/specs/${name}`, budget: false })),
  ...(process.env.LOCKSTEP_EMIT_GO_SPECS ?? "").split(",").filter(Boolean).map((path, position) => ({ id: `extra-${position}`, path, budget: true })),
];
const measured: string[] = [];

afterAll(() => {
  if (measured.length) console.info(`Go resource lines per operation:\n${measured.join("\n")}`);
  if (!KEEP) rmSync(SCRATCH, { recursive: true, force: true });
});

function contextOf(specPath: string, sdk?: Record<string, unknown>): EmitContext {
  const path = resolve(ROOT, specPath);
  const text = readFileSync(path, "utf8");
  const graph = openApi(path, { text }).graph;
  const base = inputsOf({}, { cwd: ROOT, project: null, specOverride: path, specText: text });
  const inputs = sdk ? { ...base, client: { ...base.client, sdk } } : base;
  const model = planClient(graph, inputs.client, inputs.lock);
  return emitContextOf(model, graph, indexGraph(graph), inputs, "go");
}

function writeKit(id: string, result: EmitResult): string {
  const dir = join(SCRATCH, id);
  rmSync(dir, { recursive: true, force: true });
  for (const file of result.files) {
    const target = join(dir, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.text());
  }
  return dir;
}

async function run(command: string, args: string[], cwd: string): Promise<{ status: number | null; out: string }> {
  const result = await runAsync(command, args, { cwd, env: GO_ENV, timeoutMs: 600_000 });
  return { status: result.status, out: `${result.stdout}${result.stderr}`.trim() };
}

/**
 * A test file that calls every example the pack renders, so `go vet` type-checks them. Each sits in a function shaped
 * as the example programs' (src/emit/go/snippet.ts: it returns a value and an error), so the lines that build a union
 * value first may return their error.
 */
function examplesProgram(ctx: EmitContext, result: EmitResult): string {
  const pkg = ctx.model.identity.packages.goPackage;
  const bodies = result.emitted.operations.map((row, position) => {
    const source = goPack.example(ctx, row.key);
    const names = source.split("\n").at(-1)!.split(/:?=/)[0]!.split(",").map((name) => name.trim());
    const lines = source.split("\n").map((line) => `\t${line}`).join("\n");
    return `func lockstepExample${position}(ctx context.Context, client *${pkg}.Client) (any, error) {\n${lines}\n\t${names.map(() => "_").join(", ")} = ${names.join(", ")}\n\treturn nil, nil\n}`;
  });
  // An example may read a raw bytes body from a string (strings.NewReader), and give a member a struct does not declare as its JSON.
  return `package ${pkg}_test\n\nimport (\n\t"context"\n\t"encoding/json"\n\t"strings"\n\n\t${pkg} ${JSON.stringify(ctx.model.identity.packages.goModule)}\n)\n\nvar _ = context.Background\nvar _ = json.Marshal\nvar _ = strings.NewReader\nvar _ = ${pkg}.NewClient\n\n${bodies.join("\n\n")}\n`;
}

/** The resource files as bench gate G6-08.go counts them (bench/gates/pr6/kits.ts GO_NOT_RESOURCE). */
const GO_NOT_RESOURCE = /^(client|option|options|errors|doc|models?(_[\w]+)?|types|pagination|runtime[\w]*|hooks|stream[\w]*|webhooks?)\.go$|_test\.go$/;

describe.skipIf(!hasGo)("the Go pack writes kits the Go toolchain accepts", () => {
  for (const spec of SPECS) {
    it(`${spec.id}: gofmt, vet, build and the emitted tests; bind; line budgets`, async () => {
      const ctx = contextOf(spec.path);
      const result = goPack.emit(ctx);
      const dir = writeKit(spec.id, result);
      const go = join(dir, "go");

      const gofmt = await run("gofmt", ["-l", "."], go);
      expect(gofmt.status, gofmt.out).toBe(0);
      expect(gofmt.out, "gofmt -l lists files it would rewrite").toBe("");
      // Every example call the pack gives (LanguagePack.example) must compile against the kit: vet type-checks it.
      writeFileSync(join(go, "lockstep_examples_test.go"), examplesProgram(ctx, result));
      for (const args of [["vet", "./..."], ["build", "./..."], ["test", "-count=1", "./..."]]) {
        const step = await run("go", args, go);
        expect(step.status, `go ${args.join(" ")}\n${step.out.slice(0, 4000)}`).toBe(0);
      }

      expect(() => bind(ctx.model, [result.emitted])).not.toThrow();
      const manifest = surfaceManifestOf(ctx.model, ctx.graph, [result.emitted]);
      for (const row of result.emitted.operations) {
        const manifestRow = manifest.operations.find((operation) => operation.key === row.key);
        expect(manifestRow?.go, row.key).toEqual(row.binding);
      }

      const resourceFiles = result.files.filter((file) => file.path.startsWith("go/") && !file.path.slice(3).includes("/") && file.path.endsWith(".go") && !GO_NOT_RESOURCE.test(file.path.slice(3)));
      const resourceLines = resourceFiles.reduce((sum, file) => sum + lineCount(file.text()), 0);
      const operations = result.emitted.operations.length;
      measured.push(`  ${spec.id}: ${operations ? (resourceLines / operations).toFixed(2) : "-"} (${resourceLines} lines, ${operations} operations, ${resourceFiles.length} files)`);
      if (spec.budget && operations) expect(resourceLines / operations, `${resourceLines} resource lines for ${operations} operations`).toBeLessThanOrEqual(40);
      for (const file of result.files) expect(lineCount(file.text()), file.path).toBeLessThanOrEqual(50_000);
      expect(result.stats.operations).toBe(operations);

      // Three tests per operation (gate G6-18 counts top-level tests).
      const tests = result.files.filter((file) => file.path.endsWith("_test.go")).flatMap((file) => [...file.text().matchAll(/^func (Test\w+)\(/gm)].map((match) => match[1]!));
      expect(tests.filter((name) => /(RequiredOnly|AllParams|RawResponse)$/.test(name)).length).toBe(3 * operations);

      // The api.md section lists every method, stream and pager with its route.
      const apiMd = goApiMd(ctx);
      const methods = [...apiMd.matchAll(/<code title="/g)].length;
      const extras = result.emitted.operations.filter((row) => row.pager).length + ctx.descriptors.size - result.emitted.operations.length;
      expect(methods).toBeGreaterThanOrEqual(operations + extras);
    }, 600_000);
  }
});

describe.skipIf(!hasGo)("the Go example sends the members a struct does not declare", () => {
  it("in ExtraFields, at the top, in a list item and in a union variant, and the examples vet", async () => {
    const path = join(SCRATCH, "open-bodies.yaml");
    mkdirSync(SCRATCH, { recursive: true });
    writeFileSync(path, OPEN_BODIES);
    const ctx = contextOf(path);
    const result = goPack.emit(ctx);
    const pkg = ctx.model.identity.packages.goPackage;
    expect(goPack.example(ctx, "POST /publish")).toContain('ExtraFields: map[string]json.RawMessage{"repository": json.RawMessage(`"mona-hello"`)}');
    expect(goPack.example(ctx, "PUT /spaces")).toContain('{ExtraFields: map[string]json.RawMessage{"id": json.RawMessage(`789`), "_destroy": json.RawMessage(`true`)}}');
    // GitHub's check runs: members beside a oneOf on status ride in the variant's ExtraFields.
    const check = goPack.example(ctx, "POST /checks");
    expect(check).toMatch(new RegExp(`:= ${pkg}\\.\\w+From\\w+\\(${pkg}\\.\\w+\\{.*ExtraFields: map\\[string\\]json\\.RawMessage\\{"name": json\\.RawMessage\\(\`"readme"\`\\)`));
    const go = join(writeKit("open-bodies", result), "go");
    writeFileSync(join(go, "lockstep_examples_test.go"), examplesProgram(ctx, result));
    const vet = await run("go", ["vet", "./..."], go);
    expect(vet.status, vet.out.slice(0, 4000)).toBe(0);
  }, 600_000);
});

describe.skipIf(!hasGo)("the kernel Go host drives a native kit through the pack's bindings", () => {
  let server: RecordingServer;
  let worker: WorkerClient;
  let cacheDir: string;

  beforeAll(async () => {
    const ctx = contextOf("examples/harbor/openapi.yaml");
    const result = goPack.emit(ctx);
    const dir = writeKit("host-harbor", result);
    const bindings = Object.fromEntries(result.emitted.operations.map((row) => [row.key, goPack.binding(ctx, row.key)]));
    cacheDir = join(SCRATCH, "host-cache");
    mkdirSync(cacheDir, { recursive: true });
    server = await startRecordingServer();
    const spec: LoadSpec = { target: "go", entry: join(dir, "go"), credentials: { apiKey: "canary-1" }, bindings };
    worker = await startWorker(server, spec, { callTimeoutMs: 60_000, cacheDir });
  }, 300_000);

  afterAll(async () => {
    await worker?.close();
    await server?.close();
  });

  it("makes a value call with the credential, decodes into the SDK type", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "call", { script: getCustomerScript });
    expect(result.outcome.kind).toBe("value");
    if (result.outcome.kind !== "value") return;
    expect(result.outcome.value).toMatchObject({ id: customer.id, email: customer.email, name: customer.name });
    expect(result.wire[0]!.request.path).toBe("/v1/customers/cus_1");
    expect(header(result.wire[0]!.request, "authorization")).toBe("Bearer canary-1");
  });

  it("sends the body and the per-call idempotency key", async () => {
    const result = await worker.call(CREATE_CUSTOMER, { body: { email: "b@example.com", name: "B" } }, "call", { script: createCustomerScript, options: { idempotencyKey: "idem-go", maxRetries: 0 } });
    expect(result.outcome.kind).toBe("value");
    expect(bodyJson(result.wire[0]!.request)).toMatchObject({ ok: true, value: { email: "b@example.com", name: "B" } });
    expect(header(result.wire[0]!.request, "idempotency-key")).toBe("idem-go");
  });

  it("surfaces a 404 as the runtime's APIError with status and request ID", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_404" } }, "call", { script: notFoundScript });
    expect(result.outcome).toMatchObject({ kind: "error", error: { className: "APIError", isSdkError: true, status: 404, requestId: "req_404" } });
  });

  it("walks two pages with the pager: three items, the cursor carried", async () => {
    const result = await worker.call(LIST_ORDERS, { query: { limit: 2 } }, "iterate", { script: twoPageScript, limit: 10 });
    expect(result.outcome.kind).toBe("value");
    if (result.outcome.kind !== "value") return;
    expect((result.outcome.items ?? []).map((item) => (item as { id: string }).id)).toEqual(["ord_1", "ord_2", "ord_3"]);
    expect(new URLSearchParams(result.wire[1]!.request.query).get("cursor")).toBe("c2");
  });

  it("gives the raw response through WithResponseInto", async () => {
    const result = await worker.call(GET_CUSTOMER, { path: { id: "cus_1" } }, "raw", { script: getCustomerScript });
    expect(result.outcome.kind === "value" && (result.outcome.value as { status: number }).status).toBe(200);
  });
});

describe("the Go pack's files and settings", () => {
  it("vendors the runtime byte for byte with a generated constants.go equal to kitConstants", async () => {
    const ctx = contextOf("runtime/vectors/specs/oauth.yaml");
    const result = goPack.emit(ctx);
    const paths = result.files.map((file) => file.path);
    for (const file of ctx.runtime.files.filter((entry) => entry.role === "runtime")) {
      const kitFile = result.files.find((entry) => entry.path === `go/internal/runtime/${file.to}`);
      expect(kitFile?.text(), file.from).toBe(file.text);
    }
    expect(paths).toContain("go/internal/runtime/constants.go");
    expect(paths).toContain("go/internal/runtime/testing.go");
    expect(paths.some((path) => path.startsWith("go/otel/"))).toBe(false);
    expect(result.stamp).toMatchObject({ target: "go", root: "go/internal/runtime", rewrites: [] });
    if (!hasGo) return;
    // The literal decodes back to the data: a Go test inside the vendored package compares it with the JSON.
    for (const spec of ["examples/harbor/openapi.yaml", "runtime/vectors/specs/oauth.yaml", "runtime/vectors/specs/options.yaml", "runtime/vectors/specs/auth.yaml"]) {
      const specCtx = contextOf(spec);
      const dir = writeKit(`constants-${spec.split("/").at(-1)}`, goPack.emit(specCtx));
      const pkg = join(dir, "go/internal/runtime");
      writeFileSync(join(pkg, "lockstep_constants.json"), JSON.stringify(specCtx.constants));
      writeFileSync(join(pkg, "lockstep_constants_test.go"), CONSTANTS_CHECK);
      const step = await run("go", ["test", "-count=1", "-run", "TestLockstepConstantsEqualKitConstants", "."], pkg);
      expect(step.status, `${spec}\n${step.out}`).toBe(0);
    }
  }, 300_000);

  it("is deterministic: two emits from fresh contexts give the same files", () => {
    const text = (result: EmitResult) => result.files.map((file) => `${file.path}\n${file.text()}`).join("\0");
    expect(text(goPack.emit(contextOf("test/fixtures/audit-corpus/resend.yaml")))).toBe(text(goPack.emit(contextOf("test/fixtures/audit-corpus/resend.yaml"))));
  });

  it.skipIf(!hasGo)("an optional body left nil sends no request body", async () => {
    const dir = writeKit("nil-body", goPack.emit(contextOf("examples/harbor/openapi.yaml")));
    writeFileSync(join(dir, "go/lockstep_nil_body_test.go"), NIL_BODY_CHECK);
    const step = await run("go", ["test", "-count=1", "-run", "TestLockstepNilOptionalBody", "."], join(dir, "go"));
    expect(step.status, step.out).toBe(0);
  }, 300_000);

  it("writes hooks.go as the user's file and the module path in go.mod", () => {
    const ctx = contextOf("examples/harbor/openapi.yaml");
    const result = goPack.emit(ctx);
    const hooks = result.files.find((file) => file.path === "go/hooks.go")!;
    expect(hooks.ownership).toBe("user");
    expect(hooks.text()).not.toContain("DO NOT EDIT");
    expect(result.files.filter((file) => file.ownership === "user").map((file) => file.path)).toEqual(["go/hooks.go"]);
    const mod = result.files.find((file) => file.path === "go/go.mod")!.text();
    expect(mod).toBe(`module ${ctx.model.identity.packages.goModule}\n\ngo 1.24\n`);
    expect(result.files.find((file) => file.path === "go/option.go")!.text()).toMatch(/^func NewClient\(|^func WithBaseURL\(/m);
    for (const name of ["WithBaseURL", "WithAPIKey", "WithCredential", "WithHeader", "WithMaxRetries", "WithTimeout", "WithIdempotencyKey", "WithResponseInto"]) {
      expect(result.files.find((file) => file.path === "go/option.go")!.text(), name).toMatch(new RegExp(`^func ${name}\\(`, "m"));
    }
    expect(result.files.find((file) => file.path === "go/client.go")!.text()).toMatch(/^func NewClient\(opts \.\.\.Option\) \*Client \{/m);
  });

  it("sdk.tests false leaves out the emitted tests and the testing server", () => {
    const result = goPack.emit(contextOf("examples/harbor/openapi.yaml", { tests: false }));
    expect(result.files.filter((file) => file.path.endsWith("_test.go"))).toEqual([]);
    expect(result.files.some((file) => file.path === "go/internal/runtime/testing.go")).toBe(false);
  });

  it("sdk.otel vendors the bridge module under the kit's module path and records the rewrite", () => {
    const ctx = contextOf("examples/harbor/openapi.yaml", { otel: true });
    const result = goPack.emit(ctx);
    const mod = result.files.find((file) => file.path === "go/otel/go.mod");
    expect(mod?.text().split("\n")[0]).toBe(`module ${ctx.model.identity.packages.goModule}/otel`);
    expect(result.files.some((file) => file.path === "go/otel/otel.go")).toBe(true);
    expect(result.stamp.rewrites).toEqual([{ file: "go/otel/go.mod", from: "lockstep.local/runtime/otel", to: `${ctx.model.identity.packages.goModule}/otel` }]);
    const entry = result.stamp.files.find((file) => file.path === "go/otel/go.mod")!;
    expect(entry.sha256).toBe(createHash("sha256").update(mod!.text()).digest("hex"));
  });

  it("example() spells a call against the kit and binding() is what the account reports", () => {
    const ctx = contextOf("examples/harbor/openapi.yaml");
    const result = goPack.emit(ctx);
    expect(goPack.example(ctx, GET_CUSTOMER)).toMatch(/^result, err := client\.Customers\.Get\(ctx, "[^"]+"\)$/);
    expect(goPack.example(ctx, CREATE_CUSTOMER)).toMatch(/^result, err := client\.Customers\.Create\(ctx, harbor\.NewCustomer\{.*\}\)$/);
    for (const row of result.emitted.operations) expect(goPack.binding(ctx, row.key)).toEqual(row.binding);
    expect(goPack.binding(ctx, LIST_ORDERS)).toMatchObject({ kind: "go", service: "Orders", method: "List", params: { type: "OrdersListParams", byValue: false }, pager: "ListAutoPaging" });
    expect(goPack.gates("/kit", ctx.model.identity).map((gate) => [gate.id, gate.level, gate.cwd])).toEqual([
      ["gofmt", "offline", "/kit/go"], ["go-vet", "offline", "/kit/go"], ["go-build", "offline", "/kit/go"], ["go-test", "full", "/kit/go"],
    ]);
  });

  it("example() builds a union value with its constructor first and names it in the call", () => {
    const ctx = contextOf("test/fixtures/audit-corpus/resend.yaml");
    const source = goPack.example(ctx, "POST /emails").split("\n");
    // `to` is oneOf string or array of strings: the example's string goes through the string variant's constructor.
    const built = source.findIndex((line) => /^sendEmailRequestTo, err := resend\.SendEmailRequestToFromString\("[^"]*"\)$/.test(line));
    expect(built, source.join("\n")).toBeGreaterThanOrEqual(0);
    expect(source.slice(built + 1, built + 4)).toEqual(["if err != nil {", "\treturn nil, err", "}"]);
    expect(source.at(-1)).toMatch(/^result, err := client\.Emails\.Send\(ctx, &?resend\.SendEmailRequest\{.*To: sendEmailRequestTo[,}]/);
  });
});

/** PATCH /v1/customers/{id} takes an optional body: nil must reach the server as no body at all. */
const NIL_BODY_CHECK = `package harbor

import (
	"context"
	"testing"
)

func TestLockstepNilOptionalBody(t *testing.T) {
	server, client := lockstepServer(t, lockstepReply(200, "application/json", "{}"))
	if _, err := client.Customers.Update(context.Background(), "cus_1", nil); err != nil {
		t.Fatal(err)
	}
	got := server.Requests()[0]
	if len(got.Body) != 0 || got.Header.Get("Content-Type") != "" {
		t.Fatalf("sent body %q with Content-Type %q, want none", got.Body, got.Header.Get("Content-Type"))
	}
}
`;

const CONSTANTS_CHECK = `package runtime

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

func TestLockstepConstantsEqualKitConstants(t *testing.T) {
	data, err := os.ReadFile("lockstep_constants.json")
	if err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var want Constants
	if err := dec.Decode(&want); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(want, KitConstants) {
		got, _ := json.Marshal(KitConstants)
		t.Fatalf("constants.go holds\\n%s\\nwant\\n%s", got, data)
	}
}
`;

/** Open bodies from GitHub's examples: a codespace publish, a space's resource list, a check run's status oneOf. */
const OPEN_BODIES = `openapi: 3.0.3
info: { title: Open, version: "1" }
servers: [{ url: "https://api.open.test" }]
paths:
  /publish:
    post:
      operationId: publishCodespace
      requestBody:
        required: true
        content:
          application/json:
            schema: { type: object, properties: { name: { type: string }, private: { type: boolean } } }
            example: { repository: mona-hello, private: false }
      responses: { "201": { description: ok } }
  /spaces:
    put:
      operationId: updateSpace
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              properties:
                resources:
                  type: array
                  items: { type: object, properties: { resource_type: { type: string, enum: [file, text] } } }
            example: { resources: [{ resource_type: file }, { id: 789, _destroy: true }] }
      responses: { "200": { description: ok } }
  /checks:
    post:
      operationId: createCheck
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties:
                name: { type: string }
                status: { type: string, enum: [queued, in_progress, completed] }
              oneOf:
                - { properties: { status: { enum: [completed] } }, required: [status] }
                - { properties: { status: { enum: [queued, in_progress] } } }
            example: { name: readme, status: in_progress }
      responses: { "201": { description: ok } }
`;
