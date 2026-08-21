import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { generateSurfaces } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { parseDxSpec } from "../src/dx-spec.js";
import { formatDxScore, scoreDirectory } from "../src/dx-score.js";

const SPEC = resolve("docs/dx-spec.md");

function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
}

describe("dx spec catalog", () => {
  it("loads 54 rules with kinds and checks from dx-spec.md", () => {
    const rules = parseDxSpec(readFileSync(SPEC, "utf8"));
    expect(rules).toHaveLength(54);
    expect(rules.filter((rule) => rule.surface === "TS")).toHaveLength(14);
    expect(rules.filter((rule) => rule.surface === "PY")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "CLI")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "MCP")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "DOC")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "PKG")).toHaveLength(8);
    expect(rules.every((rule) => rule.kind === "standard" || rule.kind === "house")).toBe(true);
    expect(rules.filter((rule) => rule.checkKind === "human").map((rule) => rule.id)).toEqual(["CLI-06", "DOC-04", "DOC-06"]);
    expect(rules.filter((rule) => rule.kind === "house").map((rule) => rule.id)).toEqual(["MCP-04", "DOC-08"]);
  });
});

describe("dx-score", () => {
  it("passes TS-01 on a typed error with status and request id", () => {
    const root = mkdtempSync(join(tmpdir(), "dx-good-"));
    writeTree(root, {
      "package.json": JSON.stringify({
        name: "good-sdk",
        type: "module",
        types: "index.d.ts",
        exports: { ".": { types: "./index.d.ts", default: "./index.js" } },
        sideEffects: false,
        engines: { node: ">=20" },
      }),
      "index.d.ts": `export class ApiError extends Error {
  status: number;
  requestId?: string;
}
export class Client {
  constructor(opts: { token?: string });
}
`,
      "README.md": "# good-sdk\n\n```bash\nnpm install good-sdk\n```\n",
    });
    const report = scoreDirectory(root, { specPath: SPEC, house: false });
    const row = report.results.find((item) => item.id === "TS-01");
    expect(row?.status).toBe("pass");
    expect(report.results.find((item) => item.id === "CLI-01")?.status).toBe("na");
  });

  it("scores DOC-05 from the docs constructor, not the first exported class", () => {
    const root = mkdtempSync(join(tmpdir(), "dx-ctor-"));
    writeTree(root, {
      "sdk.ts": "export class ApiError {}\nexport class HarborClient {}\n",
      "README.md": "```ts\nconst client = new HarborClient({ token: process.env.LOCKSTEP_TOKEN });\n```\n",
    });
    const report = scoreDirectory(root, { specPath: SPEC, house: true });
    expect(report.results.find((item) => item.id === "DOC-05")?.status).toBe("pass");
  });

  it("allows named YOUR_API_KEY placeholders in docs", () => {
    const root = mkdtempSync(join(tmpdir(), "dx-docs-"));
    writeTree(root, {
      "package.json": JSON.stringify({ name: "named-ph", types: "index.d.ts", main: "index.js" }),
      "index.d.ts": "export class Client { token?: string; }\nexport class ApiError { status: number; requestId?: string; }\n",
      "README.md": "# named-ph\n\n```ts\nconst client = new Client({ apiKey: \"YOUR_API_KEY\" });\n```\n",
    });
    const report = scoreDirectory(root, { specPath: SPEC, house: false });
    expect(report.results.find((item) => item.id === "DOC-02")?.status).toBe("pass");
  });

  it("does not treat a client.ts SDK file as a CLI surface", () => {
    const root = mkdtempSync(join(tmpdir(), "dx-client-"));
    writeTree(root, {
      "package.json": JSON.stringify({ name: "only-sdk", types: "src/client.d.ts", main: "src/client.js" }),
      "src/client.d.ts": "export class Client { token?: string; }\nexport class ApiError { status: number; requestId?: string; }\n",
      "README.md": "# only-sdk\n",
    });
    const report = scoreDirectory(root, { specPath: SPEC, house: false });
    expect(report.results.find((item) => item.id === "CLI-01")?.status).toBe("na");
    expect(report.results.find((item) => item.id === "TS-01")?.status).toBe("pass");
  });

  it("fails TS-01 when the error class is only a message string", () => {
    const root = mkdtempSync(join(tmpdir(), "dx-bad-"));
    writeTree(root, {
      "package.json": JSON.stringify({ name: "bad-sdk", types: "index.d.ts", main: "index.js" }),
      "index.d.ts": `export class ApiError extends Error {}
export class Client {}
`,
      "README.md": "# bad-sdk\n",
    });
    const report = scoreDirectory(root, { specPath: SPEC, house: false });
    expect(report.results.find((item) => item.id === "TS-01")?.status).toBe("fail");
    expect(report.failing).toContain("TS-01");
  });

  it("does not put house rules in the exemplar (standard) total", () => {
    const root = mkdtempSync(join(tmpdir(), "dx-house-"));
    writeTree(root, {
      "package.json": JSON.stringify({ name: "x", types: "index.d.ts", main: "index.js" }),
      "index.d.ts": "export class Client {}\n",
      "README.md": "# x\n",
    });
    const report = scoreDirectory(root, { specPath: SPEC, house: false });
    expect(report.results.find((item) => item.id === "MCP-04")?.status).toBe("na");
    expect(report.standard.ids).not.toContain("MCP-04");
    expect(report.standard.ids).not.toContain("DOC-08");
  });

  it("scores a generated Harbor kit with the same path and prints failing ids", () => {
    const ir = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const root = mkdtempSync(join(tmpdir(), "dx-harbor-"));
    writeGenerated(root, generateSurfaces(ir).files);
    const report = scoreDirectory(root, { specPath: SPEC, house: true });
    expect(report.surfaces.TS).toBeDefined();
    expect(report.surfaces.PY).toBeDefined();
    expect(report.surfaces.CLI).toBeDefined();
    expect(report.surfaces.MCP).toBeDefined();
    expect(report.surfaces.DOC).toBeDefined();
    expect(report.surfaces.PKG).toBeDefined();
    expect(report.kit).toBe(true);
    expect(report.total.applicable).toBeGreaterThan(0);
    expect(report.total.score).toBeGreaterThanOrEqual(0);
    expect(report.total.score).toBeLessThanOrEqual(100);
    const text = formatDxScore(report);
    expect(text).toContain("dx-score");
    expect(text).toMatch(/TS\s+\d+\/\d+/);
    if (report.failing.length) expect(text).toContain(report.failing[0]);
    expect(report.results.find((item) => item.id === "TS-01")?.status).toBe("pass");
    expect(report.results.find((item) => item.id === "CLI-06")?.status).toBe("human");
  });
});
