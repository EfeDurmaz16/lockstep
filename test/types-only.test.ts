import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { detectionRates } from "../src/detect.js";
import { compareTypeToWire, parsePublishedTypes } from "../src/types-only.js";

const dts = readFileSync(resolve("test/fixtures/types-only/lies.d.ts"), "utf8");
const pyi = readFileSync(resolve("test/fixtures/types-only/lies.pyi"), "utf8");

async function serve(routes: Record<string, unknown>): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    const body = routes[path];
    if (body === undefined) {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("need a TCP port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

describe("types-only compare", () => {
  const types = parsePublishedTypes(dts, "lies.d.ts");
  const source = types.find((item) => item.name === "ActionSearchSource");
  const usage = types.find((item) => item.name === "UsageResponse");
  const discount = types.find((item) => item.name === "Discount");

  it("reads published interfaces from a .d.ts file", () => {
    expect(source?.fields.find((field) => field.name === "type")?.literals).toEqual(["url"]);
    expect(usage?.fields.find((field) => field.name === "usage")?.nullable).toBe(false);
    expect(discount?.fields.map((field) => field.name)).toEqual(["id"]);
  });

  it("reads published TypedDicts from a .pyi stub", () => {
    const stubs = parsePublishedTypes(pyi, "lies.pyi");
    const search = stubs.find((item) => item.name === "ActionSearchSource");
    expect(search?.fields.find((field) => field.name === "type")?.literals).toEqual(["url"]);
  });

  it("catches ActionSearchSource literal and null lies against live HTTP (wd-012)", async () => {
    if (!source) throw new Error("ActionSearchSource missing");
    const server = await serve({ "/sources": { type: "api", url: null, name: "oai-weather" } });
    try {
      const wire = await fetch(`${server.url}/sources`).then((res) => res.json());
      const findings = compareTypeToWire(source, wire);
      expect(findings.some((item) => item.kind === "literal_miss" && item.field === "type")).toBe(true);
      expect(findings.some((item) => item.kind === "null_forbidden" && item.field === "url")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches a non-nullable usage field against live null (wd-041)", async () => {
    if (!usage) throw new Error("UsageResponse missing");
    const server = await serve({ "/usage": { usage: null } });
    try {
      const wire = await fetch(`${server.url}/usage`).then((res) => res.json());
      const findings = compareTypeToWire(usage, wire);
      expect(findings.some((item) => item.kind === "null_forbidden" && item.field === "usage")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches a Discount type that dropped coupon against live HTTP (wd-043)", async () => {
    if (!discount) throw new Error("Discount missing");
    const server = await serve({ "/discount": { id: "di_1", coupon: "SAVE10" } });
    try {
      const wire = await fetch(`${server.url}/discount`).then((res) => res.json());
      const findings = compareTypeToWire(discount, wire);
      expect(findings.some((item) => item.kind === "extra_field" && item.field === "coupon")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("is quiet when the published type matches the wire", () => {
    if (!discount) throw new Error("Discount missing");
    expect(compareTypeToWire(discount, { id: "di_1" })).toEqual([]);
  });
});

describe("detection headline", () => {
  it("recomputes M1 from the first 70 incidents", () => {
    const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{
      detect_today: string;
    }>;
    const rates = detectionRates(incidents, 70);
    expect(rates).toMatchObject({ n: 70, full: 17, partial: 21, miss: 32, fullPct: 24, partialPct: 30 });
  });
});
