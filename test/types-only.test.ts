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
  const retention = types.find((item) => item.name === "PromptCacheRetention");
  const functionOutput = types.find((item) => item.name === "FunctionCallOutput");
  const mcpCall = types.find((item) => item.name === "McpCall");
  const imageModel = types.find((item) => item.name === "ImageModel");
  const pullsUpdate = types.find((item) => item.name === "PullsUpdate");
  const label = types.find((item) => item.name === "PullRequestLabel");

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

  it("catches a hyphenated literal against live underscore (wd-018, wd-062)", async () => {
    if (!retention) throw new Error("PromptCacheRetention missing");
    const server = await serve({ "/retention": { prompt_cache_retention: "in_memory" } });
    try {
      const wire = await fetch(`${server.url}/retention`).then((res) => res.json());
      const findings = compareTypeToWire(retention, wire);
      expect(findings.some((item) => item.kind === "literal_miss" && item.field === "prompt_cache_retention")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches output typed as string when the wire is a list (wd-026)", async () => {
    if (!functionOutput) throw new Error("FunctionCallOutput missing");
    const server = await serve({ "/output": { output: [{ type: "text", text: "hi" }] } });
    try {
      const wire = await fetch(`${server.url}/output`).then((res) => res.json());
      const findings = compareTypeToWire(functionOutput, wire);
      expect(findings.some((item) => item.kind === "kind_miss" && item.field === "output")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches an mcp_call type that dropped live keys (wd-042)", async () => {
    if (!mcpCall) throw new Error("McpCall missing");
    const server = await serve({ "/mcp": { type: "mcp_call", id: "c1", server_label: "git", name: "list" } });
    try {
      const wire = await fetch(`${server.url}/mcp`).then((res) => res.json());
      const findings = compareTypeToWire(mcpCall, wire);
      expect(findings.some((item) => item.kind === "extra_field" && item.field === "server_label")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches a never-typed request body against a live object (wd-049)", async () => {
    if (!pullsUpdate) throw new Error("PullsUpdate missing");
    const server = await serve({ "/pulls": { data: { title: "fix" } } });
    try {
      const wire = await fetch(`${server.url}/pulls`).then((res) => res.json());
      const findings = compareTypeToWire(pullsUpdate, wire);
      expect(findings.some((item) => item.kind === "kind_miss" && item.field === "data")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches a model literal that omitted a live name (wd-051)", async () => {
    if (!imageModel) throw new Error("ImageModel missing");
    const server = await serve({ "/models": { model: "gpt-image-2" } });
    try {
      const wire = await fetch(`${server.url}/models`).then((res) => res.json());
      const findings = compareTypeToWire(imageModel, wire);
      expect(findings.some((item) => item.kind === "literal_miss" && item.field === "model")).toBe(true);
    } finally {
      await server.close();
    }
  });

  it("catches a string field that is null on the wire (wd-064)", async () => {
    if (!label) throw new Error("PullRequestLabel missing");
    const server = await serve({ "/labels": { description: null } });
    try {
      const wire = await fetch(`${server.url}/labels`).then((res) => res.json());
      const findings = compareTypeToWire(label, wire);
      expect(findings.some((item) => item.kind === "null_forbidden" && item.field === "description")).toBe(true);
    } finally {
      await server.close();
    }
  });
});

/** The lies fixture declares no nullable field, so nothing pinned the silent
 *  direction: a field the SDK already declares as `T | null` must produce no
 *  finding when the wire sends null. `null` inside a union is a LiteralTypeNode
 *  whose literal is the NullKeyword, so reading only the bare NullKeyword made
 *  every nullable field parse as non-nullable. Against pokenode-ts and the live
 *  PokeAPI that turned four correctly declared fields into four false findings. */
const NULLABLE_DTS = `
export interface Move {
  id: number;
  effect_chance: number | null;
  name: string | null | undefined;
  parent: Move | null;
  tags: string[] | null;
  kind: "physical" | "special" | null;
}
`;

describe("declared nullable fields stay silent", () => {
  const move = parsePublishedTypes(NULLABLE_DTS, "poke.d.ts").find((item) => item.name === "Move");

  it("parses every union spelling of null as nullable", () => {
    if (!move) throw new Error("Move missing");
    const nullable = Object.fromEntries(move.fields.map((field) => [field.name, field.nullable]));
    expect(nullable).toEqual({
      id: false,
      effect_chance: true,
      name: true,
      parent: true,
      tags: true,
      kind: true,
    });
  });

  it("keeps the non-null part of the union as the declared kind", () => {
    if (!move) throw new Error("Move missing");
    const kinds = Object.fromEntries(move.fields.map((field) => [field.name, field.kind]));
    expect(kinds).toMatchObject({ effect_chance: "number", name: "string", parent: "object", tags: "array" });
  });

  it("reports nothing when the wire sends null for a declared nullable field", async () => {
    if (!move) throw new Error("Move missing");
    const server = await serve({
      "/moves": { id: 1, effect_chance: null, name: null, parent: null, tags: null, kind: null },
    });
    try {
      const wire = await fetch(`${server.url}/moves`).then((res) => res.json());
      expect(compareTypeToWire(move, wire)).toEqual([]);
    } finally {
      await server.close();
    }
  });

  it("still reports a null the SDK forbids", async () => {
    if (!move) throw new Error("Move missing");
    const server = await serve({ "/moves": { id: null, effect_chance: null, name: null, parent: null, tags: null, kind: null } });
    try {
      const wire = await fetch(`${server.url}/moves`).then((res) => res.json());
      const findings = compareTypeToWire(move, wire);
      expect(findings.map((item) => [item.kind, item.field])).toEqual([["null_forbidden", "id"]]);
    } finally {
      await server.close();
    }
  });
});

describe("detection headline", () => {
  it("recomputes M1 from the first 70 incidents", () => {
    const incidents = JSON.parse(readFileSync(resolve("experiments/research/incidents.json"), "utf8")) as Array<{
      detect_today: string;
    }>;
    const rates = detectionRates(incidents, 70);
    expect(rates).toMatchObject({ n: 70, full: 30, partial: 21, miss: 19, fullPct: 43, partialPct: 30 });
  });
});
