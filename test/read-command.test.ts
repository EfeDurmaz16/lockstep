// `lockstep read`, in process through the command module: the lockstep.read/v1 JSON shape bench
// parses, and exit 0 (read, no high or medium finding), 1 (such a finding) and 2 (not judged, or the
// source cannot be resolved, or a usage error).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { findCommand } from "../src/commands/registry.js";
import { parseReadArgs, run, runRead, type ReadArgs } from "../src/commands/read.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer } from "../src/wirekit/index.js";
import { tarGz } from "./helpers/runtime-archives.js";

const DIR = resolve("test/fixtures/read/claims/fleet");
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
const args = (source: string, extra: Partial<ReadArgs> = {}): ReadArgs => ({ source, specs: [], claims: false, json: true, ...extra });

describe("lockstep read --json", () => {
  it("prints exactly schema and model without --claims, and exits 0 for a judged source", async () => {
    const result = await runRead(args(join(DIR, "notes-js")));
    expect(result.exitCode).toBe(0);
    const doc = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(Object.keys(doc)).toEqual(["schema", "model"]);
    expect(doc.schema).toBe("lockstep.read/v1");
    const model = doc.model as { schema: string; source: string; label: string; kind: string; requests: unknown[]; graphShare: number; abstain?: unknown };
    expect(model).toMatchObject({ schema: "lockstep.sdk-model/v1", source: join(DIR, "notes-js"), label: "notes-js", kind: "sdk", graphShare: 1 });
    expect(model.requests).toHaveLength(7);
    expect(model.abstain).toBeUndefined();
  });

  it("adds claims and findings with --claims, and exits 0 when no finding is high or medium", async () => {
    const result = await runRead(args(join(DIR, "notes-js"), { specs: [join(DIR, "notes-covered.yaml")], claims: true }));
    const doc = JSON.parse(result.stdout) as { claims: { judged: boolean; claims: Array<{ kind: string }>; unproven: unknown[] }; findings: unknown[] };
    expect(Object.keys(doc)).toEqual(["schema", "model", "claims", "findings"]);
    expect(doc.claims.judged).toBe(true);
    expect(doc.claims.claims.filter((claim) => claim.kind === "sends")).toHaveLength(7);
    expect(doc.findings).toEqual([]);
    expect(result.exitCode).toBe(0);
  });

  it("exits 1 when a claim gives a high or medium finding, with the finding in kernel shape", async () => {
    const result = await runRead(args(join(DIR, "notes-js"), { specs: [join(DIR, "notes.yaml")], claims: true }));
    expect(result.exitCode).toBe(1);
    const doc = JSON.parse(result.stdout) as { findings: Array<{ code: string; kind: string; severity: string; operationKey: string; evidenceClass: string; fingerprint: string }> };
    expect(doc.findings.map((finding) => `${finding.code} ${finding.operationKey} ${finding.severity} ${finding.evidenceClass}`)).toEqual(["LS-ROUTES-MISSING-IN-SDK GET /tags high absence-proof"]);
    expect(doc.findings[0]!.fingerprint).toMatch(/^lsf_[0-9a-f]{16}$/);
  });

  it("exits 2 for a source that is not judged, and gives only the not-judged finding", async () => {
    const plain = await runRead(args(join(DIR, "opaque-js")));
    expect(plain.exitCode).toBe(2);
    // The fetch with a URL built from configuration is an unread site of the evaluator (PR 4 integration), so the
    // source ends call-style-unread; under the old extractors alone that call was dropped and it read as no-http-sites.
    expect(plain.stderr).toMatch(/is not judged: .*\(call-style-unread\)\. Nothing is claimed about it\./);
    const claimed = await runRead(args(join(DIR, "opaque-js"), { specs: [join(DIR, "notes.yaml")], claims: true }));
    expect(claimed.exitCode).toBe(2);
    const doc = JSON.parse(claimed.stdout) as { model: { abstain: { code: string } }; claims: { judged: boolean; claims: unknown[] }; findings: Array<{ kind: string; blame: string }> };
    expect(doc.model.abstain.code).toBe("call-style-unread");
    expect(doc.claims).toMatchObject({ judged: false, claims: [] });
    expect(doc.findings.map((finding) => `${finding.kind} ${finding.blame}`)).toEqual(["not-judged input"]);
  });

  it("exits 2 for a source that cannot be resolved and for usage it cannot run", async () => {
    const missing = await runRead(args(join(DIR, "no-such-sdk")));
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toMatch(/^lockstep read: /);
    expect((await runRead(args(join(DIR, "notes-js"), { claims: true }))).stderr).toMatch(/--claims needs a reference/);
    expect((await runRead(args(join(DIR, "notes-js"), { specs: ["a.yaml"], docs: "docs" }))).exitCode).toBe(2);
    expect((await runRead(args(join(DIR, "notes-js"), { kind: "app" }))).exitCode).toBe(2);
    expect((await runRead(args(join(DIR, "notes-js"), { deadline: "0" }))).exitCode).toBe(2);
  });

  it("writes the same JSON to --out, and prints the judgment in text without --json", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "lockstep-read-")), "read.json");
    scratch.push(join(out, ".."));
    const result = await runRead(args(join(DIR, "witnessed-js"), { specs: [join(DIR, "notes.yaml")], claims: true, out }));
    expect(readFileSync(out, "utf8")).toBe(result.stdout);
    expect(result.stderr).toContain(`wrote ${out}`);
    const text = await runRead(args(join(DIR, "witnessed-js"), { specs: [join(DIR, "notes.yaml")], claims: true, json: false }));
    expect(text.stdout).toMatch(/^witnessed-js \(sdk; js\), 1 file\(s\) read in \d+ ms\njudged: 6 of 7 sites read, 1 path literal with no request read\n/);
    expect(text.stdout).toContain("not confirmed absent: POST /notes/{id}/archive (witness)");
    expect(text.stdout).toMatch(/\[high\] missing-in-sdk: witnessed-js sends no request for GET \/tags/);
  });
});

describe("the read command module", () => {
  it("is one integrator row of the command table", () => {
    expect(findCommand("read")).toMatchObject({ name: "read", group: "integrator", summary: "Read the requests an SDK, CLI or MCP source sends" });
  });

  it("parses repeated --spec and --lang, and refuses two sources", () => {
    expect(parseReadArgs(["sdk", "--spec", "a.yaml", "--spec", "b.yaml", "--lang", "py", "--lang", "go", "--claims", "--kind", "cli", "--deadline", "30", "--json"])).toEqual({
      source: "sdk",
      specs: ["a.yaml", "b.yaml"],
      claims: true,
      languages: ["py", "go"],
      kind: "cli",
      deadline: "30",
      json: true,
    });
    expect(parseReadArgs(["a", "b"])).toEqual({ error: "one source at a time, got 2" });
    expect(parseReadArgs(["--spec"])).toEqual({ error: "--spec requires a value" });
  });

  it("runs from argv and returns the exit code", async () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const errors = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const code = await run({ command: "read", argv: [join(DIR, "notes-js"), "--spec", join(DIR, "notes.yaml"), "--claims", "--json"], stdout: process.stdout, stderr: process.stderr, runtime: createRuntimeContext() });
      expect(code).toBe(1);
      expect(JSON.parse(String(write.mock.calls.at(-1)![0])).schema).toBe("lockstep.read/v1");
    } finally {
      write.mockRestore();
      errors.mockRestore();
    }
  });

  it("fetches an npm: source through the runtime the CLI hands it, not through an ambient registry", async () => {
    const registry = await startRecordingServer();
    const cache = mkdtempSync(join(tmpdir(), "lockstep-read-runtime-"));
    scratch.push(cache);
    const tarball = tarGz([
      { name: "package/package.json", data: Buffer.from('{"name":"readpkg","version":"1.0.0","main":"index.js"}') },
      { name: "package/index.js", data: Buffer.from('export async function listItems() { return fetch("https://api.example.test/v1/items"); }\n') },
    ]);
    registry.load({
      steps: [
        { match: { path: "/readpkg" }, respond: [{ status: 200, body: { json: { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { dist: { tarball: `${registry.url}/readpkg/-/readpkg-1.0.0.tgz` } } } } } }] },
        { match: { path: "/readpkg/-/readpkg-1.0.0.tgz" }, respond: [{ status: 200, headers: { "content-type": "application/octet-stream" }, body: { base64: tarball.toString("base64") } }] },
      ],
    });
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const errors = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const runtime = createRuntimeContext({ cwd: cache, processEnv: { PATH: process.env.PATH, HOME: cache }, cacheDir: join(cache, "cache"), endpoints: { npm: registry.url } });
      const code = await run({ command: "read", argv: ["npm:readpkg", "--json"], stdout: process.stdout, stderr: process.stderr, runtime });
      const doc = JSON.parse(String(write.mock.calls.at(-1)![0])) as { model: { requests: Array<{ verb: string; pathTemplate: string }> } };
      expect(code).toBe(0);
      expect(doc.model.requests.map((request) => `${request.verb} ${request.pathTemplate}`)).toEqual(["GET /v1/items"]);
      expect(registry.exchanges().map((exchange) => exchange.request.path)).toEqual(["/readpkg", "/readpkg/-/readpkg-1.0.0.tgz"]);
    } finally {
      write.mockRestore();
      errors.mockRestore();
      await registry.close();
    }
  });
});
