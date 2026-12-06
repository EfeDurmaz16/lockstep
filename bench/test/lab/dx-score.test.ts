import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "../../../test/helpers/kit-gen.js";
import { writeGenerated } from "../../../src/write.js";
import { parseDxSpec } from "../../lab/dx-spec.js";
import { formatDxScore, scoreDirectory } from "../../lab/dx-score.js";

const SPEC = resolve("bench/lab/docs/dx-spec.md");

function writeTree(root: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, body);
  }
}

describe("dx spec catalog", () => {
  it("loads 58 rules with kinds and checks from dx-spec.md", () => {
    const rules = parseDxSpec(readFileSync(SPEC, "utf8"));
    expect(rules).toHaveLength(58);
    expect(rules.filter((rule) => rule.surface === "TS")).toHaveLength(18);
    expect(rules.filter((rule) => rule.surface === "PY")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "CLI")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "MCP")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "DOC")).toHaveLength(8);
    expect(rules.filter((rule) => rule.surface === "PKG")).toHaveLength(8);
    expect(rules.every((rule) => rule.kind === "standard" || rule.kind === "house")).toBe(true);
    expect(rules.filter((rule) => rule.checkKind === "human").map((rule) => rule.id)).toEqual(["CLI-06", "DOC-04", "DOC-06"]);
    expect(rules.filter((rule) => rule.kind === "house").map((rule) => rule.id)).toEqual(["TS-16", "MCP-04", "DOC-08"]);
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

  it.each([
    "No authentication is required for this API.",
    "This public service requires no credentials.",
    "Authentication: none.",
  ])("passes DOC-01 for an auth-free concept phrased as %s", (wording) => {
    const root = mkdtempSync(join(tmpdir(), "dx-auth-free-"));
    writeTree(root, {
      "package.json": JSON.stringify({ name: "auth-free", types: "sdk.ts", main: "sdk.js" }),
      "sdk.ts": "export class Client {}\n",
      "README.md": `\`\`\`bash\npnpm add auth-free\n\`\`\`\n\n${wording}\n`,
    });
    const report = scoreDirectory(root, { specPath: SPEC, house: true });
    expect(report.results.find((item) => item.id === "DOC-01")?.status).toBe("pass");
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
    const ir = specView("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const root = mkdtempSync(join(tmpdir(), "dx-harbor-"));
    writeGenerated(root, viewKit(ir).files);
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

  it("scores CLI-01 and CLI-03 on a use of the failure exit, not on the exit-code table", () => {
    const ir = specView("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const root = mkdtempSync(join(tmpdir(), "dx-cli-exit-"));
    writeGenerated(root, viewKit(ir).files);
    const status = (id: string) => scoreDirectory(root, { specPath: SPEC, house: true }).results.find((item) => item.id === id)?.status;
    expect([status("CLI-01"), status("CLI-03")]).toEqual(["pass", "pass"]);
    // A CLI whose failures all exit 0 keeps its EXIT table; the rules must still fail it. The kit CLI's failure exit
    // is the kit runtime's (agent/runtime/cli/help.ts exitCodeOf), shipped beside agent/cli.ts.
    const help = join(root, "agent", "runtime", "cli", "help.ts");
    const text = readFileSync(help, "utf8");
    expect(text).toContain("return EXIT.failure;");
    writeFileSync(help, text.split("return EXIT.failure;").join("return EXIT.ok;"));
    expect(readFileSync(help, "utf8")).toContain("failure: 1");
    expect([status("CLI-01"), status("CLI-03")]).toEqual(["fail", "fail"]);
  });

  it("fails TS-15 on Parameters passthrough and passes a named signature", () => {
    const bad = mkdtempSync(join(tmpdir(), "dx-ts15-bad-"));
    writeTree(bad, {
      "package.json": JSON.stringify({ name: "passthrough", types: "index.d.ts", main: "index.js" }),
      "index.d.ts": `export class Client {
  accept: { create: (...args: Parameters<Client["PostQuotesQuoteAccept"]>) => ReturnType<Client["PostQuotesQuoteAccept"]> };
}
export class ApiError { status: number; requestId?: string; }
`,
      "README.md": "# passthrough\n",
    });
    expect(scoreDirectory(bad, { specPath: SPEC, house: false }).results.find((item) => item.id === "TS-15")?.status).toBe("fail");

    const good = mkdtempSync(join(tmpdir(), "dx-ts15-good-"));
    writeTree(good, {
      "package.json": JSON.stringify({ name: "named", types: "index.d.ts", main: "index.js" }),
      "index.d.ts": `export class Client {
  customers: { create: (body: { email: string }, opts?: object) => Promise<{ id: string }> };
}
export class ApiError { status: number; requestId?: string; }
`,
      "README.md": "# named\n",
    });
    expect(scoreDirectory(good, { specPath: SPEC, house: false }).results.find((item) => item.id === "TS-15")?.status).toBe("pass");
  });

  it("fails TS-18 on identical name-only error stubs and passes distinct subclasses", () => {
    const bad = mkdtempSync(join(tmpdir(), "dx-ts18-bad-"));
    writeTree(bad, {
      "package.json": JSON.stringify({ name: "stubs", types: "sdk.ts", main: "sdk.js" }),
      "sdk.ts": `export class ApiError extends Error {
  constructor(status: number, body: unknown, requestId?: string) {
    super(String(status));
    this.name = "ApiError";
  }
}
export class AuthenticationError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "AuthenticationError";
  }
}
export class RateLimitError extends ApiError {
  constructor(status: number, body: unknown, requestId?: string) {
    super(status, body, requestId);
    this.name = "RateLimitError";
  }
}
`,
      "README.md": "# stubs\n",
    });
    expect(scoreDirectory(bad, { specPath: SPEC, house: false }).results.find((item) => item.id === "TS-18")?.status).toBe("fail");

    const good = mkdtempSync(join(tmpdir(), "dx-ts18-good-"));
    writeTree(good, {
      "package.json": JSON.stringify({ name: "distinct", types: "sdk.ts", main: "sdk.js" }),
      "sdk.ts": `export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly type?: string;
  readonly headers: Record<string, string>;
}
export class AuthenticationError extends ApiError {
  readonly type = "authentication_error";
}
export class RateLimitError extends ApiError {
  readonly type = "rate_limit_error";
  readonly retryAfter?: number;
}
`,
      "README.md": "# distinct\n",
    });
    const report = scoreDirectory(good, { specPath: SPEC, house: false });
    expect(report.results.find((item) => item.id === "TS-18")?.status).toBe("pass");
    expect(report.results.find((item) => item.id === "TS-17")?.status).toBe("pass");
  });
});
