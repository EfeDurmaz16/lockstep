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
      expect(runnable.length).toBeGreaterThan(0);
      for (const fence of runnable) {
        expect(fence.index).toBeGreaterThan(start);
        expect(fence.index).toBeLessThan(end);
      }
    }
  });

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
    expect(readme).toContain('client.widgets.create({"name":"name_1"})');
    expect(readme).toContain('client.widgets.create(name="name_1")');
    expect(readme).not.toContain("### TypeScript (unrunnable)");
    expect(readme).not.toContain("### Python (unrunnable)");
  });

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
  });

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
      });
      expect(report.failed).toBe(0);
      expect(report.ok).toBe(true);
    } finally {
      await server.close();
    }
  });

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
  });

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
  });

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
  });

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
  });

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
  });

  it("runs Harbor, polar-slice, and pokeapi-slice", async () => {
    const result = await runDocsSuite({ root: packageRoot() });
    expect(result.reports.map((row) => row.spec)).toEqual(["harbor", "polar-slice", "pokeapi-slice"]);
    expect(result.ok).toBe(true);
    expect(readFileSync(result.path, "utf8")).toContain("Claim 4");
  }, 60_000);

  it("scores Harbor DOC-05 and DOC-08 pass", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-docdx-"));
    writeGenerated(dir, generateSurfaces(harbor).files);
    const report = scoreDirectory(dir);
    expect(report.results.find((row) => row.id === "DOC-05")?.status).toBe("pass");
    expect(report.results.find((row) => row.id === "DOC-08")?.status).toBe("pass");
  });
});
