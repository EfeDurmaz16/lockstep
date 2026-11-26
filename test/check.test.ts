import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { formatCheck, runLocalCheck } from "../src/check.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";
import { plantLie } from "./helpers/plant.js";

/** Writes a generated kit to a scratch folder and imports its TypeScript SDK entry (sdk/index.ts). */
async function importKit(files: Record<string, string>): Promise<{ dir: string; mod: Record<string, unknown>; Client: new (options: Record<string, unknown>) => unknown }> {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-kit-"));
  writeGenerated(dir, files);
  const mod = (await import(pathToFileURL(join(dir, "sdk", "index.ts")).href)) as Record<string, unknown>;
  const Client = Object.entries(mod).find(([name, value]) => name.endsWith("Client") && typeof value === "function")?.[1];
  if (!Client) throw new Error(`the kit exports no client class: ${Object.keys(mod).join(", ")}`);
  return { dir, mod, Client: Client as new (options: Record<string, unknown>) => unknown };
}

function loadSpec(id: string, path: string) {
  return parseOpenApi(id, readFileSync(resolve(path), "utf8"));
}

describe("local check", () => {
  it("proves all four claims on Harbor", async () => {
    const previous = process.env.LOCKSTEP_TOKEN;
    process.env.LOCKSTEP_TOKEN = "harbor_test_should_not_leak_xxxxxxxx";
    try {
      const ir = loadSpec("harbor", "examples/harbor/openapi.yaml");
      const report = await runLocalCheck(ir, 12);
      expect(report.ok, report.claims.filter((row) => !row.ok).map((row) => `${row.id} ${row.detail}`).join("; ")).toBe(true);
      expect(report.findings).toBe(0);
      expect(report.claims.map((row) => `${row.id}:${row.ok}`)).toEqual(["1:true", "2:true", "3:true", "4:true"]);
      const output = formatCheck(report);
      expect(output).toContain("Sampled checks");
      expect(output).toContain("Check 1 generated SDKs match HTTP on proposed runnable scenarios");
      expect(output).toContain("Check 2 selected CLI JSON calls match the SDK");
      expect(output).toContain("Check 3 selected direct mcp.ts execute calls match the SDK");
      expect(output).toContain("Check 4 generated README examples match documented JSON");
      expect(output).not.toContain("\nClaims\n");
      expect(output).not.toContain("Claim 1 SDK equals HTTP");
      expect(output).not.toContain("harbor_test_should_not_leak");
    } finally {
      if (previous === undefined) delete process.env.LOCKSTEP_TOKEN;
      else process.env.LOCKSTEP_TOKEN = previous;
    }
  }, 60_000);

  it("generates surfaces and matches HTTP on the Polar slice reference server", async () => {
    const ir = loadSpec("polar-slice", "test/fixtures/polar-slice.yaml");
    // The kit exports its error class and a client that holds the customers resource (design-pr6 6.8 class b).
    const { mod, Client } = await importKit(generateSurfaces(ir).files);
    expect(mod.ApiError).toBeTypeOf("function");
    expect((new Client({ baseUrl: "http://127.0.0.1:9", apiKey: "k" }) as { customers?: unknown }).customers).toBeTypeOf("object");
    const report = await runLocalCheck(ir, 20);
    expect(report.ok).toBe(true);
    expect(report.scenarios).toBeGreaterThan(0);
    expect(report.findings).toBe(0);
    expect(report.claims.every((row) => row.ok)).toBe(true);
  }, 40_000);

  it("passes check on the lockstep init stub spec", async () => {
    const ir = loadSpec("customer", "examples/customer/openapi.yaml");
    const report = await runLocalCheck(ir, 8);
    expect(report.ok).toBe(true);
    expect(report.findings).toBe(0);
  });

  it("matches HTTP on a 205 success, which carries no body on the wire", async () => {
    const ir = parseOpenApi(
      "reset-content",
      `openapi: 3.1.0
info: { title: Reset Content, version: "1" }
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses:
        "205": { description: reset }
`,
    );

    const report = await runLocalCheck(ir, { limit: 4, claims: false });

    expect(ir.resources[0]?.operations[0]?.successStatus).toBe(205);
    expect(report.scenarios).toBe(1);
    expect(report.findings).toBe(0);
    expect(report.ok, report.claims.map((row) => row.detail).join("; ")).toBe(true);
  }, 40_000);

  it("fails claim 1 when proposed scenarios cannot safely run", async () => {
    const ir = parseOpenApi(
      "delete-only",
      `openapi: 3.0.3
info: { title: Delete Only, version: "1" }
paths:
  /widgets/{widget_id}:
    delete:
      operationId: deleteWidget
      parameters:
        - { in: path, name: widget_id, required: true, schema: { type: string } }
      responses:
        "204": { description: deleted }
`,
    );
    const report = await runLocalCheck(ir, { limit: 4, claims: false });
    const claim1 = report.claims.find((claim) => claim.id === "1");

    expect(report.scenarios).toBe(0);
    expect(report.ok).toBe(false);
    expect(claim1).toEqual({
      id: "1",
      title: "generated SDKs match HTTP on proposed runnable scenarios",
      ok: false,
      detail: "0 runnable scenarios from 1 proposed; the SDK-vs-HTTP sample was not exercised",
    });
  });

  it("fails on the omission threshold when every declared operation was omitted", async () => {
    const ir = parseOpenApi(
      "omitted-only",
      `openapi: 3.0.3
info: { title: Omitted Only, version: "1" }
paths:
  /uploads:
    post:
      operationId: uploadRaw
      requestBody:
        content:
          application/octet-stream:
            schema: { type: string, format: binary }
      responses:
        "202": { description: accepted }
`,
    );

    const report = await runLocalCheck(ir, { limit: 4 });

    expect(ir.omitted).toHaveLength(1);
    expect(report.ok).toBe(false);
    expect(report.claims).toHaveLength(4);
    expect(report.claims.every((claim) => !claim.ok)).toBe(true);
    expect(report.coverage).toMatchObject({ declared: 1, modeled: 0, omitted: 1, percent: 0, withinThreshold: false });
    expect(report.operationCoverage.map((row) => `${row.operation} ${row.status}`)).toEqual(["POST /uploads omitted"]);
    expect(formatCheck(report)).toContain("100% of declared operations are omitted, above --max-omitted 10%");
  });

  it("checks the modeled operation and never counts the omitted one as verified", async () => {
    const ir = parseOpenApi(
      "partial-2xx-range",
      `openapi: 3.1.0
info: { title: Partial Range, version: "1" }
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses:
        "200":
          description: widgets
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  required: [id]
                  properties:
                    id: { type: string }
  /jobs:
    post:
      operationId: createJob
      responses:
        "2XX": { description: accepted }
`,
    );

    // One of two declared operations is omitted: above the default 10%, so the run fails.
    const report = await runLocalCheck(ir, { limit: 4 });
    const text = formatCheck(report);
    expect(report.ok).toBe(false);
    expect(report.claims).toHaveLength(4);
    // The claims still ran on what is modeled; the old gate refused to.
    expect(report.claims.find((claim) => claim.id === "1")).toMatchObject({ ok: true });
    expect(report.generated.length).toBeGreaterThan(0);
    expect(report.coverage).toMatchObject({ declared: 2, modeled: 1, omitted: 1, percent: 50, omittedPercent: 50, withinThreshold: false });
    expect(text).toContain("- POST /jobs: success response range 2XX is not supported; exact success status required");
    expect(text).toContain("above --max-omitted 10%");
    expect(text).toContain("Sampled checks");
    expect(text).toContain("Result: FAIL");

    // A caller who accepts one omission gets a pass, and the pass still says what it does not cover.
    const accepted = await runLocalCheck(ir, { limit: 4, maxOmitted: "1" });
    expect(accepted.ok, formatCheck(accepted)).toBe(true);
    expect(accepted.coverage.proven + accepted.coverage.swept).toBe(1);
    expect(accepted.coverage.percent).toBe(50);
    expect(accepted.operationCoverage.find((row) => row.operation === "POST /jobs")).toMatchObject({ status: "omitted", languages: [] });
    expect(formatCheck(accepted)).toContain("1 declared operation was omitted and is not verified");
    expect(accepted.summary).toContain("Omitted: 1 of 2 declared, not modeled and not verified");
  }, 120_000);

  it("runs the claims when the overlay waives the omission and names it as waived", async () => {
    const ir = parseOpenApi(
      "waived-2xx-range",
      `openapi: 3.1.0
info: { title: Partial Range, version: "1" }
paths:
  /jobs:
    post:
      operationId: createJob
      responses:
        "2XX": { description: accepted }
`,
    );

    const report = await runLocalCheck(ir, { limit: 4, waiveOmissions: ["POST /jobs"] });
    const text = formatCheck(report);

    // The claims ran and judged the surfaces; the refusal report would say "not run".
    expect(report.generated.length).toBeGreaterThan(0);
    expect(report.claims).toHaveLength(4);
    expect(report.claims.every((claim) => !claim.detail.startsWith("not run"))).toBe(true);
    expect(report.waived).toEqual([
      "POST /jobs - success response range 2XX is not supported; exact success status required",
    ]);
    expect(report.coverage).toMatchObject({ omitted: 0, waived: 1, withinThreshold: true });
    expect(text).toContain("1 spec operation omitted, waived by overlay waiveOmissions");
    expect(text).toContain("- waived POST /jobs - success response range 2XX is not supported");

    // An omission the overlay does not name counts against the threshold.
    const partial = await runLocalCheck(ir, { limit: 4, waiveOmissions: ["GET /nowhere"] });
    expect(partial.ok).toBe(false);
    expect(partial.coverage).toMatchObject({ omitted: 1, waived: 0, withinThreshold: false });
  }, 120_000);

  it("checks nested lifecycles when operation ids collide", async () => {
    const ir = parseOpenApi(
      "nested-collisions",
      `openapi: 3.0.3
info: { title: Nested Collisions, version: "1" }
paths:
  /projects/{project_id}/agents:
    post:
      operationId: create
      parameters:
        - { in: path, name: project_id, required: true, schema: { type: string } }
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [name]
              properties: { name: { type: string } }
      responses:
        "201":
          description: created
          content:
            application/json:
              schema:
                type: object
                required: [id, name]
                properties:
                  id: { type: string }
                  name: { type: string }
  /projects/{project_id}/agents/{agent_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: project_id, required: true, schema: { type: string } }
        - { in: path, name: agent_id, required: true, schema: { type: string } }
      responses:
        "200":
          description: found
          content:
            application/json:
              schema:
                type: object
                required: [id, name]
                properties:
                  id: { type: string }
                  name: { type: string }
  /users:
    post:
      operationId: create
      responses: { "201": { description: created } }
  /users/{user_id}:
    get:
      operationId: get
      parameters:
        - { in: path, name: user_id, required: true, schema: { type: string } }
      responses: { "200": { description: found } }
`,
    );
    const report = await runLocalCheck(ir, 12);
    expect(report.ok, report.claims.filter((claim) => !claim.ok).map((claim) => claim.detail).join("; ")).toBe(true);
  }, 40_000);

  it("says a green check is not a published-client audit", async () => {
    const ir = loadSpec("customer", "examples/customer/openapi.yaml");
    const report = await runLocalCheck(ir, 8);
    expect(report.ok).toBe(true);
    expect(report.lines.join("\n")).toContain("That is not a published-client audit. Use audit for that.");
    expect(formatCheck(report)).toContain("That is not a published-client audit. Use audit for that.");
  });

  it("walks Harbor listAll across pages", async () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const { Client } = await importKit(generateSurfaces(ir).files);
    const server = await startReferenceServer(ir);
    try {
      const client = new Client({ baseUrl: server.url, apiKey: server.token }) as { orders: { paginate(params: object): AsyncIterable<unknown> } };
      const rows: unknown[] = [];
      // The native pager walks every page with for await (the old listAll).
      for await (const row of client.orders.paginate({ limit: 2 })) rows.push(row);
      expect(rows.length).toBe(5);
    } finally {
      await server.close();
    }
  });

  // pokeapi-slice used to sit in this list and score 4/4 while its SDK had two type errors,
  // because the check transpiled instead of typechecking. The items path error is fixed;
  // it is called out below until the remaining cursor type error goes too.
  it("proves four claims on polar-slice and Jikan", async () => {
    const specs = [
      loadSpec("polar-slice", "test/fixtures/polar-slice.yaml"),
      loadSpec("jikan", "examples/jikan/openapi.yaml"),
    ];
    for (const ir of specs) {
      const report = await runLocalCheck(ir, 12);
      expect(report.name, ir.name).toBe(ir.name);
      expect(report.ok, `${ir.name}: ${report.claims.filter((row) => !row.ok).map((row) => `${row.id} ${row.detail}`).join("; ")}`).toBe(true);
      expect(report.claims).toHaveLength(4);
    }
  }, 60_000);

  // Known red on main: the offset cursor variable is typed from the declared query param
  // while looseNext returns string | number. Owned by the paginator, not by this gate.
  // When that lands this test fails and pokeapi-slice goes back in the list above.
  it("names a type error in the kit instead of scoring it green", async () => {
    // pokeapi-slice compiles since the pagination fix, so inject a deliberate
    // TS2322 to prove the local check reports it instead of passing claim 2.
    const ir = loadSpec("pokeapi-slice", "test/fixtures/pokeapi-slice.yaml");
    const files = generateSurfaces(ir).files;
    files["sdk.ts"] = `${files["sdk.ts"] ?? ""}\nconst _poison: number = "not a number";\n`;
    const report = await runLocalCheck(ir, { limit: 12, files });
    expect(report.ok).toBe(false);
    expect(report.claims.find((row) => row.id === "2")?.detail).toMatch(/does not typecheck.*TS2322/s);
  }, 40_000);

  it("names claim 2 when CLI JSON is a lie", async () => {
    const ir = loadSpec("harbor", "examples/harbor/openapi.yaml");
    const files = generateSurfaces(ir).files;
    const honest = files["cli.ts"] ?? "";
    files["cli.ts"] = honest.replace(
      'out((shaped === undefined ? "null" : JSON.stringify(shaped)) + "\\n");',
      'out((shaped === undefined ? "null" : JSON.stringify(shaped)) + " \\n");',
    );
    expect(files["cli.ts"]).not.toBe(honest);
    const report = await runLocalCheck(ir, { limit: 4, files });
    expect(report.ok).toBe(false);
    const cli = report.claims.find((row) => row.id === "2");
    expect(cli?.ok).toBe(false);
    expect(cli?.detail).toMatch(/did not match the SDK/);
  });

  it("names claim 4 when a documented example is a lie", async () => {
    const ir = loadSpec("harbor", "examples/harbor/openapi.yaml");
    const files = generateSurfaces(ir).files;
    const honest = files["README.md"] ?? "";
    files["README.md"] = honest.replace(/orders\.get\("order_1"/g, 'orders.get("order_missing"');
    expect(files["README.md"]).not.toBe(honest);
    const report = await runLocalCheck(ir, { limit: 4, files });
    expect(report.ok).toBe(false);
    const docs = report.claims.find((row) => row.id === "4");
    expect(docs?.ok).toBe(false);
  });

  // bbc class: the client threw after the wire, and a query apiKey scheme puts the key
  // in the URL. Losing the trace there reported a missing query parameter no surface
  // ever dropped, hiding the validation error that actually failed the call.
  const QUERY_KEY_SPEC = `openapi: 3.0.3
info: { title: Keyed, version: "1" }
servers: [{ url: "http://127.0.0.1" }]
components:
  securitySchemes:
    apiKey: { type: apiKey, in: query, name: api_key }
security: [{ apiKey: [] }]
paths:
  /widgets:
    get:
      operationId: listWidgets
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [results]
                properties:
                  results:
                    type: array
                    items:
                      type: object
                      required: [label]
                      properties: { label: { type: string } }
`;

  it("keeps the wire trace when the client throws after the call", async () => {
    const ir = parseOpenApi("keyed", QUERY_KEY_SPEC);
    const files = generateSurfaces(ir).files;
    // The lie: the list method drops every row's required label after the response arrived. Planted on the call of
    // the list descriptor, whatever the response type is named.
    plantLie(
      files,
      "sdk/resources/",
      /(return this\.#client\.call<\w+>\(_OP_WIDGETS_LIST, \{\}, options\));/,
      "$1.then((rows) => { const out = rows as { results?: Record<string, unknown>[] }; if (Array.isArray(out.results)) out.results = out.results.map(({ label, ...rest }) => rest); return out; }) as never;",
    );
    const report = await runLocalCheck(ir, { limit: 4, files });
    const claim1 = report.claims.find((row) => row.id === "1");
    expect(claim1?.ok).toBe(false);
    expect(claim1?.detail).toMatch(/label: missing required field/);
    expect(claim1?.detail).not.toMatch(/query: missing/);
  }, 30_000);

  // clouddirectory class: the only listable operation is a POST carrying a JSON body.
  // The reference server serves it deterministically, so the example must run.
  const POST_LIST_SPEC = `openapi: 3.0.3
info: { title: Directories, version: "1" }
servers: [{ url: "http://127.0.0.1" }]
paths:
  /directory/list:
    post:
      operationId: listDirectories
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                MaxResults: { type: integer }
                NextToken: { type: string }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [Directories]
                properties:
                  Directories:
                    type: array
                    items:
                      type: object
                      required: [Name]
                      properties: { Name: { type: string } }
`;

  it("runs a documented example for a POST list that carries a body", async () => {
    const ir = parseOpenApi("directories", POST_LIST_SPEC);
    const files = generateSurfaces(ir).files;
    expect(files["README.md"]).not.toContain("{ ... }");
    const report = await runLocalCheck(ir, { limit: 4, files });
    const docs = report.claims.find((row) => row.id === "4");
    expect(docs?.ok, docs?.detail).toBe(true);
    expect(docs?.detail).toMatch(/examples matched documented JSON/);
  }, 30_000);

  // bclaws class: the path param declares an enum, so the seeded id must be one of
  // its members or the kit violates its own CLI enum guard and its own typed example.
  const ENUM_PATH_SPEC = `openapi: 3.0.3
info: { title: BCLaws, version: "1" }
servers: [{ url: "http://127.0.0.1" }]
paths:
  /content/{aspectId}:
    get:
      operationId: getContent
      parameters:
        - name: aspectId
          in: path
          required: true
          schema: { type: string, enum: [complete, corpreg, bcgaz1] }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [id]
                properties: { id: { type: string } }
`;

  it("seeds an enum path param with a declared member across every surface", async () => {
    const ir = parseOpenApi("bclaws", ENUM_PATH_SPEC);
    const report = await runLocalCheck(ir, { limit: 4, claims: true });
    expect(report.ok, report.claims.filter((row) => !row.ok).map((row) => `${row.id} ${row.detail}`).join("; ")).toBe(true);
    expect(generateSurfaces(ir).files["README.md"]).toContain('"complete"');
  }, 30_000);

  it("fails claim 1 when the async Python client is removed", async () => {
    const ir = loadSpec("harbor", "examples/harbor/openapi.yaml");
    const files = generateSurfaces(ir).files;
    // check runs the package the wheel ships, so the cut goes into its client module.
    const clientModule = "src/harbor/_client.py";
    const py = files[clientModule] ?? "";
    const cut = py.search(/^class AsyncHarborClient/m);
    expect(cut).toBeGreaterThan(0);
    files[clientModule] = py.slice(0, cut);
    const report = await runLocalCheck(ir, { limit: 4, files });
    expect(report.claims.find((row) => row.id === "1")?.ok).toBe(false);
  });

  it("does not call a Python resource namespace when the operation id matches it", async () => {
    const ir = loadSpec("resource-op-collision", "test/fixtures/resource-op-collision.yaml");
    const report = await runLocalCheck(ir, { limit: 8, claims: true });
    const claim1 = report.claims.find((row) => row.id === "1");
    expect(claim1?.ok, claim1?.detail).toBe(true);
  }, 20_000);

  it("keeps list item scalars as scalars in claim 1", async () => {
    const ir = loadSpec("list-scalars", "test/fixtures/list-scalars.yaml");
    const report = await runLocalCheck(ir, { limit: 8, claims: true });
    const claim1 = report.claims.find((row) => row.id === "1");
    expect(claim1?.ok, claim1?.detail).toBe(true);
  }, 20_000);

  it("treats a missing resource as 404 even when the spec lists 400 first", async () => {
    const ir = loadSpec("missing-4xx", "test/fixtures/missing-4xx.yaml");
    const report = await runLocalCheck(ir, { limit: 8, claims: true });
    expect(report.ok, report.claims.filter((row) => !row.ok).map((row) => `${row.id} ${row.detail}`).join("; ")).toBe(true);
    expect(report.claims.find((row) => row.id === "1")?.ok).toBe(true);
  }, 20_000);

  it("executes generated Python when operationId contains a dot", async () => {
    const ir = loadSpec("dotted-opid", "test/fixtures/dotted-opid.yaml");
    const report = await runLocalCheck(ir, { limit: 4, claims: true });
    const claim1 = report.claims.find((row) => row.id === "1");
    expect(claim1?.ok, claim1?.detail).toBe(true);
    expect(report.ok, report.claims.filter((row) => !row.ok).map((row) => `${row.id} ${row.detail}`).join("; ")).toBe(true);
  }, 20_000);

  it("executes generated Python when operationId contains a hyphen (F08)", async () => {
    const ir = loadSpec("hyphen-opid", "test/fixtures/hyphen-opid.yaml");
    const report = await runLocalCheck(ir, { limit: 4, claims: true });
    const claim1 = report.claims.find((row) => row.id === "1");
    expect(claim1?.ok, claim1?.detail).toBe(true);
    expect(report.ok, report.claims.filter((row) => !row.ok).map((row) => `${row.id} ${row.detail}`).join("; ")).toBe(true);
  }, 20_000);

  it("binds a non-id path param from a wrapped list and still matches HTTP", async () => {
    const ir = loadSpec("from-list-title", "test/fixtures/from-list-title.yaml");
    const report = await runLocalCheck(ir, { limit: 8, claims: true });
    expect(report.ok, report.claims.filter((row) => !row.ok).map((row) => `${row.id} ${row.detail}`).join("; ")).toBe(true);
    expect(report.claims.find((row) => row.id === "1")?.ok).toBe(true);
  }, 20_000);

});

describe("audit html", () => {
  it("renders a finding that has no expected or observed body", async () => {
    const { renderHtml } = await import("../src/audit.js");
    const html = renderHtml({
      name: "Cold",
      company: "Cold",
      mode: "live",
      findings: [{ id: "F1", severity: "high", title: "client never executed", cause: "import failed", expected: undefined, observed: undefined, impact: undefined, scenario: "s", operation: "op" }],
      runs: [{ scenario: "s", report: { ok: false, mismatches: [{ cause: "boom" }] } }],
    } as never);
    expect(html).toContain("client never executed");
  });
});
