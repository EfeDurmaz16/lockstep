// One test per finding of the adversarial review of adapt v2 (PR #96).
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { routesFromIr } from "../src/adapter.js";
import { configuredAuditSurfaceLag, loadAuditConfig } from "../src/audit.js";
import { adaptSurface, adaptTargets, type Installer, readLocalSurface, runAdapt } from "../src/adapt/command.js";
import { runRestore } from "../src/adapt/restore.js";
import { loadReviewedRegistry } from "../src/adapt/registry.js";
import { readPySurface } from "../src/adapt/read-py.js";
import { runTrust } from "../src/trust.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { mapSurface } from "../src/adapt/map.js";
import type { OperationMapping, SdkSurface } from "../src/adapt/types.js";
import { prepareSandbox, SANDBOX_MARKER, SandboxRefusedError, sealSandbox } from "../src/adapt/sandbox.js";
import { parseOpenApi } from "./helpers/compat.js";
import { startReferenceServer } from "../src/serve.js";

const FIX = resolve("test/fixtures/adapt-v2");
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}
function runProcess(command: string, args: string[]): Promise<{ stdout: string; stderr: string; status: number | null }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (status) => resolveRun({ stdout, stderr, status }));
  });
}
function loadOpenApi(path: string) {
  return parseOpenApi(path, readFileSync(path, "utf8"));
}
// The surface `adapt --from-dir` reads: the reader's model through the adapt view.
async function jsSurface(dir: string, pkg: string): Promise<SdkSurface> {
  const { surface } = await readLocalSurface(dir, { package: pkg, language: "ts" });
  return { ...surface, importPath: join(dir, "index.js") };
}
const CROSS_JS_SURFACE = await jsSurface(join(FIX, "cross-js"), "cross-js");
const NOTES_JS_SURFACE = await jsSurface(join(FIX, "notes-js"), "notes-sdk-js");

describe("--sandbox never deletes a folder lockstep did not write", () => {
  it("refuses a non-empty --sandbox before installing, and keeps its files", async () => {
    const project = tempDir("lockstep-adapt-sandbox-");
    const precious = join(project, "precious");
    mkdirSync(precious);
    writeFileSync(join(precious, "data.txt"), "keep\n");
    const result = await runAdapt({
      ir: loadOpenApi(join(FIX, "notes.yaml")),
      positionals: ["npm:lockstep-definitely-not-a-package-zz9"],
      projectRoot: project,
      sandbox: precious,
    });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/sandbox is not empty/);
    expect(readFileSync(join(precious, "data.txt"), "utf8")).toBe("keep\n");
  });

  it("replaces only what its own marker lists, and refuses a folder where the user added files", () => {
    const dir = join(tempDir("lockstep-adapt-sandbox-"), "box");
    prepareSandbox(dir, false);
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "package.json"), "{}\n");
    sealSandbox(dir);
    expect(JSON.parse(readFileSync(join(dir, SANDBOX_MARKER), "utf8")).entries.sort()).toEqual(["node_modules", "package.json"]);
    prepareSandbox(dir, false);
    expect(existsSync(join(dir, "node_modules"))).toBe(false);
    mkdirSync(join(dir, "node_modules"));
    sealSandbox(dir);
    writeFileSync(join(dir, "notes.md"), "mine\n");
    expect(() => prepareSandbox(dir, false)).toThrow(SandboxRefusedError);
    expect(existsSync(join(dir, "node_modules"))).toBe(true);
    expect(readFileSync(join(dir, "notes.md"), "utf8")).toBe("mine\n");
  });
});

describe("adapt exit codes", () => {
  const ir = loadOpenApi(join(FIX, "notes.yaml"));
  // Installs notes-js as the npm package, fails pip the way a broken wheel does.
  const install: Installer = (pkg, language, dir) => {
    if (language === "py") throw new Error("pip install failed: no matching wheel for this platform");
    cpSync(join(FIX, "notes-js"), join(dir, "node_modules", pkg), { recursive: true });
  };

  it("exits 1 when one requested SDK was adapted and another failed for a real reason", async () => {
    const result = await runAdapt({ ir, positionals: ["npm:notes-sdk-js", "pypi:notes-sdk-js"], projectRoot: tempDir("lockstep-adapt-exit-"), install });
    expect(result.runs.map((run) => run.surface.package)).toEqual(["notes-sdk-js"]);
    expect(result.stderr).toMatch(/pip install failed/);
    expect(result.exitCode).toBe(1);
  });

  it("exits 0 for a bare name that is only on one registry", async () => {
    const onlyNpm: Installer = (pkg, language, dir) => {
      if (language === "py") throw new Error("package is not on the registry. Use --from-dir with a local checkout.");
      install(pkg, language, dir);
    };
    const result = await runAdapt({ ir, positionals: ["notes-sdk-js"], projectRoot: tempDir("lockstep-adapt-exit-"), install: onlyNpm });
    expect(result.stdout).toMatch(/not on PyPI, skipped/);
    expect(result.exitCode).toBe(0);
  });
});

// jikanpy 4.3.2 (examples/jikan): anime() builds its URL in utils and sends through
// _get -> _request -> session.get(url). Nothing in that chain is a readable route, so v2
// called getAnime missing, picked AioJikan and wrote an adapter with no methods.
describe("an SDK the reader cannot see into is never reported as missing", () => {
  const ir = loadOpenApi(resolve("examples/jikan/openapi.yaml"));

  it("records a method that reaches a send through underscore helpers as unread, and maps it by name, low", async () => {
    const project = tempDir("lockstep-adapt-jikan-");
    const result = await runAdapt({ ir, positionals: ["jikanpy"], fromDir: join(FIX, "jikanpy", "jikanpy"), projectRoot: project });
    const run = result.runs[0]!;
    expect(run.surface.entry).toMatchObject({ kind: "class", exportName: "Jikan", keywords: { baseUrl: "selected_base" } });
    const row = run.mappings.find((mapping) => mapping.operationId === "getAnime")!;
    expect(row).toMatchObject({ target: "anime", evidence: "name", confidence: "low" });
    expect(row.reasons[0]).toMatch(/through Jikan\.anime -> Jikan\._get -> Jikan\._request/);
    expect(readFileSync(join(project, "adapters", "jikanpy_py.py"), "utf8")).toMatch(/def getAnime\(self, p_id[^\n]*\n[^\n]*\n\s+return self\._call\("anime", id=p_id\)/);
  });

  // Behavior changed on purpose (PR 4 S1, founder default D6): an SDK the reader does not judge is
  // "cannot judge", exit 2, where it was exit 1. The verdict is the reader's judgment of the package.
  it("says it could not read the SDK and exits 2 instead of listing operations as missing", async () => {
    const result = await runAdapt({ ir, positionals: ["jikanpy"], fromDir: join(FIX, "jikanpy", "jikanpy"), projectRoot: tempDir("lockstep-adapt-jikan-") });
    // The reader now reads 22 of the fixture's 34 request sites (the session.get chain through utils' URL
    // builders); that is still under the 0.8 bar, so the SDK stays unreadable and nothing is called missing.
    expect(result.runs[0]!.coverage.readable).toMatchObject({ routed: 22, verdict: "unreadable" });
    expect(result.runs[0]!.coverage.missing).toEqual([]);
    expect(result.stdout).not.toMatch(/missing from the SDK/);
    expect(result.stdout).toMatch(/0 of 1 operations mapped by route/);
    expect(result.stderr).toMatch(/could not read this SDK, not judged: .*\(call-style-unread\)/);
    expect(result.exitCode).toBe(2);
  });
});

// cross-js: the review's repro SDK. One shared word is not agreement, a name never speaks for a
// verb it contradicts, and a method that already serves one operation is not another's drift.
describe("mapping rules on cross-resource and name-only traps", () => {
  const ir = loadOpenApi(join(FIX, "cross.yaml"));
  const surface = CROSS_JS_SURFACE;
  const rows = mapSurface(ir, surface);
  const row = (id: string): OperationMapping => rows.find((mapping) => mapping.operationId === id)!;

  it("keeps emails.attachments.list below high for GET /emails although both say email", () => {
    expect(row("listEmails")).toMatchObject({ target: "emails.attachments.list", evidence: "route", confidence: "medium" });
    expect(row("listEmails").reasons.join(" ")).toMatch(/names attachment, which \/emails does not have/);
  });

  it("keeps emails.get below high for GET /emails/{id}/attachments", () => {
    expect(row("listAttachments")).toMatchObject({ target: "emails.get", evidence: "route", confidence: "medium" });
    expect(row("listAttachments").reasons.join(" ")).toMatch(/ends in attachments/);
  });

  it("reads this.call(\"GET\", id) through call(verb, id) as the route it sends", () => {
    expect(row("getOrder")).toMatchObject({ target: "orders.get", evidence: "route", confidence: "high" });
    expect(row("getOrder").call?.args).toEqual([{ kind: "pathParam", name: "id" }]);
    expect(surface.methods.some((method) => method.path === "orders.call")).toBe(false);
  });

  it("never lets a get method stand in for DELETE, by name or as drift", () => {
    expect(row("getInvoice")).toMatchObject({ target: "invoices.get", evidence: "name", confidence: "low" });
    for (const id of ["deleteInvoice", "deleteOrder"]) {
      expect(row(id)).toMatchObject({ target: "", evidence: "none" });
      expect(row(id).call).toBeUndefined();
      expect(row(id).drift).toBeUndefined();
    }
  });

  it("lets one unreadable method stand in for one operation only", () => {
    expect(row("voidInvoice")).toMatchObject({ target: "invoices.void", evidence: "name" });
    expect(row("voidInvoices")).toMatchObject({ target: "", evidence: "none" });
    expect(row("voidInvoices").reasons.join(" ")).toMatch(/already stands in for voidInvoice/);
  });

  it("does not call a method that serves another operation the drift of this one", () => {
    expect(row("listContactSegments")).toMatchObject({ target: "contacts.segments.list", confidence: "high" });
    expect(row("listSegmentContacts")).toMatchObject({ target: "", evidence: "none" });
    expect(row("listSegmentContacts").drift).toBeUndefined();
    expect(row("listSegmentContacts").call).toBeUndefined();
  });

  it("counts only route rows in the headline", async () => {
    const result = await runAdapt({ ir, positionals: [], fromDir: join(FIX, "cross-js"), projectRoot: tempDir("lockstep-adapt-cross-") });
    expect(result.stdout).toMatch(/: 4 of 11 operations mapped by route\n/);
    expect(result.stdout).toMatch(/by name\s+2 /);
  });
});

// The flat Python client was "7 of 7, all high", but login(username, password) was called as
// login(body): it sends form={...}, which the reader did not see as a body. Run every method.
describe("every generated method of the flat Python adapter runs", () => {
  it("calls each notes-py method with the SDK's own signature against the reference server", async () => {
    const project = tempDir("lockstep-adapt-notes-py-");
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    const result = await runAdapt({ ir, positionals: [], fromDir: join(FIX, "notes-py"), projectRoot: project });
    expect(result.runs[0]!.coverage.unplanned).toEqual([]);
    const server = await startReferenceServer(ir, 0);
    try {
      const script = [
        "import json, sys, urllib.error",
        "sys.path.insert(0, sys.argv[1]); sys.path.insert(0, sys.argv[2])",
        "from notes_py import NotesPyPublished",
        "client = NotesPyPublished(sys.argv[3], token=sys.argv[4])",
        "out = {}",
        "def run(name, call):",
        "    try:",
        "        value = call()",
        "        out[name] = 'ok'",
        "        return value",
        "    except urllib.error.HTTPError as error:",
        "        out[name] = 'http %d' % error.code",
        "    except Exception as error:",
        "        out[name] = '%s: %s' % (type(error).__name__, error)",
        // Every field is given: the fixture client sends null for one left out, which the spec does not allow and the stand-in refuses.
        "note = run('createNote', lambda: client.createNote(body={'title': 'from the adapter', 'body': 'text', 'tags': ['a']})) or {}",
        "note_id = str(note.get('id', 'missing'))",
        "run('listNotes', lambda: client.listNotes(query={'limit': 5}))",
        "run('getNote', lambda: client.getNote(note_id))",
        "run('updateNote', lambda: client.updateNote(note_id, body={'title': 'renamed', 'body': 'more text'}))",
        "run('uploadAttachment', lambda: client.uploadAttachment(note_id, body={'file': 'bytes'}))",
        "run('login', lambda: client.login_2(body={'username': 'u', 'password': 'p'}))",
        "run('deleteNote', lambda: client.deleteNote(note_id))",
        "print(json.dumps(out))",
      ].join("\n");
      // Not spawnSync: the reference server runs in this process and must keep answering.
      const run = await runProcess("python3", ["-I", "-c", script, join(project, "adapters"), join(FIX, "notes-py"), server.url, server.token]);
      expect(run.stderr).toBe("");
      const outcome = JSON.parse(run.stdout) as Record<string, string>;
      // The SDK may get an HTTP error back (the fixture does not encode multipart); it must never be called wrong.
      expect(Object.entries(outcome).filter(([, value]) => /Error|NotImplemented/.test(value))).toEqual([]);
      expect(outcome).toMatchObject({ createNote: "ok", getNote: "ok", updateNote: "ok", deleteNote: "ok", listNotes: "ok" });
      expect(outcome.login).toMatch(/^(ok|http \d+)$/);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe("reviewed mappings reach audit and trust", () => {
  it("binds a PyPI release adapt installed to its mapping instead of calling it a local artifact", () => {
    const project = tempDir("lockstep-adapt-pypi-lag-");
    const config = join(project, "lockstep.yaml");
    writeFileSync(config, "name: Notes\napi:\n  spec: ./notes.yaml\n");
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    const read = readPySurface(join(FIX, "notes-py"));
    const surface: SdkSurface = {
      language: "py", ecosystem: "pypi", package: "notes-client", version: "1.4.0", root: join(FIX, "notes-py"), importPath: read.module, pythonPath: read.pythonPath,
      entry: read.entry, methods: read.methods, extraction: { callSites: 0, unparsed: 0, ratio: 1 }, notes: [],
    };
    adaptSurface({ ir, projectRoot: project, configPath: config }, surface, true);
    const clients = loadAuditConfig(config).clients ?? [];
    expect(clients[0]!.provenance).toMatchObject({ ecosystem: "local", installedFrom: "pypi" });
    const [row] = configuredAuditSurfaceLag(ir, clients, loadReviewedRegistry(project));
    expect(row).toMatchObject({ package: "notes-client", language: "py", version: "1.4.0", covered: 7, total: 7 });
  });

  it("keeps the package copy's mappings when the project has its own registry", async () => {
    const project = tempDir("lockstep-adapt-merge-");
    await runAdapt({ ir: loadOpenApi(join(FIX, "notes.yaml")), positionals: [], fromDir: join(FIX, "notes-js"), projectRoot: project });
    expect(existsSync(join(project, ".lockstep", "registry.json"))).toBe(true);
    const jikan = loadOpenApi(resolve("examples/jikan/openapi.yaml"));
    const client = { id: "jikan-py", label: "jikanpy", language: "py" as const, path: "x.py", className: "X", kind: "published" as const, package: "jikanpy", version: "4.3.2" };
    const [row] = configuredAuditSurfaceLag(jikan, [client], loadReviewedRegistry(project));
    expect(row).toMatchObject({ package: "jikanpy", covered: 1, total: 1 });
  });

  it("lets trust without --registry see what adapt just wrote", async () => {
    const project = tempDir("lockstep-adapt-trust-");
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    await runAdapt({ ir, positionals: [], fromDir: join(FIX, "notes-js"), projectRoot: project });
    const runtime = createRuntimeContext({ cwd: project, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(project, "cache") });
    const server = await startReferenceServer(ir, 0);
    try {
      runtime.creds.add("LOCKSTEP_TOKEN", server.token, { from: "env" });
      const report = await runTrust({ spec: join(FIX, "notes.yaml"), baseUrl: server.url, cwd: project, projectRoot: project, credential: "LOCKSTEP_TOKEN" }, runtime);
      expect(report.verdict.cannotJudge).toBeUndefined();
      expect(report.surfaceLag.map((row) => row.package)).toContain("notes-sdk-js");
    } finally {
      await runtime.workspace.dispose();
      await server.close();
    }
  }, 60_000);
});

// Generator-built SDKs, the style most target customers ship. v2 found zero client methods on
// openai (Stainless) and @whop/sdk (Fern), npm and PyPI, and exited 2. The fixtures reproduce
// the shapes that broke it; the PR body has the same check on the published packages.
// PR 4 S1 (D6) made adapt exit 2 when the reader does not judge the package, and the S1 reader counted
// the Stainless transport's own this.request calls and Fern's core.fetcher calls as unread sites, so these
// two TypeScript fixtures exited 2. The TypeScript evaluator (S4a) reads those sites: both are judged again
// and exit 0, as before S1, with nothing called missing; the mappings are unchanged.
describe("generator-built SDKs", () => {
  const rowsOf = async (dir: string, spec: string) => {
    const result = await runAdapt({ ir: loadOpenApi(join(FIX, spec)), positionals: [], fromDir: join(FIX, dir), projectRoot: tempDir("lockstep-adapt-gen-") });
    const run = result.runs[0]!;
    const row = (id: string): OperationMapping => run.mappings.find((mapping) => mapping.operationId === id)!;
    return { result, run, row };
  };

  it("reads a Stainless TypeScript client: namespace-built fields, two classes named Completions, path`` tags", async () => {
    const { result, run, row } = await rowsOf("stainless-js", "stainless.yaml");
    expect(result.exitCode).toBe(0);
    expect(run.coverage).toMatchObject({ missing: [], judgment: { judged: true } });
    expect(run.surface.entry).toEqual({ kind: "class", exportName: "Acme", args: [{ kind: "options", keys: { token: "apiKey", baseUrl: "baseURL" } }] });
    expect(row("createCompletion")).toMatchObject({ target: "completions.create", confidence: "high" });
    expect(row("createChatCompletion")).toMatchObject({ target: "chat.completions.create", confidence: "high" });
    expect(row("createChatCompletion").call?.args).toEqual([{ kind: "body", renames: {} }]);
    expect(row("retrieveModel")).toMatchObject({ target: "models.retrieve", confidence: "high" });
    expect(row("retrieveModel").call?.args).toEqual([{ kind: "pathParam", name: "model" }]);
  });

  it("reads a Fern client: lazy getters, private __methods in __awaiter, and same-named classes kept apart", async () => {
    const { result, run, row } = await rowsOf("fern-js", "fern.yaml");
    expect(result.exitCode).toBe(0);
    expect(run.coverage).toMatchObject({ missing: [], judgment: { judged: true } });
    expect(run.surface.entry).toMatchObject({ kind: "class", exportName: "AcmeClient", args: [{ kind: "options", keys: { token: "token", baseUrl: "baseUrl" } }] });
    expect(row("listFees")).toMatchObject({ target: "fees.list", confidence: "high" });
    expect(row("listUserFees")).toMatchObject({ target: "users.fees.list", confidence: "high" });
    expect(row("getUser")).toMatchObject({ target: "users.retrieve", confidence: "high" });
    expect(row("getUser").call?.args).toEqual([{ kind: "object", fromPath: { id: "id" } }]);
  });

  it("reads a Stainless Python client: cached_property resources, overloads, keyword-only bodies", async () => {
    const { result, run, row } = await rowsOf("stainless-py/acme", "stainless.yaml");
    expect(result.exitCode).toBe(0);
    expect(run.surface.entry).toMatchObject({ kind: "class", exportName: "Acme", keywords: { token: "api_key", baseUrl: "base_url" } });
    expect(row("createCompletion")).toMatchObject({ target: "completions.create", confidence: "high" });
    expect(row("createChatCompletion")).toMatchObject({ target: "chat.completions.create", confidence: "high" });
    expect(row("createChatCompletion").call?.args.map((arg) => (arg.kind === "keyword" ? arg.name : arg.kind))).toEqual(["messages", "model", "stream", "temperature"]);
    expect(row("retrieveModel")).toMatchObject({ target: "models.retrieve", confidence: "high" });
  });

  it("falls back to declared names, low and labelled, when no client graph can be read", async () => {
    const { result, run, row } = await rowsOf("decl-only", "fern.yaml");
    expect(row("getUser")).toMatchObject({ target: "users.retrieve", evidence: "name", confidence: "low" });
    expect(run.surface.notes.join(" ")).toMatch(/matched by name only/);
    // D6: not judged is cannot judge, exit 2 (it was 1).
    expect(result.exitCode).toBe(2);
  });
});

// stripe on PyPI: adapt roots its surface at the client class it picks, and every method of that
// sub-graph read, so the old ratio said "read" and 538 operations were called missing. The reader
// weighs the whole package; the rest of it sends requests nobody read, so nothing is called missing.
describe("a surface rooted at a sub-client is judged by the package it sits in", () => {
  const ir = loadOpenApi(join(FIX, "notes.yaml"));
  const fromDir = resolve("test/fixtures/read/claims/sub-client-py/notes_sub");

  it("is not judged, exits 2 and calls 0 operations missing", async () => {
    const result = await runAdapt({ ir, positionals: ["notes-sub"], fromDir, language: "py", projectRoot: tempDir("lockstep-adapt-sub-") });
    const run = result.runs[0]!;
    expect(run.mappings.filter((mapping) => mapping.evidence === "route").map((mapping) => `${mapping.method} ${mapping.path} ${mapping.target}`)).toEqual(["GET /notes notes.list", "GET /notes/{id} notes.get"]);
    expect(run.coverage.judgment).toEqual({ judged: false, basis: "2 of 7 sites read, under the 0.8 bar; most unread calls go through _session.request (5)", code: "call-style-unread" });
    expect(run.coverage.missing).toEqual([]);
    expect(run.coverage.unproven.map((row) => row.operationId).sort()).toEqual(["createNote", "deleteNote", "login", "updateNote", "uploadAttachment"]);
    expect(result.stdout).not.toMatch(/missing from the SDK:/);
    expect(result.exitCode).toBe(2);
  });

  it("calls an operation missing only with a proof when the package is judged", async () => {
    const result = await runAdapt({ ir, positionals: [], fromDir: join(FIX, "notes-js"), projectRoot: tempDir("lockstep-adapt-notes-") });
    const coverage = result.runs[0]!.coverage;
    expect(coverage.judgment.judged).toBe(true);
    expect(coverage.missing.map((row) => row.operationId)).toEqual(["login", "uploadAttachment"]);
    // notes-js sends PUT /notes/{id} where the spec says PATCH: its path literal names the route, so that
    // is a verb disagreement to look at, never an absence.
    expect(coverage.unproven.map((row) => row.operationId)).toEqual(["updateNote"]);
    expect(result.exitCode).toBe(0);
  });
});

// The wire, not the mapping table: every generated resend npm adapter method is called against a
// local recorder, and the verb and path it sends must be the operation's. Then one SDK-renamed
// body field per reshaped operation must arrive under its wire name. Before, a body built by a
// helper (contact properties), an array body (batch) and nested keys (attachments[]) lost them.
describe("the resend npm adapter on the wire", () => {
  it("sends every mapped operation's verb and path, and renamed body fields under their wire names", async () => {
    const project = tempDir("lockstep-adapt-recorder-");
    writeFileSync(join(project, "package.json"), '{"type":"module"}\n');
    const ir = loadOpenApi(join(FIX, "resend-trimmed.yaml"));
    // resend imports postal-mime and standardwebhooks at load; neither is on the request path, so stubs do.
    cpSync(join(FIX, "resend-npm"), join(project, "sdk", "resend"), { recursive: true });
    for (const [name, source] of [["postal-mime", "export default class PostalMime {}\n"], ["standardwebhooks", "export class Webhook {}\n"]] as const) {
      mkdirSync(join(project, "node_modules", name), { recursive: true });
      writeFileSync(join(project, "node_modules", name, "package.json"), `{"name":"${name}","type":"module","main":"index.js"}\n`);
      writeFileSync(join(project, "node_modules", name, "index.js"), source);
    }
    const result = await runAdapt({ ir, positionals: [], fromDir: join(project, "sdk", "resend"), projectRoot: project });
    const run = result.runs[0]!;
    const seen: { method: string; path: string; body: unknown }[] = [];
    const server = createServer((request, response) => {
      let raw = "";
      request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
      request.on("end", () => {
        let body: unknown = raw;
        try {
          body = raw ? JSON.parse(raw) : undefined;
        } catch {
          // multipart and form bodies stay text
        }
        seen.push({ method: request.method ?? "", path: (request.url ?? "").split("?")[0]!, body });
        response.writeHead(200, { "content-type": "application/json" });
        response.end('{"object":"recorded","id":"rec","data":[]}');
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const adapter = (await import(join(project, "adapters", "resend_ts.ts"))) as Record<string, new (options: { baseUrl: string; token?: string }) => Record<string, (...args: unknown[]) => Promise<unknown>>>;
      const client = new adapter.ResendPublished!({ baseUrl, token: "re_test" });
      const routes = routesFromIr(ir);
      const ops = ir.resources.flatMap((resource) => resource.operations);
      const wrong: string[] = [];
      // Bodies the SDK walks before it sends: an empty object is not an array, and automations maps steps.
      const bodies: Record<string, unknown> = { "POST /emails/batch": [], "POST /automations": { name: "a", steps: [], connections: [] } };
      for (const row of run.mappings.filter((mapping) => mapping.target && mapping.call)) {
        const index = ops.findIndex((op) => op.id === row.operationId);
        const route = routes[index]!;
        const args: unknown[] = [...route.pathParams.map((name) => `ID_${name}`), ...(route.hasBody ? [bodies[`${row.method} ${row.path}`] ?? {}] : []), ...(route.hasQuery ? [{}] : [])];
        const before = seen.length;
        try {
          await client[route.directMethods!.ts]!(...args);
        } catch {
          // A thrown SDK validation still has to have sent nothing wrong; the check below counts requests.
        }
        const sent = seen.slice(before);
        const want = `${row.method} ${row.path.replace(/\{([^}]+)\}/g, (_, name: string) => `ID_${name}`)}`;
        if (!sent.some((request) => `${request.method} ${request.path}` === want)) wrong.push(`${row.operationId}: want ${want}, sent ${sent.map((request) => `${request.method} ${request.path}`).join(", ") || "nothing"}`);
      }
      expect(wrong).toEqual([]);

      const last = async (call: () => Promise<unknown>) => {
        const before = seen.length;
        await call().catch(() => undefined);
        return seen.slice(before).pop()?.body as Record<string, unknown> & Record<number, Record<string, unknown>>;
      };
      const email = { from: "a@a.test", to: "b@b.test", subject: "s", html: "<p>x</p>", reply_to: "r@r.test", attachments: [{ filename: "f.txt", content: "eA==", content_type: "text/plain" }] };
      const property = await last(() => client.contact_properties_create!({ key: "plan", type: "string", fallback_value: "free" }));
      expect(property).toMatchObject({ key: "plan", fallback_value: "free" });
      const sentEmail = await last(() => client.emails_send!(email));
      expect(sentEmail).toMatchObject({ reply_to: "r@r.test", attachments: [{ content_type: "text/plain" }] });
      const batch = await last(() => client.emails_send_batch!([email]));
      expect(batch[0]).toMatchObject({ reply_to: "r@r.test", attachments: [{ content_type: "text/plain" }] });
      // automations.create renames steps[].config through a lookup table the reader cannot follow: not promised, and said so.
      const automation = run.mappings.find((mapping) => mapping.operationId === "automations/create" || `${mapping.method} ${mapping.path}` === "POST /automations")!;
      expect(automation.confidence).toBe("medium");
      expect(automation.reasons.join(" ")).toMatch(/steps\.config \(renameFields\)/);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 120_000);
});

// The committed adapter imports the git-ignored install. A fresh checkout must get back exactly the
// reviewed version, not whatever re-running adapt would install, and a missing install must say so.
describe("adapt --restore and version pins", () => {
  const ir = loadOpenApi(join(FIX, "notes.yaml"));
  const calls: string[] = [];
  // Installs notes-js as the npm package at the version asked for: the fake registry.
  const registry: Installer = (spec, language, dir) => {
    calls.push(`${language} ${spec}`);
    const [, name, version] = /^(.+)@([^@]+)$/.exec(spec) ?? [, spec, "0.9.0"];
    const target = join(dir, "node_modules", name!);
    cpSync(join(FIX, "notes-js"), target, { recursive: true });
    writeFileSync(join(target, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
  };

  it("reads name@version and name==version as pins", () => {
    expect(adaptTargets(["resend@6.38.1"], {}).map((target) => `${target.ecosystem}:${target.package}@${target.version}`)).toEqual(["npm:resend@6.38.1", "pypi:resend@6.38.1"]);
    expect(adaptTargets(["npm:@acme/sdk@2.0.0", "pypi:resend==2.51.0"], {}).map((target) => `${target.package} ${target.version}`)).toEqual(["@acme/sdk 2.0.0", "resend 2.51.0"]);
    expect(adaptTargets(["@acme/sdk"], {})[0]!.version).toBeUndefined();
  });

  it("reinstalls the recorded version after the install folder is gone, and the adapter loads again", async () => {
    const project = tempDir("lockstep-adapt-restore-");
    writeFileSync(join(project, "package.json"), '{"type":"module"}\n');
    const config = join(project, "lockstep.yaml");
    writeFileSync(config, "name: Notes\napi:\n  spec: ./notes.yaml\n");
    const adapted = await runAdapt({ ir, positionals: ["npm:notes-sdk-js@1.4.2"], projectRoot: project, configPath: config, install: registry });
    expect(adapted.exitCode).toBe(0);
    expect(calls.pop()).toBe("ts notes-sdk-js@1.4.2");
    const client = (parseYaml(readFileSync(config, "utf8")) as { clients: { version: string; source: unknown }[] }).clients[0]!;
    expect(client).toMatchObject({ version: "1.4.2", source: { ecosystem: "npm", install: "./.lockstep/sdks/npm/notes-sdk-js" } });

    rmSync(join(project, ".lockstep", "sdks"), { recursive: true, force: true });
    const adapter = join(project, "adapters", "notes_sdk_js_ts.ts");
    await expect(import(`${adapter}?missing`)).rejects.toThrow(/lockstep adapt --restore/);

    const restored = runRestore({ configPath: config, install: registry });
    expect(restored.exitCode).toBe(0);
    expect(calls.pop()).toBe("ts notes-sdk-js@1.4.2");
    expect(restored.stdout).toMatch(/restored notes-sdk-js 1\.4\.2 \(npm\)/);
    const loaded = (await import(`${adapter}?restored`)) as Record<string, unknown>;
    expect(typeof loaded.NotesSdkJsPublished).toBe("function");
  });

  it("fails when the registry installs another version than lockstep.yaml records", () => {
    const project = tempDir("lockstep-adapt-restore-");
    const config = join(project, "lockstep.yaml");
    writeFileSync(config, "name: Notes\nclients:\n  - id: notes-ts\n    language: ts\n    package: notes-sdk-js\n    version: 1.4.2\n    source: { ecosystem: npm, install: ./.lockstep/sdks/npm/notes-sdk-js }\n");
    const drifted: Installer = (spec, language, dir) => registry(spec.replace(/@[^@]+$/, "@1.5.0"), language, dir);
    const result = runRestore({ configPath: config, install: drifted });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/installed 1\.5\.0, lockstep\.yaml records 1\.4\.2/);
  });
});

describe("lockstep.yaml edits", () => {
  it("keeps comments inside the clients block when adapt adds or replaces its entry", () => {
    const project = tempDir("lockstep-adapt-yaml-");
    const config = join(project, "lockstep.yaml");
    writeFileSync(config, [
      "name: Notes",
      "clients:",
      "  # pinned by security review, do not bump",
      "  - id: old-ts",
      "    language: ts",
      "    path: ./adapters/old.ts # hand written",
      "    className: Old",
      "    kind: published",
      "",
    ].join("\n"));
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    const surface = NOTES_JS_SURFACE;
    adaptSurface({ ir, projectRoot: project, configPath: config }, surface, true);
    adaptSurface({ ir, projectRoot: project, configPath: config }, surface, true);
    const text = readFileSync(config, "utf8");
    expect(text).toMatch(/# pinned by security review, do not bump/);
    expect(text).toMatch(/path: \.\/adapters\/old\.ts # hand written/);
    expect((parseYaml(text) as { clients: { id: string }[] }).clients.map((client) => client.id)).toEqual(["old-ts", "notes-sdk-js-ts"]);
  });
});

describe("resource words that split oddly", () => {
  it("reads OAuthGrants on /oauth/grants as agreeing, not as a stranger word auth", () => {
    const ir = loadOpenApi(join(FIX, "cross.yaml"));
    const op = ir.resources.flatMap((resource) => resource.operations).find((entry) => entry.id === "listEmails")!;
    const method = { path: "OAuthGrants.list", impl: "OAuthGrants.list", params: [], routes: [{ verb: "GET" as const, path: "/oauth/grants", shape: "GET /oauth/grants", file: "x.py", line: 1, binding: { holes: [] }, via: [] }], unread: [] };
    const surface: SdkSurface = { language: "py", ecosystem: "local", package: "x", root: ".", importPath: "x", entry: { kind: "module" }, methods: [method], extraction: { callSites: 1, unparsed: 0, ratio: 1 }, notes: [] };
    const spec = { ...ir, resources: [{ ...ir.resources[0]!, operations: [{ ...op, id: "listGrants", path: "/oauth/grants" }] }] };
    expect(mapSurface(spec, surface)[0]).toMatchObject({ target: "OAuthGrants.list", confidence: "high" });
  });
});

describe("namespaces that only group other resources", () => {
  // openai's admin and beta hold no method of their own: admin.organization.users.list sending GET
  // /organization/users names no other resource, and responses.create, not beta.responses.create, is the
  // method for POST /responses when both send it.
  const route = (verb: "GET" | "POST", path: string) => ({ verb, path, shape: `${verb} ${path}`, file: "x.ts", line: 1, binding: { holes: [] }, via: [] });
  const method = (path: string, verb: "GET" | "POST", url: string) => ({ path, impl: path, params: [], routes: [route(verb, url)], unread: [] });
  it("reads their words as no stranger, and prefers the method outside them on a tie", () => {
    const ir = loadOpenApi(join(FIX, "cross.yaml"));
    const op = ir.resources.flatMap((resource) => resource.operations).find((entry) => entry.id === "listEmails")!;
    const spec = { ...ir, resources: [{ ...ir.resources[0]!, operations: [
      { ...op, id: "listUsers", method: "get" as const, path: "/organization/users" },
      { ...op, id: "createResponse", method: "post" as const, path: "/responses" },
    ] }] };
    const surface: SdkSurface = {
      language: "ts", ecosystem: "local", package: "x", root: ".", importPath: "x", entry: { kind: "module" },
      methods: [method("admin.organization.users.list", "GET", "/organization/users"), method("beta.responses.create", "POST", "/responses"), method("responses.create", "POST", "/responses"), method("responses.retrieve", "GET", "/responses/{id}")],
      extraction: { callSites: 4, unparsed: 0, ratio: 1 }, notes: [],
    };
    const rows = mapSurface(spec, surface);
    expect(rows.find((row) => row.operationId === "listUsers")).toMatchObject({ target: "admin.organization.users.list", confidence: "high" });
    expect(rows.find((row) => row.operationId === "createResponse")).toMatchObject({ target: "responses.create", confidence: "high" });
  });
});
