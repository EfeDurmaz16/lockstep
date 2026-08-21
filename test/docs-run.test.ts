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
  it("runs Harbor TypeScript and Python examples and matches documented JSON (claim 4)", async () => {
    const files = generateSurfaces(harbor).files;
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

  it("fails when the documented JSON is a lie", async () => {
    const files = generateSurfaces(harbor).files;
    const broken = (files["README.md"] ?? "").replace(/customer_1/g, "customer_missing");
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
