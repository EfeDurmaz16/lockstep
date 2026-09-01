import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";
import { runDocsExamples, runDocsSuite } from "../src/docs-run.js";
import { scoreDirectory } from "../src/dx-score.js";
import { packageRoot } from "../src/project.js";

const harbor = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));

/** One collection read whose required limit is smaller than the seeded row count. */
const LIMIT_SPEC = `openapi: 3.0.3
info:
  title: Limit API
  version: 1.0.0
servers:
  - url: https://api.example.com
paths:
  /widgets:
    get:
      operationId: listWidgets
      parameters:
        - name: limit
          in: query
          required: true
          schema:
            type: integer
            default: 2
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [data]
                properties:
                  data:
                    type: array
                    items:
                      $ref: "#/components/schemas/Widget"
components:
  schemas:
    Widget:
      type: object
      required: [id, name]
      properties:
        id:
          type: string
        name:
          type: string
`;

describe("executable docs", () => {
  it("keeps every generated runnable example inside the claim-4 boundary", () => {
    const authFree = parseOpenApi(
      "auth-free",
      readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8"),
    );
    for (const ir of [harbor, authFree]) {
      const readme = generateSurfaces(ir).files["README.md"] ?? "";
      const start = readme.indexOf("<!-- lockstep:examples:start -->");
      const end = readme.indexOf("<!-- lockstep:examples:end -->");
      const runnable = [...readme.matchAll(/```(?:ts|typescript|js|javascript|python)\n/g)];
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      expect(readme).toContain("Expected output from the Lockstep reference server:");
      expect(readme).toContain("console.log(JSON.stringify(row, null, 2));");
      expect(readme).toContain("print(json.dumps(row, indent=2))");
      expect(runnable.length).toBeGreaterThan(0);
      for (const fence of runnable) {
        expect(fence.index).toBeGreaterThan(start);
        expect(fence.index).toBeLessThan(end);
      }
    }
  }, 60_000);

  // Every test below runs the generated examples: a strict typecheck plus, on the
  // Python side, a wheel build and an isolated install. Budget for that, not for
  // the interpreted script the harness used to run.


  it("runs Harbor TypeScript and Python examples and matches documented JSON (claim 4)", async () => {
    const files = generateSurfaces(harbor).files;
    expect(files["README.md"]).toContain("client.customers.list()");
    expect(files["README.md"]).not.toContain('client.customers.get("customer_1")');
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.failed).toBe(0);
      expect(report.runnable).toBe(2);
      expect(report.unrunnable).toBeGreaterThan(0);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("preserves cookie authentication when the operation also declares a cookie", async () => {
    const ir = parseOpenApi(
      "cookie-auth",
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "Cookie Auth", version: "1.0.0" },
        servers: [{ url: "https://example.invalid" }],
        security: [{ sessionAuth: [] }],
        components: {
          securitySchemes: {
            sessionAuth: { type: "apiKey", in: "cookie", name: "auth_session" },
          },
        },
        paths: {
          "/items": {
            get: {
              operationId: "listItems",
              parameters: [
                { name: "locale", in: "cookie", required: true, schema: { type: "string", default: "en" } },
              ],
              responses: {
                "200": {
                  description: "ok",
                  content: {
                    "application/json": {
                      schema: {
                        type: "array",
                        items: { type: "object", properties: { id: { type: "string" } } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    );
    const files = generateSurfaces(ir).files;
    expect(files["README.md"]).toContain('cookies={"locale": "en"}');
    const server = await startReferenceServer(ir);
    try {
      const report = await runDocsExamples({
        ir,
        spec: "cookie-auth",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.ok, report.examples.map((row) => `${row.lang}: ${row.detail}`).join("\n")).toBe(true);
      expect(report.examples.filter((row) => row.lang === "ts" || row.lang === "python")).toEqual([
        expect.objectContaining({ lang: "ts", status: "pass" }),
        expect.objectContaining({ lang: "python", status: "pass" }),
      ]);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("fails when the documented JSON is a lie", async () => {
    const files = generateSurfaces(harbor).files;
    const broken = (files["README.md"] ?? "").replace(/customers\.list\(\)/g, 'customers.get("customer_missing")');
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-lie",
        readme: broken,
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.ok).toBe(false);
      expect(report.failed).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  }, 180_000);

  // A type lie the transpiler drops on the floor: the annotation is wrong, the emitted JS is
  // identical, and the printed JSON still matches the documented output.
  it("fails when a documented TypeScript example does not typecheck", async () => {
    const files = generateSurfaces(harbor).files;
    const lie = (files["README.md"] ?? "").replace(
      "const row = await client.customers.list();",
      "const row: { id: number } = await client.customers.list();",
    );
    expect(lie).toContain("{ id: number }");
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-type-lie",
        readme: lie,
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.find((row) => row.lang === "ts")?.detail).toMatch(/does not typecheck/);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("fails when the documented package import does not resolve through generated metadata", async () => {
    const files = generateSurfaces(harbor).files;
    const pkg = JSON.parse(files["package.json"] ?? "{}") as {
      exports?: { "."?: { types?: string; default?: string } };
      types?: string;
    };
    pkg.exports = { ".": { types: "./missing.ts", default: "./missing.ts" } };
    pkg.types = "./missing.ts";
    files["package.json"] = `${JSON.stringify(pkg, null, 2)}\n`;
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-package-import",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.find((row) => row.lang === "ts")?.detail).toMatch(/Cannot find module|module not found/i);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("executes README fences verbatim instead of appending hidden output code", async () => {
    const files = generateSurfaces(harbor).files;
    const silent = (files["README.md"] ?? "")
      .replace("console.log(JSON.stringify(row, null, 2));\n", "")
      .replace("print(json.dumps(row, indent=2))\n", "");
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-silent",
        readme: silent,
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.filter((row) => row.lang === "ts" || row.lang === "python")).toEqual([
        expect.objectContaining({ lang: "ts", status: "fail", detail: expect.stringMatching(/printed no JSON/) }),
        expect.objectContaining({ lang: "python", status: "fail", detail: expect.stringMatching(/printed no JSON/) }),
      ]);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("fails Python claim 4 when the built wheel loses package identity", async () => {
    const server = await startReferenceServer(harbor);
    try {
      const cases: Array<{ name: string; change: (files: Record<string, string>) => void; detail: RegExp }> = [
        {
          name: "typed marker",
          change: (files) => { delete files["sdk/py.typed"]; },
          detail: /missing sdk\/py\.typed/,
        },
        {
          name: "verified bytes",
          change: (files) => { files["sdk/__init__.py"] = `${files["sdk/__init__.py"]}\n# stale\n`; },
          detail: /does not contain the verified sdk\.py bytes/,
        },
      ];
      for (const row of cases) {
        const files = generateSurfaces(harbor).files;
        row.change(files);
        const report = await runDocsExamples({
          ir: harbor,
          spec: `harbor-${row.name}`,
          readme: files["README.md"] ?? "",
          files,
          baseUrl: server.url,
          token: server.token,
        });
        expect(report.examples.find((item) => item.lang === "ts"), row.name).toMatchObject({ status: "pass" });
        expect(report.examples.find((item) => item.lang === "python")?.detail, row.name).toMatch(row.detail);
      }
    } finally {
      await server.close();
    }
  }, 180_000);

  it("builds and runs the Python wheel at the configured floor", async () => {
    const files = generateSurfaces(harbor, { pythonFloor: "3.10" }).files;
    expect(files["pyproject.toml"]).toContain('requires-python = ">=3.10"');
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-python-3.10",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.ok).toBe(true);
      expect(report.examples.find((row) => row.lang === "python")).toMatchObject({ status: "pass" });
    } finally {
      await server.close();
    }
  }, 180_000);

  it("documents the page the server serves when the quickstart carries a limit", async () => {
    const ir = parseOpenApi("limit-api", LIMIT_SPEC);
    const files = generateSurfaces(ir).files;
    const readme = files["README.md"] ?? "";
    // The list handler pages at the documented limit, so the README may claim two rows.
    expect(readme).toContain('client.widgets.list({"limit":2})');
    expect(readme).toContain('"id": "widget_2"');
    expect(readme).not.toContain('"id": "widget_3"');
    const server = await startReferenceServer(ir);
    try {
      const report = await runDocsExamples({
        ir,
        spec: "limit-api",
        readme,
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.examples.filter((row) => row.status === "fail")).toEqual([]);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("fails when a Go example is unlabeled", async () => {
    const files = generateSurfaces(harbor).files;
    const unlabeled = (files["README.md"] ?? "").replace("// unrunnable\npackage main", "package main");
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-go",
        readme: unlabeled,
        files,
        baseUrl: server.url,
        token: server.token,
      });
      expect(report.examples.some((row) => row.lang === "go" && row.status === "fail")).toBe(true);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("does not execute code fences copied from the OpenAPI description", async () => {
    const ir = parseOpenApi(
      "described",
      `openapi: 3.0.3
info:
  title: Described
  version: "1"
  description: |
    Provider prose:
    \`\`\`shell
    curl https://production.invalid/delete-everything
    \`\`\`
paths:
  /items:
    get:
      operationId: listItems
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: array
                items: { type: string }
`,
    );
    const files = generateSurfaces(ir).files;
    const server = await startReferenceServer(ir);
    try {
      const report = await runDocsExamples({
        ir,
        spec: "described",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
      });
      expect(report.failed).toBe(0);
      expect(report.runnable).toBe(2);
    } finally {
      await server.close();
    }
  }, 180_000);

  it("runs Harbor, polar-slice, and pokeapi-slice", async () => {
    const result = await runDocsSuite({ root: packageRoot() });
    expect(result.reports.map((row) => row.spec)).toEqual(["harbor", "polar-slice", "pokeapi-slice"]);
    expect(result.ok).toBe(true);
    expect(readFileSync(result.path, "utf8")).toContain("Claim 4");
  }, 180_000);

  it("scores Harbor DOC-05 and DOC-08 pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-docdx-"));
    writeGenerated(dir, generateSurfaces(harbor).files);
    const report = scoreDirectory(dir);
    expect(report.results.find((row) => row.id === "DOC-05")?.status).toBe("pass");
    expect(report.results.find((row) => row.id === "DOC-08")?.status).toBe("pass");
  });
});
