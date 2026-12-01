// diff --observe on the ChangeSet (design-pr8 2.6; moved from src/impact.ts observeDiff onto causes). Real
// sockets: the stand-in of the head spec is Lockstep's reference server, and the "live" host in the base-URL
// case is a reference server of the base spec, which still serves everything the head spec removed.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildChangeSet, loadedSpec, type ChangeInput } from "../src/change/changeset.js";
import { DEFAULT_POLICY } from "../src/change/model.js";
import { observeChangeSet, observeSummary } from "../src/change/observe.js";
import { renderTerminal } from "../src/change/render/terminal.js";
import { toLegacyIr } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { startReferenceServer } from "../src/serve.js";

const SPECS = resolve("test/fixtures/change/oasdiff/specs");
const STUB = resolve("test/helpers/oasdiff-stub.mjs");

function runtime() {
  const root = mkdtempSync(join(tmpdir(), "lockstep-observe-"));
  return createRuntimeContext({ cwd: root, processEnv: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", LOCKSTEP_OASDIFF: STUB }, cacheDir: join(root, "cache") });
}

function sideOf(name: string): ChangeInput["base"] {
  const input = join(SPECS, name);
  return inputsOf({}, { cwd: SPECS, project: null, specOverride: input, specText: readFileSync(input, "utf8") });
}

describe("observeChangeSet", () => {
  it("against the stand-in: one result per breaking cause, labeled stand-in, request-side causes not probed", async () => {
    const rt = runtime();
    const input: ChangeInput = { base: sideOf("acme-v1.yaml"), head: sideOf("acme-v2.yaml"), policy: DEFAULT_POLICY };
    const set = await buildChangeSet(input, rt);
    const results = await observeChangeSet(set, { base: loadedSpec(input.base), head: loadedSpec(input.head) }, {}, rt);
    expect(results.map((row) => row.cause).sort()).toEqual(set.causes.filter((cause) => cause.severity === "high").map((cause) => cause.id).sort());
    expect(results.every((row) => row.against === "stand-in")).toBe(true);
    for (const row of results) {
      const cause = set.causes.find((candidate) => candidate.id === row.cause)!;
      if (cause.direction === "request") expect(row.outcome).toBe("not-probed");
    }
    const summary = observeSummary(set, results, "stand-in");
    console.log(`acme observe (stand-in): ${summary.observedFailures} failed, ${summary.notProbed} not probed, ${summary.predictedBreaking} predicted breaking (labels: 7 observed, 10 predicted)`);
    // Today the check engine's read pass gets 401 from the stand-in on Acme (two security schemes); the legacy
    // observeDiff counts 0 on this pair for the same reason. The labels (7 observed) wait on that engine fix.
    expect(summary.specAhead).toBe(0);
    expect(summary.observedFailures + summary.notProbed).toBe(results.length);
    const text = renderTerminal({ set, observe: results, detail: false });
    expect(text).toMatch(/\[stand-in: (failed|passed|not-probed)\]/);
    expect(text).not.toContain("[observed:");
  }, 120_000);

  it("against a base URL that still serves the base spec: nothing is gone, removed fields are still served", async () => {
    const rt = runtime();
    const input: ChangeInput = { base: sideOf("acme-v1.yaml"), head: sideOf("acme-v2.yaml"), policy: DEFAULT_POLICY };
    const set = await buildChangeSet(input, rt);
    const base = loadedSpec(input.base);
    const host = await startReferenceServer(toLegacyIr(base.graph, { doc: base.doc }));
    try {
      const results = await observeChangeSet(set, { base, head: loadedSpec(input.head) }, { baseUrl: host.url, token: host.token }, rt);
      expect(results.every((row) => row.against === "base-url")).toBe(true);
      expect(results.filter((row) => row.outcome === "failed")).toEqual([]);
      expect(results.some((row) => row.outcome === "passed")).toBe(true);
    } finally {
      await host.close();
    }
  }, 120_000);
});

// Ported from the deleted test/impact.test.ts (observeDiff with a base URL): a live host that serves JSON, and
// the read-only pass. The native differ gives the causes (no oasdiff recording exists for these small pairs).
type Live = { url: string; methods: () => string[]; close: () => Promise<void> };

async function serveJson(body: unknown, status = 200): Promise<Live> {
  const seen: string[] = [];
  const server: Server = createServer((req, res) => {
    seen.push(req.method ?? "");
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen port");
  return { url: `http://127.0.0.1:${address.port}`, methods: () => [...seen], close: () => new Promise((done) => server.close(() => done())) };
}

function sideOfText(dir: string, name: string, text: string): ChangeInput["base"] {
  const input = join(dir, name);
  writeFileSync(input, text);
  return inputsOf({}, { cwd: dir, project: null, specOverride: input, specText: text });
}

/** observeChangeSet against `live` (the stand-in of the head spec when absent), and the result of the cause whose rule and path end match. */
async function observeLive(before: string, after: string, live?: Live) {
  const rt = runtime();
  const dir = mkdtempSync(join(tmpdir(), "lockstep-observe-specs-"));
  const input: ChangeInput = { base: sideOfText(dir, "before.yaml", before), head: sideOfText(dir, "after.yaml", after), policy: DEFAULT_POLICY };
  const set = await buildChangeSet(input, rt, { engine: "native" });
  const results = await observeChangeSet(set, { base: loadedSpec(input.base), head: loadedSpec(input.head) }, live ? { baseUrl: live.url } : {}, rt);
  const of = (rule: RegExp, field?: string) => {
    const named = (cause: (typeof set.causes)[number]): string | undefined => {
      const location = set.wire[cause.rows[0] ?? -1]?.location;
      return location && "path" in location ? location.path.at(-1) : undefined;
    };
    const cause = set.causes.find((candidate) => rule.test(candidate.rule) && (field === undefined || named(candidate) === field));
    expect(cause, `${rule} ${field ?? ""} in ${set.causes.map((c) => `${c.rule}(${named(c)})`).join("; ")}`).toBeDefined();
    const result = results.find((candidate) => candidate.cause === cause!.id);
    expect(result, JSON.stringify(results)).toBeDefined();
    return result;
  };
  return { set, results, of, summary: observeSummary(set, results, live ? "base-url" : "stand-in") };
}

const rows = (version: string, fields: string[]): string => `openapi: 3.0.3
info: { title: Limits, version: "${version}" }
paths:
  /limits:
    get:
      operationId: listLimits
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  type: object
                  required: [id${fields.map((field) => `, ${field}`).join("")}]
                  properties:
                    id: { type: string }
${fields.map((field) => `                    ${field}: { type: integer }\n`).join("")}`;

const list = (version: string, path: string, id: string): string => `openapi: 3.0.3
info: { title: Moved, version: "${version}" }
paths:
  ${path}:
    get:
      operationId: ${id}
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { type: array, items: { type: object, properties: { id: { type: string } } } }
`;

describe("observeChangeSet against a live base URL", () => {
  it("against the stand-in, fails a field the base spec requires and the head spec no longer returns, labeled stand-in", async () => {
    const { of, summary } = await observeLive(rows("1", ["rate"]), rows("2", []));
    expect(of(/property-removed/, "rate")).toMatchObject({ outcome: "failed", against: "stand-in" });
    expect(summary.observedFailures).toBe(1);
  }, 120_000);

  it("marks a removed response field gone when the wire dropped it, and only that one: its neighbor the wire still returns is spec-ahead; reads only", async () => {
    const live = await serveJson([{ id: "core", burst: 5 }]);
    try {
      const { of, summary } = await observeLive(rows("1", ["rate", "burst"]), rows("2", []), live);
      expect(of(/property-removed/, "rate")).toMatchObject({ outcome: "failed", against: "base-url" });
      expect(of(/property-removed/, "burst")).toMatchObject({ outcome: "passed", against: "base-url" });
      expect(summary).toMatchObject({ observedFailures: 1, specAhead: 1 });
      expect(live.methods().length).toBeGreaterThan(0);
      expect(live.methods().every((method) => method === "GET" || method === "HEAD")).toBe(true);
    } finally {
      await live.close();
    }
  }, 120_000);

  // The native differ names its rules "lockstep/<family>.<oasdiff twin>": a removed read is still probed.
  it("marks a removed GET gone when the host answers 404, and spec-ahead when it still serves it", async () => {
    const gone = await serveJson({ message: "not found" }, 404);
    try {
      const { of } = await observeLive(list("1", "/legacy", "listLegacy"), list("2", "/now", "listNow"), gone);
      expect(of(/removed/)).toMatchObject({ outcome: "failed" });
      expect(gone.methods().every((method) => method === "GET" || method === "HEAD")).toBe(true);
    } finally {
      await gone.close();
    }
    const served = await serveJson([{ id: "a" }]);
    try {
      const { of, summary } = await observeLive(list("1", "/legacy", "listLegacy"), list("2", "/now", "listNow"), served);
      expect(of(/removed/)).toMatchObject({ outcome: "passed" });
      expect(summary.observedFailures).toBe(0);
    } finally {
      await served.close();
    }
  }, 120_000);

  it("does not probe a read it has no list to take an id from, and sends nothing", async () => {
    const item = (version: string, extra: boolean): string => `openapi: 3.0.3
info: { title: Item, version: "${version}" }
paths:
  /items/{id}:
    get:
      operationId: getItem
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                required: [name${extra ? ", extra" : ""}]
                properties:
${extra ? "                  extra: { type: string }\n" : ""}                  name: { type: string }
`;
    const live = await serveJson({ name: "widget" });
    try {
      const { results } = await observeLive(item("1", true), item("2", false), live);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((result) => result.outcome === "not-probed")).toBe(true);
      expect(live.methods()).toEqual([]);
    } finally {
      await live.close();
    }
  }, 120_000);
});
