import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi } from "../src/parse.js";
import { clientClassName, generateSurfaces, validateValue } from "../src/generate.js";
import { writeGenerated } from "../src/write.js";
import { scoreDirectory } from "../src/dx-score.js";

const spec = readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8");
const ir = parseOpenApi("harbor", spec);

async function loadHarborClient() {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-sdk-"));
  writeGenerated(dir, generateSurfaces(ir).files);
  const source = readFileSync(join(dir, "sdk.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  const out = join(dir, ".sdk.js");
  writeFileSync(out, js);
  const mod = await import(pathToFileURL(out).href);
  return { dir, source, Client: mod[clientClassName(ir)] as new (opts: { baseUrl: string; token?: string; maxRetries?: number }) => {
    customers: { get: (id: string, opts?: { maxRetries?: number }) => Promise<{ phone: string | null }> };
  } };
}

async function serve429(afterMs: number): Promise<{ url: string; hits: () => number; close: () => Promise<void> }> {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits += 1;
    if (hits === 1) {
      res.writeHead(429, { "retry-after-ms": String(afterMs), "content-type": "application/json" });
      res.end(JSON.stringify({ error: "slow" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: "c1", email: "a@b.c", name: "A", created_at: "t", phone: null }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("need a TCP port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    hits: () => hits,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

describe("generated TypeScript client behavior", () => {
  it("emits nullable IR fields as string | null", () => {
    const phone = ir.schemas.Customer;
    expect(phone?.kind).toBe("object");
    if (phone?.kind !== "object") throw new Error("Customer missing");
    expect(phone.properties.phone).toEqual({ kind: "string", nullable: true });
    expect(validateValue(phone.properties.phone!, null)).toBe(null);
    expect(() => validateValue({ kind: "string", nullable: false }, null)).toThrow(/expected string/);
    const files = generateSurfaces(ir).files;
    expect(files["sdk.ts"]).toMatch(/phone\??: string \| null/);
    expect(files["sdk.py"]).toMatch(/phone: str \| None|phone: NotRequired\[str \| None\]/);
  });

  it("sleeps for Retry-After before the second GET (TS-03, IR-01)", async () => {
    const { Client } = await loadHarborClient();
    const server = await serve429(80);
    try {
      const client = new Client({ baseUrl: server.url, token: "t" });
      const started = Date.now();
      const row = await client.customers.get("c1");
      expect(Date.now() - started).toBeGreaterThanOrEqual(80);
      expect(server.hits()).toBe(2);
      expect(row.phone).toBe(null);
    } finally {
      await server.close();
    }
  });

  it("maxRetries 0 does not retry a 429 (TS-04)", async () => {
    const { Client } = await loadHarborClient();
    const server = await serve429(80);
    try {
      const client = new Client({ baseUrl: server.url, token: "t", maxRetries: 0 });
      await expect(client.customers.get("c1")).rejects.toMatchObject({ status: 429 });
      expect(server.hits()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("per-request maxRetries 0 overrides the client default (TS-04)", async () => {
    const { Client } = await loadHarborClient();
    const server = await serve429(80);
    try {
      const client = new Client({ baseUrl: server.url, token: "t", maxRetries: 3 });
      await expect(client.customers.get("c1", { maxRetries: 0 })).rejects.toMatchObject({ status: 429 });
      expect(server.hits()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it("scores Harbor TS-03 and TS-04 pass after the retry work", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-dx-"));
    writeGenerated(dir, generateSurfaces(ir).files);
    const report = scoreDirectory(dir);
    expect(report.results.find((row) => row.id === "TS-03")?.status).toBe("pass");
    expect(report.results.find((row) => row.id === "TS-04")?.status).toBe("pass");
  });
});
