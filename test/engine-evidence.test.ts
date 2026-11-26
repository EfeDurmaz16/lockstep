// The pure parts of the engine: how a flow step's input is bound, and how a run directory stores
// a body it must not keep.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bodyNotKept, callKey, openRunDir, readRunDir, recordWithoutValues, shapeOf } from "../src/engine/evidence.js";
import { bindInput, resolveValue } from "../src/engine/run.js";
import type { CallRow, RunManifest } from "../src/engine/types.js";
import type { EvidenceRecord } from "../src/targets/types.js";

const b64 = (value: unknown): string => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64");

function record(body: unknown, headers: Array<[string, string]> = [], subject = "ts", callId = "case:one"): EvidenceRecord {
  const text = b64(body);
  return {
    subject, callId, admitted: true,
    exchange: {
      seq: 0, startedMs: 0, endedMs: 1, stepIndex: -2, attempt: 0,
      request: { method: "POST", path: "/things", query: "", headers: [["content-type", "application/json"]], bodyBase64: b64({ name: "secret name" }), bodyBytes: 22 },
      response: { status: 201, headers, bodyBase64: text, bodyBytes: Buffer.from(text, "base64").length },
    },
  } as unknown as EvidenceRecord;
}

describe("resolveValue: what a later step takes from an earlier answer", () => {
  it("reads a body path, the first row of a list, and the last segment of a Location header", () => {
    expect(resolveValue({ from: "body", path: ["data", "id"] }, record({ data: { id: "a_1" } }))).toBe("a_1");
    expect(resolveValue({ from: "list-item", itemsPath: ["rows"], field: ["id"] }, record({ rows: [{ id: "r_1" }, { id: "r_2" }] }))).toBe("r_1");
    expect(resolveValue({ from: "list-item", itemsPath: [], field: ["id"] }, record([{ id: 7 }]))).toBe(7);
    expect(resolveValue({ from: "header", name: "Location" }, record({}, [["location", "https://api.test/v1/things/th%201"]]))).toBe("th 1");
  });

  it("is undefined when the answer does not hold the value, so the step is reported and nothing is made up", () => {
    expect(resolveValue({ from: "list-item", itemsPath: ["rows"], field: ["id"] }, record({ rows: [] }))).toBeUndefined();
    expect(resolveValue({ from: "body", path: ["id"] }, record("not json"))).toBeUndefined();
    expect(resolveValue({ from: "header", name: "location" }, record({}))).toBeUndefined();
    expect(resolveValue({ from: "body", path: ["id"] }, undefined)).toBeUndefined();
  });
});

describe("bindInput: a value written at a CaseInput pointer", () => {
  const input = { path: { id: "invented" }, query: {}, headers: {}, cookies: {}, body: { name: "n", owner: { id: "invented" } } };
  it("writes path, query, header, cookie and nested body values without touching the input it was given", () => {
    expect(bindInput(input, "/path/id", "real").path).toEqual({ id: "real" });
    expect(bindInput(input, "/query/cursor", "c1").query).toEqual({ cursor: "c1" });
    expect(bindInput(input, "/headers/x-tenant", 42).headers).toEqual({ "x-tenant": "42" });
    expect(bindInput(input, "/cookies/sid", "s").cookies).toEqual({ sid: "s" });
    expect(bindInput(input, "/body/owner/id", "real").body).toEqual({ name: "n", owner: { id: "real" } });
    expect(bindInput(input, "/body/team/id", "t1").body).toEqual({ name: "n", owner: { id: "invented" }, team: { id: "t1" } });
    expect(bindInput(input, "/body", { whole: true }).body).toEqual({ whole: true });
    expect(input.path.id).toBe("invented");
    expect(input.body.owner.id).toBe("invented");
  });
  it("decodes the pointer escapes of RFC 6901", () => {
    expect(bindInput(input, "/query/a~1b", 1).query).toEqual({ "a/b": 1 });
  });
});

describe("a body that is not kept", () => {
  it("is stored as its size, a salted hash and its shape; never a value", () => {
    const kept = record({ id: "cus_1", email: "ada@example.com", tags: ["a", "b"], plan: { seats: 3, trial: null } });
    const stored = recordWithoutValues(kept, "salt-1");
    const text = Buffer.from(stored.exchange.response!.bodyBase64, "base64").toString("utf8");
    expect(JSON.parse(text)).toEqual({
      lockstep: "body-not-kept",
      bytes: Buffer.from(kept.exchange.response!.bodyBase64, "base64").length,
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      shape: { id: "string", email: "string", tags: ["string", "string"], plan: { seats: "number", trial: "null" } },
    });
    expect(text).not.toContain("ada@example.com");
    expect(Buffer.from(stored.exchange.request.bodyBase64, "base64").toString("utf8")).not.toContain("secret name");
    // Status, headers, method and path are kept: they are what a person needs to find the request again.
    expect(stored.exchange.response!.status).toBe(201);
    expect(stored.exchange.request.path).toBe("/things");
  });

  it("the hash depends on the salt, so it cannot be looked up, and is equal for equal bodies in one run", () => {
    const body = b64({ card: "4242" });
    const one = JSON.parse(Buffer.from(bodyNotKept(body, "a"), "base64").toString("utf8")) as { sha256: string };
    const two = JSON.parse(Buffer.from(bodyNotKept(body, "b"), "base64").toString("utf8")) as { sha256: string };
    expect(one.sha256).not.toBe(two.sha256);
    expect(bodyNotKept(body, "a")).toBe(bodyNotKept(body, "a"));
    expect(JSON.parse(Buffer.from(bodyNotKept(b64("plain text"), "a"), "base64").toString("utf8"))).toMatchObject({ shape: "not-json", bytes: 10 });
  });

  it("shapeOf shows at most three rows of a list", () => {
    expect(shapeOf([1, 2, 3, 4, 5])).toEqual(["number", "number", "number"]);
  });
});

describe("the run directory", () => {
  const manifest: RunManifest = {
    schema: "lockstep.run/v1", runId: "r", lockstep: "0", startedAt: "2026-11-25T00:00:00.000Z", seed: 1, contract: `sha256:${"0".repeat(64)}` as RunManifest["contract"],
    subjects: [], target: { kind: "stand-in" }, requests: { sent: 1, refused: 0, byMethod: { POST: 1 } }, files: {},
  };
  const row: CallRow = {
    kind: "call", subject: "ts", callId: "case:one", phase: "case", built: { invented: [], fromExample: [], fromPool: [] },
    call: { callId: "case:one", operationKey: "POST /things", input: { path: {}, query: {}, headers: {}, cookies: {}, body: { name: "n" } }, mode: "call" },
    result: { kind: "ran", outcome: { kind: "value", value: { id: "a", name: "kept?" } }, ms: 3 },
  };
  const guard = (secret: string) => ({ contains: (text: string) => text.includes(secret), redact: (text: string) => text.split(secret).join("[REDACTED]") });

  it("reads back what it wrote, grouped by subject and call", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-engine-rundir-"));
    try {
      const writer = openRunDir(dir, { guard: guard("never-present-secret"), keepValues: true, salt: "s" });
      writer.exchanges([record({ id: "a", name: "kept?" })]);
      writer.row(row);
      writer.cases({ schema: "lockstep.cases/v1", contract: manifest.contract, cases: [], skipped: [] });
      writer.manifest({ ...manifest, files: writer.hashes() });
      const data = readRunDir(dir);
      expect(data.rows).toEqual([row]);
      expect(data.records.get(callKey("ts", "case:one"))).toHaveLength(1);
      expect(Object.keys(data.manifest.files).sort()).toEqual(["cases.json", "exchanges.ndjson", "outcomes.ndjson"]);
      expect(data.manifest.files["outcomes.ndjson"]).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a secret a trusted subject sent is taken out of the stored line, and without values the returned value is a shape", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-engine-rundir-"));
    try {
      const writer = openRunDir(dir, { guard: guard("real-secret-123456"), keepValues: false, salt: "s" });
      const leaking = record({ ok: true });
      leaking.exchange.request.headers.push(["authorization", "Bearer real-secret-123456"]);
      writer.exchanges([leaking]);
      writer.row(row);
      expect(readFileSync(join(dir, "exchanges.ndjson"), "utf8")).not.toContain("real-secret-123456");
      expect(readFileSync(join(dir, "exchanges.ndjson"), "utf8")).toContain("[REDACTED]");
      expect(readFileSync(join(dir, "outcomes.ndjson"), "utf8")).not.toContain("kept?");
      expect(JSON.parse(readFileSync(join(dir, "outcomes.ndjson"), "utf8").trim()).result.outcome).toEqual({ kind: "value", value: { id: "string", name: "string" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a directory that is not a run directory, by the file that is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-engine-rundir-"));
    try {
      expect(() => readRunDir(dir)).toThrow(/is not a run directory: run\.json is missing/);
      writeFileSync(join(dir, "run.json"), JSON.stringify({ schema: "something/else" }));
      expect(() => readRunDir(dir)).toThrow(/schema is something\/else, not lockstep\.run\/v1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
