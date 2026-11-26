import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { writeGenerated } from "../src/write.js";
import { startReferenceServer } from "../src/serve.js";
import { runDocsExamples, runDocsSuite } from "../src/docs-run.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { scoreDirectory } from "../bench/lab/dx-score.js";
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
  it("gives every README code fence a setup mark, an unrunnable label, or a documented output", () => {
    const authFree = parseOpenApi(
      "auth-free",
      readFileSync(resolve("test/fixtures/grain-commerce.openapi.json"), "utf8"),
    );
    for (const ir of [harbor, authFree]) {
      const readme = generateSurfaces(ir).files["README.md"] ?? "";
      const fences = [...readme.matchAll(/(<!-- setup -->\n)?```(ts|python)\n([\s\S]*?)```/g)];
      expect(fences.length).toBeGreaterThan(4);
      for (const fence of fences) {
        if (fence[1] || /^(\/\/|#) unrunnable/.test(fence[3] ?? "")) continue;
        const after = readme.slice((fence.index ?? 0) + fence[0].length);
        const nextOutput = after.indexOf("```json\n");
        const nextSame = after.search(new RegExp(`(?<!<!-- setup -->\\n)\`\`\`${fence[2]}\\n`));
        expect(nextOutput, fence[3]).toBeGreaterThan(-1);
        if (nextSame >= 0) expect(nextOutput, fence[3]).toBeLessThan(nextSame);
      }
      expect(readme).not.toContain("lockstep:examples");
      expect(readme).not.toContain("LOCKSTEP_");
    }
  }, 60_000);

  it("documents the body of a create whose requestBody omits required (OpenAPI's default)", () => {
    // bodyRequired answers "must the caller supply a body", not "should the
    // example send one": a real server 400s a bodyless create, so the runnable
    // quickstart carries the example body whenever the op models one.
    const ir = parseOpenApi("widgets", JSON.stringify({
      openapi: "3.0.0",
      info: { title: "Widgets", version: "1" },
      paths: {
        "/widgets": {
          post: {
            operationId: "createWidget",
            requestBody: { content: { "application/json": { schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } } } } },
            responses: { "201": { description: "ok", content: { "application/json": { schema: { type: "object", required: ["id", "name"], properties: { id: { type: "string" }, name: { type: "string" } } } } } } },
          },
        },
      },
    }));
    expect(ir.resources[0]?.operations[0]?.bodyRequired).toBe(false);
    const readme = generateSurfaces(ir).files["README.md"] ?? "";
    expect(readme).toContain('client.widgets.create({ name: "Example widget" })');
    expect(readme).toContain('client.widgets.create(name="Example widget")');
    expect(readme).not.toContain("unrunnable");
  });

  it("runs Harbor TypeScript and Python examples and matches documented JSON (claim 4)", async () => {
    const files = generateSurfaces(harbor).files;
    // The README leads with the write a reader came for, then the read.
    expect(files["README.md"]).toContain('client.orders.create({ customer_id: "customer_1" })');
    expect(files["README.md"]).toContain('client.orders.get("order_1")');
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.examples.filter((row) => row.status !== "pass")).toEqual([]);
      // write, read, async, pagination, errors, retries in both languages, then the CLI.
      expect(report.examples.map((row) => row.lang)).toEqual([
        "ts", "python", "ts", "python", "python-async", "ts", "python", "ts", "python", "ts", "python", "cli",
      ]);
      expect(report.unrunnable).toBe(0);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  }, 60_000);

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
    expect(files["README.md"]).toContain('client.items.list(locale="en")');
    const server = await startReferenceServer(ir);
    try {
      const report = await runDocsExamples({
        ir,
        spec: "cookie-auth",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.ok, report.examples.map((row) => `${row.lang}: ${row.detail}`).join("\n")).toBe(true);
      const sdkRows = report.examples.filter((row) => row.lang === "ts" || row.lang === "python");
      expect(sdkRows.length).toBeGreaterThanOrEqual(2);
      expect(sdkRows.every((row) => row.status === "pass")).toBe(true);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("compares documented JSON semantically instead of by object key order", async () => {
    const files = generateSurfaces(harbor).files;
    const reorder = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reorder);
      if (typeof value !== "object" || value === null) return value;
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).reverse().map(([key, item]) => [key, reorder(item)]));
    };
    const reordered = (files["README.md"] ?? "").replace(/```json\n([\s\S]*?)```/g, (whole, body: string) => {
      try {
        return `\`\`\`json\n${JSON.stringify(reorder(JSON.parse(body)), null, 2)}\n\`\`\``;
      } catch {
        return whole;
      }
    });
    expect(reordered).not.toBe(files["README.md"]);
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-reordered-json",
        readme: reordered,
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.failed).toBe(0);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("fails when the documented JSON is a lie", async () => {
    const files = generateSurfaces(harbor).files;
    const honest = files["README.md"] ?? "";
    // The first Output block claims a total the reference server never returns.
    const broken = honest.replace('"total": 1', '"total": 2');
    expect(broken).not.toBe(honest);
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-lie",
        readme: broken,
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.slice(0, 2).map((row) => row.detail)).toEqual([
        expect.stringMatching(/did not match documented JSON at \$\.total/),
        expect.stringMatching(/did not match documented JSON at \$\.total/),
      ]);
    } finally {
      await server.close();
    }
  }, 60_000);

  // A type lie the transpiler drops on the floor: the annotation is wrong, the emitted JS is
  // identical, and the printed JSON still matches the documented output.
  it("fails when a documented TypeScript example does not typecheck", async () => {
    const files = generateSurfaces(harbor).files;
    const lie = (files["README.md"] ?? "").replace(
      'const order = await client.orders.get("order_1");',
      'const order: { id: number } = await client.orders.get("order_1");',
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
        reset: server.reset,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.filter((row) => row.status === "fail").map((row) => row.detail)).toEqual([
        expect.stringMatching(/does not typecheck/),
      ]);
    } finally {
      await server.close();
    }
  }, 60_000);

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
        reset: server.reset,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.find((row) => row.lang === "ts")?.detail).toMatch(/Cannot find module|module not found/i);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("executes README fences verbatim instead of appending hidden output code", async () => {
    const files = generateSurfaces(harbor).files;
    const readme = files["README.md"] ?? "";
    // Drop the first print line of each language, the one the documented order read ends with.
    const tsPrint = "console.log(JSON.stringify(order, null, 2));\n";
    const pyPrint = /print\(json\.dumps\(order, indent=2[^\n]*\)\)\n/;
    expect(readme, "the TypeScript print line the plant removes").toContain(tsPrint);
    expect(readme, "the Python print line the plant removes").toMatch(pyPrint);
    const silent = readme.replace(tsPrint, "").replace(pyPrint, "");
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-silent",
        readme: silent,
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.slice(0, 2)).toEqual([
        expect.objectContaining({ lang: "ts", status: "fail", detail: expect.stringMatching(/printed no JSON/) }),
        expect.objectContaining({ lang: "python", status: "fail", detail: expect.stringMatching(/printed no JSON/) }),
      ]);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("fails Python claim 4 when the packaging metadata stops exposing the imported module", async () => {
    const files = generateSurfaces(harbor).files;
    const pythonImport = Object.keys(files).find((name) => /^src\/[^/]+\/__init__\.py$/.test(name))?.split("/")[1] ?? "";
    expect(files["pyproject.toml"]).toContain(`packages = ["src/${pythonImport}"]`);
    files["pyproject.toml"] = (files["pyproject.toml"] ?? "").replace(`packages = ["src/${pythonImport}"]`, 'py-modules = ["missing"]');
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-python-import",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.ok).toBe(false);
      expect(report.examples.find((row) => row.lang === "ts")).toMatchObject({ status: "pass" });
      expect(report.examples.find((row) => row.lang === "python")?.detail).toMatch(new RegExp(`No module named '${pythonImport}'`));
    } finally {
      await server.close();
    }
  }, 60_000);

  it("runs the Python quickstart at the configured floor", async () => {
    const files = generateSurfaces(harbor, { pythonFloor: "3.10" }).files;
    expect(files["pyproject.toml"]).toContain('requires-python = ">=3.10"');
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-python-floor",
        readme: files["README.md"] ?? "",
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.ok).toBe(true);
      expect(report.examples.find((row) => row.lang === "python")).toMatchObject({ status: "pass" });
    } finally {
      await server.close();
    }
  }, 60_000);

  it("documents the page the server serves when the quickstart carries a limit", async () => {
    const ir = parseOpenApi("limit-api", LIMIT_SPEC);
    const files = generateSurfaces(ir).files;
    const readme = files["README.md"] ?? "";
    // The list handler pages at the documented limit, so the README may claim two rows.
    expect(readme).toContain("client.widgets.list({ limit: 2 })");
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
        reset: server.reset,
      });
      expect(report.examples.filter((row) => row.status === "fail")).toEqual([]);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("fails when a Go example is unlabeled", async () => {
    const files = generateSurfaces(harbor).files;
    const unlabeled = `${files["README.md"] ?? ""}\n\`\`\`go\npackage main\n\`\`\`\n`;
    const server = await startReferenceServer(harbor);
    try {
      const report = await runDocsExamples({
        ir: harbor,
        spec: "harbor-go",
        readme: unlabeled,
        files,
        baseUrl: server.url,
        token: server.token,
        reset: server.reset,
      });
      expect(report.examples.some((row) => row.lang === "go" && row.status === "fail")).toBe(true);
    } finally {
      await server.close();
    }
  }, 60_000);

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
    \`\`\`python
    raise SystemExit("provider code must never run")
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
        reset: server.reset,
      });
      expect(files["README.md"]).toContain("raise SystemExit");
      expect(report.failed).toBe(0);
      expect(report.examples.every((row) => row.status === "pass")).toBe(true);
    } finally {
      await server.close();
    }
  }, 60_000);

  it("runs Harbor, polar-slice, and pokeapi-slice", async () => {
    const result = await runDocsSuite({ root: packageRoot() });
    expect(result.reports.map((row) => row.spec)).toEqual(["harbor", "polar-slice", "pokeapi-slice"]);
    expect(result.ok).toBe(true);
    expect(readFileSync(result.path, "utf8")).toContain("Sampled check 4");
  }, 60_000);

  it("scores Harbor DOC-05 and DOC-08 pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-docdx-"));
    writeGenerated(dir, generateSurfaces(harbor).files);
    const report = scoreDirectory(dir);
    expect(report.results.find((row) => row.id === "DOC-05")?.status).toBe("pass");
    expect(report.results.find((row) => row.id === "DOC-08")?.status).toBe("pass");
  });
});

describe("claim 4 does not skip a shell example it cannot run", () => {
  async function run(readme: string, files: Record<string, string>) {
    const server = await startReferenceServer(harbor);
    try {
      return await runDocsExamples({ ir: harbor, spec: "harbor", readme, files, baseUrl: server.url, token: server.token, reset: server.reset });
    } finally {
      await server.close();
    }
  }

  it("fails a CLI fence whose command is not the kit's binary", async () => {
    const files = generateSurfaces(harbor).files;
    const readme = (files["README.md"] ?? "").replace(/```sh\nharbor /, "```sh\nnot-the-binary ");
    expect(readme).toContain("not-the-binary orders");
    const report = await run(readme, files);
    expect(report.ok).toBe(false);
    expect(report.examples.find((row) => row.lang === "cli")?.detail).toMatch(/does not start with harbor/);
  }, 60_000);

  it("runs the CLI with only the variables the README names", async () => {
    // The README says HARBOR_BASE_URL points requests elsewhere; the shipped binary must read it.
    const files = generateSurfaces(harbor).files;
    // The #93 CLI names its variables in its command table.
    expect(readCliSpec(files["cli.ts"] ?? "")?.env).toMatchObject({ apiKey: "HARBOR_API_KEY", baseUrl: "HARBOR_BASE_URL" });
    const report = await run(files["README.md"] ?? "", files);
    expect(report.examples.find((row) => row.lang === "cli")?.status).toBe("pass");
  }, 60_000);
});

describe("check keeps the user's real API variables out of reference-server runs", () => {
  it("passes claim 2 while HARBOR_BASE_URL and HARBOR_API_KEY point at a real API", async () => {
    // The kit CLI prefers the API's own variables. A user who exported them for the
    // real API must not have check send CLI calls, or their key, there.
    const { runLocalCheck } = await import("../src/check.js");
    const saved = { url: process.env.HARBOR_BASE_URL, key: process.env.HARBOR_API_KEY };
    process.env.HARBOR_BASE_URL = "http://127.0.0.1:9";
    process.env.HARBOR_API_KEY = "user-real-key";
    try {
      const check = await runLocalCheck(harbor, { limit: 4, claims: true });
      expect(check.ok, check.lines.join("\n")).toBe(true);
    } finally {
      if (saved.url === undefined) delete process.env.HARBOR_BASE_URL;
      else process.env.HARBOR_BASE_URL = saved.url;
      if (saved.key === undefined) delete process.env.HARBOR_API_KEY;
      else process.env.HARBOR_API_KEY = saved.key;
    }
  }, 120_000);
});

describe("a large response does not flood the README", () => {
  it("prints a few required fields, keeps every output under the budget, and claim 4 still matches", async () => {
    const text = readFileSync(resolve("test/fixtures/docs-review/large-response.json"), "utf8");
    const ir = parseOpenApi("large-response", text);
    const files = generateSurfaces(ir, { specText: text }).files;
    const readme = files["README.md"] ?? "";
    expect(readme.split("\n").length).toBeLessThan(320);
    for (const [, body] of readme.matchAll(/```json\n([\s\S]*?)```/g)) expect((body ?? "").split("\n").length).toBeLessThanOrEqual(41);
    expect(readme).toContain("console.log(JSON.stringify({ id: project.id, name: project.name");
    const server = await startReferenceServer(ir);
    try {
      const report = await runDocsExamples({ ir, spec: "large-response", readme, files, baseUrl: server.url, token: server.token, reset: server.reset });
      expect(report.examples.filter((row) => row.status !== "pass")).toEqual([]);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  }, 120_000);
});
