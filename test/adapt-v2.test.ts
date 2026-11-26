import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { loadAuditConfig, runAudit } from "../src/audit.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { loadRegistry } from "../src/adapt.js";
import { adaptSurface, adaptTargets, AdaptUsageError, parseAdaptLanguage, readLocalSurface, runAdapt } from "../src/adapt/command.js";
import { adapterCapabilities, emitPythonAdapter, emitTypescriptAdapter } from "../src/adapt/emit.js";
import { mapSurface } from "../src/adapt/map.js";
import { readPySurface } from "../src/adapt/read-py.js";
import type { OperationMapping, SdkSurface } from "../src/adapt/types.js";
import { parseOpenApi } from "./helpers/compat.js";
import { startReferenceServer } from "../src/serve.js";

function loadOpenApi(path: string) {
  return parseOpenApi(path, readFileSync(path, "utf8"));
}

const FIX = resolve("test/fixtures/adapt-v2");
const RESEND_DIR = join(FIX, "resend-npm");
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

// The surface `adapt --from-dir` reads: the reader's model through the adapt view (the package's own
// type declarations decide which bundled methods are left out, as before).
async function jsSurface(dir: string, pkg: string): Promise<SdkSurface> {
  const { surface } = await readLocalSurface(dir, { package: pkg, language: "ts" });
  return { ...surface, importPath: join(dir, "index.js") };
}

function pySurface(dir: string, pkg: string): SdkSurface {
  const read = readPySurface(dir);
  return {
    language: "py",
    ecosystem: "local",
    package: pkg,
    root: dir,
    importPath: read.module,
    pythonPath: read.pythonPath,
    entry: read.entry,
    methods: read.methods,
    extraction: { callSites: read.extraction.callSites.length, unparsed: read.extraction.unparsed.length, ratio: read.extraction.confidence.ratio },
    notes: read.notes,
  };
}

function byRoute(rows: OperationMapping[], route: string): OperationMapping {
  const found = rows.find((row) => `${row.method} ${row.path}` === route);
  if (!found) throw new Error(`no row for ${route}`);
  return found;
}

const RESEND_SURFACE = await jsSurface(RESEND_DIR, "resend");
const NOTES_JS_SURFACE = await jsSurface(join(FIX, "notes-js"), "notes-sdk-js");
const MISC_JS_SURFACE = await jsSurface(join(FIX, "misc-js"), "misc");

// Resend npm 6.38.1, the SDK both 2026-11-17 audits graded. v1 adapt called 35 present
// operations missing and pointed 20 high-confidence rows at another resource.
describe("adapt v2 on resend npm 6.38.1", () => {
  const ir = loadOpenApi(join(FIX, "resend-trimmed.yaml"));
  const surface = RESEND_SURFACE;
  const rows = mapSurface(ir, surface);
  const truth = JSON.parse(readFileSync(resolve("experiments/adapt-v2/resend-npm-6.38.1.truth.json"), "utf8")) as {
    methods: Record<string, [string, string][]>;
    hand: { method: string; request: [string, string] }[];
  };
  const sends = (method: string, verb: string, path: string): boolean => {
    const want = path.split("/").filter(Boolean);
    const requests = [...(truth.methods[method] ?? []), ...truth.hand.filter((row) => row.method === method).map((row) => row.request)];
    return requests.some(([sentVerb, url]) => {
      const got = url.split("?")[0]!.split("/").filter(Boolean);
      return sentVerb === verb && got.length === want.length && want.every((segment, index) => segment.startsWith("{") || segment === got[index]);
    });
  };

  it("calls nothing missing that the SDK sends on the wire", () => {
    const falseMissing = rows.filter((row) => row.evidence === "none").filter((row) => Object.keys(truth.methods).some((method) => sends(method, row.method, row.path)));
    expect(falseMissing.map((row) => row.operationId)).toEqual([]);
    expect(rows.filter((row) => row.evidence === "none").map((row) => `${row.method} ${row.path}`)).toEqual([
      "GET /audiences",
      "POST /audiences",
      "GET /audiences/{id}",
      "DELETE /audiences/{id}",
    ]);
  });

  it("points no high-confidence row at a method that sends another route", () => {
    const high = rows.filter((row) => row.confidence === "high" && row.evidence === "route");
    // 138 route rows; three are medium because part of their body goes through code the reader does
    // not follow (automations steps[].config on create and on update, the contact import form data), so
    // not every field is promised. update maps payload.steps through parseStepConfig as create does.
    expect(high.length).toBe(135);
    expect(rows.filter((row) => row.confidence === "medium").map((row) => `${row.method} ${row.path}`).sort()).toEqual(["PATCH /automations/{automation_id}", "POST /automations", "POST /contacts/imports"]);
    expect(high.filter((row) => !sends(row.target, row.method, row.path)).map((row) => `${row.method} ${row.path} -> ${row.target}`)).toEqual([]);
  });

  // The wrong pairs the audits quote, each one a name match on a shared word.
  it.each([
    ["GET /automations", "automations.list"],
    ["POST /broadcasts/{id}/duplicate", "broadcasts.duplicate"],
    ["GET /contacts", "contacts.list"],
    ["POST /emails/{email_id}/cancel", "emails.cancel"],
    ["POST /templates/{id}/duplicate", "templates.duplicate"],
    ["GET /emails", "emails.list"],
    ["POST /broadcasts/{id}/cancel", "broadcasts.cancel"],
    ["POST /suppressions/batch/remove", "suppressions.batch.remove"],
    ["GET /contacts/{contact_id}/topics", "contacts.topics.list"],
    ["POST /broadcasts/{id}/send", "broadcasts.send"],
    ["POST /emails/batch", "batch.create"],
  ])("maps %s to %s by the route it sends", (route, target) => {
    const row = byRoute(rows, route);
    expect(row.target).toBe(target);
    expect(row.evidence).toBe("route");
  });

  it("reads the routes v1 missed: path helpers, inbox paths and delegating methods", () => {
    expect(byRoute(rows, "GET /api-keys").target).toBe("apiKeys.list");
    expect(byRoute(rows, "GET /inboxes/{inbox_id}/drafts").target).toBe("inboxes.drafts.list");
    // emails.send only calls this.create; it is a second name for the same route.
    expect(byRoute(rows, "POST /emails").alternatives).toContain("emails.send");
  });

  it("never marks the audiences alias high, and says it sends /segments", () => {
    const missing = byRoute(rows, "GET /audiences");
    expect(missing.drift).toEqual({ target: "audiences.list", sends: "GET /segments", site: expect.stringMatching(/^dist\/index\.mjs:\d+$/) });
    const segments = byRoute(rows, "GET /segments");
    expect(segments.target).toBe("segments.list");
    expect(segments.alternatives).toContain("audiences.list");
    expect(rows.some((row) => row.target.startsWith("audiences.") && row.confidence === "high")).toBe(false);
  });

  it("leaves bundled helpers that are not in the declarations out of the targets", () => {
    expect(byRoute(rows, "POST /templates").target).toBe("templates.create");
    expect(rows.some((row) => row.target.includes("performCreate"))).toBe(false);
  });

  it("plans calls in the SDK's own argument shapes", () => {
    expect(byRoute(rows, "POST /emails").call?.args).toEqual([
      { kind: "body", renames: { attachments: ["attachments", { content_type: "contentType", content_id: "contentId" }], reply_to: "replyTo", scheduled_at: "scheduledAt", topic_id: "topicId" } },
    ]);
    expect(byRoute(rows, "GET /automations/{automation_id}/runs/{run_id}").call?.args).toEqual([{ kind: "object", fromPath: { automationId: "automation_id", runId: "run_id" } }]);
    expect(byRoute(rows, "PATCH /contacts/{id}").call?.args).toEqual([{ kind: "object", fromPath: { id: "id" }, merge: "body", renames: { first_name: "firstName", last_name: "lastName" } }]);
    expect(byRoute(rows, "GET /api-keys").call?.args).toEqual([{ kind: "query" }]);
    expect(byRoute(rows, "GET /emails/{email_id}").call?.args).toEqual([{ kind: "pathParam", name: "email_id" }]);
  });

  it("writes what the adapter promises into the adapter as data: capabilities", () => {
    // Three bodies go through code the reader could not follow (renameFields, the form data), so the bodies are not complete.
    const opaque = rows.filter((row) => row.reasons.some((reason) => reason.startsWith("body keys sent as given"))).map((row) => row.operationId).sort();
    expect(opaque).toEqual(["automations/create", "automations/update", "contacts/create-import"]);
    const capabilities = adapterCapabilities(ir, surface, rows);
    expect(capabilities).toEqual({ pager: "first-page", responseMap: "unknown", bodyComplete: false });
    // A drifting call (audiences.create sends POST /segments for POST /audiences) is not a complete body either.
    expect(rows.filter((row) => !row.target && row.drift).map((row) => row.operationId)).toContain("audiences/create");
    const settled = rows.filter((row) => !opaque.includes(row.operationId) && row.target);
    expect(adapterCapabilities(ir, surface, settled).bodyComplete).toBe(true);
    // A row mapped by name has no read body at all: never complete.
    const byName = settled.map((row) => (row.operationId === "emails/send" ? { ...row, evidence: "name" as const } : row));
    expect(adapterCapabilities(ir, surface, byName).bodyComplete).toBe(false);
    expect(emitTypescriptAdapter(ir, surface, rows, "./sdk.js")).toContain(`export const capabilities = ${JSON.stringify(capabilities)} as const;`);
    expect(emitPythonAdapter(ir, { ...surface, language: "py", importPath: "resend" }, rows)).toContain('capabilities = {"pager": "first-page", "responseMap": "unknown", "bodyComplete": False}');
  });
});

describe("adapt v2 on SDK shapes v1 refused", () => {
  it("accepts a plain JavaScript SDK and reports PUT where the spec says PATCH", () => {
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    const rows = mapSurface(ir, NOTES_JS_SURFACE);
    expect(rows.filter((row) => row.evidence === "route").map((row) => `${row.operationId}=${row.target}`)).toEqual([
      "listNotes=listNotes",
      "createNote=createNote",
      "getNote=getNote",
      "deleteNote=removeNote",
    ]);
    expect(byRoute(rows, "PATCH /notes/{id}").drift).toMatchObject({ target: "updateNote", sends: "PUT /notes/{id}" });
  });

  it("maps a flat Python client 7 of 7 and calls it with its own keyword names", () => {
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    const rows = mapSurface(ir, pySurface(join(FIX, "notes-py"), "notes-client"));
    expect(rows.map((row) => `${row.operationId}=${row.target}:${row.confidence}`).sort()).toEqual([
      "listNotes=list_notes:high",
      "createNote=create_note:high",
      "getNote=get_note:high",
      "updateNote=update_note:high",
      "deleteNote=delete_note:high",
      "uploadAttachment=upload_attachment:high",
      "login=login:high",
    ].sort());
    expect(byRoute(rows, "POST /notes").call?.args).toEqual([
      { kind: "keyword", name: "title", value: { kind: "bodyField", field: "title" } },
      { kind: "keyword", name: "body", value: { kind: "bodyField", field: "body" } },
      { kind: "keyword", name: "tags", value: { kind: "bodyField", field: "tags" } },
    ]);
    expect(byRoute(rows, "GET /notes").call?.args).toEqual([
      { kind: "keyword", name: "limit", value: { kind: "queryField", field: "limit" } },
      { kind: "keyword", name: "tag", value: { kind: "queryField", field: "tag" } },
    ]);
  });

  it("reads a module-configured Python SDK with classmethod resources (resend PyPI shape)", () => {
    const surface = pySurface(join(FIX, "py-module", "mailish"), "mailish");
    expect(surface.entry).toEqual({ kind: "module", tokenAttr: "api_key", baseUrlAttr: "api_url" });
    const rows = mapSurface(loadOpenApi(join(FIX, "mailish.yaml")), surface);
    expect(rows.map((row) => `${row.operationId}=${row.target}:${row.confidence}`).slice(0, 3)).toEqual(["sendEmail=Emails.send:high", "getEmail=Emails.get:high", "updateEmail=Emails.update:high"]);
    expect(byRoute(rows, "PATCH /emails/{email_id}").call?.args).toEqual([{ kind: "object", fromPath: { id: "email_id" }, merge: "body" }]);
  });

  // resend PyPI 2.51.0: Automations.Runs is a nested class, InboxThreads.Emails shadows the
  // top-level Emails by short name, and inbox routes take their prefix from inbox_path() in
  // another file. Before, all three dropped out and adapt called 39 present operations missing.
  it("reaches nested resource classes, keeps same-named classes apart and follows a path helper in another file", () => {
    const rows = mapSurface(loadOpenApi(join(FIX, "mailish.yaml")), pySurface(join(FIX, "py-module", "mailish"), "mailish"));
    expect(rows.map((row) => `${row.operationId}=${row.target}:${row.confidence}`).sort()).toEqual([
      "getEmail=Emails.get:high",
      "listRuns=Automations.Runs.list:high",
      // Exported as InboxThreadEmails and reachable as InboxThreads.Emails: one method, not a tie.
      "listThreadEmails=InboxThreadEmails.list:high",
      "sendEmail=Emails.send:high",
      "updateEmail=Emails.update:high",
    ]);
    expect(byRoute(rows, "GET /inboxes/{inbox_id}/threads/{thread_id}/emails").call?.args).toEqual([
      { kind: "pathParam", name: "inbox_id" },
      { kind: "pathParam", name: "thread_id" },
    ]);
  });
});

describe("adapt v2 confidence rules", () => {
  const ir = loadOpenApi(join(FIX, "misc.yaml"));
  const rows = mapSurface(ir, MISC_JS_SURFACE);

  it("keeps a route match whose resource words disagree with the path below high", () => {
    const row = byRoute(rows, "GET /gadgets");
    expect(row).toMatchObject({ target: "widgets.fetchAll", evidence: "route", confidence: "medium" });
    expect(row.reasons.join(" ")).toMatch(/resource words disagree/);
  });

  it("labels a name-only mapping low, and only for a method whose route could not be read", () => {
    expect(byRoute(rows, "POST /widgets/{id}/archive")).toMatchObject({ target: "widgets.archive", evidence: "name", confidence: "low" });
  });

  it("never maps a method by name to a route it is known not to send", () => {
    const row = byRoute(rows, "GET /widgets/{id}");
    expect(row.evidence).toBe("none");
    expect(row.target).toBe("");
    expect(byRoute(rows, "GET /reports/{id}").target).toBe("reports.getWidget");
  });
});

describe("adapt v2 targets", () => {
  it("adapts npm and PyPI in one run for a bare name, and one registry for a prefixed or scoped name", () => {
    expect(adaptTargets(["resend"], {}).map((target) => `${target.ecosystem}:${target.package}`)).toEqual(["npm:resend", "pypi:resend"]);
    expect(adaptTargets(["npm:resend", "pypi:resend"], {}).map((target) => target.language)).toEqual(["ts", "py"]);
    expect(adaptTargets(["@acme/sdk"], {}).map((target) => target.ecosystem)).toEqual(["npm"]);
    expect(adaptTargets(["resend"], { language: "py" }).map((target) => target.ecosystem)).toEqual(["pypi"]);
  });

  it("rejects a language adapt cannot read instead of installing from the wrong registry", async () => {
    expect(() => parseAdaptLanguage("go")).toThrow(AdaptUsageError);
    const result = await runAdapt({ ir: loadOpenApi(join(FIX, "notes.yaml")), positionals: ["resend"], language: "go", projectRoot: tempDir("lockstep-adapt-go-") });
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/--language go/);
  });
});

describe("adapt v2 writes into the project", () => {
  it("writes the registry and report under .lockstep, keeps installs out of git, and adds the clients entry once", () => {
    const project = tempDir("lockstep-adapt-project-");
    const config = join(project, "lockstep.yaml");
    writeFileSync(config, "# keep me\nname: Notes\napi:\n  spec: ./notes.yaml\n");
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    const surface = pySurface(join(FIX, "notes-py"), "notes-client");
    const args = { ir, projectRoot: project, configPath: config };
    adaptSurface(args, surface, true);
    adaptSurface(args, surface, true);
    const registry = loadRegistry(join(project, ".lockstep", "registry.json"));
    expect(Object.keys(registry.packages)).toEqual(["py:notes-client@unversioned"]);
    expect(readFileSync(join(project, ".lockstep", ".gitignore"), "utf8")).toBe("sdks/\n");
    expect(existsSync(join(project, ".lockstep", "adapt", "notes-client-py.md"))).toBe(true);
    const text = readFileSync(config, "utf8");
    expect(text.startsWith("# keep me\n")).toBe(true);
    const clients = (parseYaml(text) as { clients: { id: string; path: string; provenance: { artifact: string } }[] }).clients;
    expect(clients.map((client) => client.id)).toEqual(["notes-client-py"]);
    expect(clients[0]!.path).toBe("./adapters/notes_client_py.py");
    expect(existsSync(resolve(project, clients[0]!.provenance.artifact, "notes_client.py"))).toBe(true);
  });
});

// The done bar: adapters written by adapt run under audit against the Harbor reference server
// with no edits, and find what the hand-written Harbor config finds.
describe("adapt v2 adapters run with zero hand edits", () => {
  it("audits Harbor's published TypeScript and Python clients through generated adapters", async () => {
    const project = tempDir("lockstep-adapt-harbor-");
    cpSync(resolve("examples/harbor/openapi.yaml"), join(project, "openapi.yaml"));
    cpSync(resolve("examples/harbor/scenarios/harbor.yaml"), join(project, "scenarios.yaml"));
    cpSync(resolve("examples/harbor/clients"), join(project, "clients"), { recursive: true });
    writeFileSync(join(project, "lockstep.yaml"), "name: Harbor\nmode: live\napi:\n  spec: ./openapi.yaml\nscenarios: ./scenarios.yaml\n");
    const ir = loadOpenApi(join(project, "openapi.yaml"));
    for (const dir of ["typescript", "python"]) {
      const result = await runAdapt({ ir, positionals: ["harbor"], fromDir: join(project, "clients", dir), projectRoot: project, configPath: join(project, "lockstep.yaml") });
      expect(result.exitCode).toBe(0);
    }
    const server = await startReferenceServer(ir, 0);
    const runtime = createRuntimeContext({ cwd: project, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(project, "cache") });
    try {
      const adapted = await runAudit(loadAuditConfig(join(project, "lockstep.yaml")), { baseUrl: server.url, token: server.token }, runtime);
      const handWritten = await runAudit(loadAuditConfig(resolve("examples/harbor/lockstep.yaml")), { baseUrl: server.url, token: server.token }, runtime);
      // The adapters adapt wrote load and run, and the audit fails on the same causes as with the hand-written config.
      expect(adapted.clients.map((client) => [client.language, client.loaded]).sort()).toEqual([["py", true], ["ts", true]]);
      expect(adapted.verdict.result).not.toBe("cannot-judge");
      const causes = (run: typeof adapted) => run.verdict.findings.filter((finding) => run.verdict.gating.includes(finding.fingerprint)).map((finding) => `${finding.code} ${finding.blame} ${finding.operationKey ?? ""}`).sort();
      expect(causes(adapted)).toEqual(causes(handWritten));
    } finally {
      await runtime.workspace.dispose();
      await server.close();
    }
  }, 240_000);

  // published-sdk-audit C4: the v1 draft never built the client and returned resend's
  // { data, error } as if it were the body. envelope-js is a resend-shaped SDK that never throws.
  it("builds the client, returns data from a { data, error } envelope and throws with the status on error", async () => {
    const project = tempDir("lockstep-adapt-envelope-");
    writeFileSync(join(project, "package.json"), '{"type":"module"}\n');
    const ir = loadOpenApi(join(FIX, "notes.yaml"));
    const result = await runAdapt({ ir, positionals: [], fromDir: join(FIX, "envelope-js"), projectRoot: project });
    expect(result.exitCode).toBe(0);
    const server = await startReferenceServer(ir, 0);
    try {
      const adapter = (await import(join(project, "adapters", "notes_envelope_ts.ts"))) as Record<string, new (options: { baseUrl: string; token?: string }) => Record<string, (...args: unknown[]) => Promise<unknown>>>;
      const client = new adapter.NotesEnvelopePublished!({ baseUrl: server.url, token: server.token });
      expect(await client.createNote!({ title: "from the adapter" })).toMatchObject({ title: "from the adapter" });
      const listed = await client.listNotes!();
      expect(Array.isArray(listed)).toBe(true);
      await expect(client.getNote!("no-such-note")).rejects.toMatchObject({ status: 404 });
      const wrongKey = new adapter.NotesEnvelopePublished!({ baseUrl: server.url, token: "wrong" });
      await expect(wrongKey.listNotes!()).rejects.toMatchObject({ status: 401 });
    } finally {
      await server.close();
    }
  }, 60_000);

  it("writes a TypeScript adapter that type-checks under strict", () => {
    const project = tempDir("lockstep-adapt-strict-");
    const ir = loadOpenApi(join(FIX, "resend-trimmed.yaml"));
    const surface = { ...RESEND_SURFACE, importPath: join(RESEND_DIR, "dist", "index.mjs") };
    const { wrote } = adaptSurface({ ir, projectRoot: project }, surface, true);
    const adapter = wrote[0]!;
    writeFileSync(join(project, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "ES2022", moduleResolution: "bundler", skipLibCheck: true }, files: [adapter] }));
    const tsc = spawnSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "-p", join(project, "tsconfig.json")], { encoding: "utf8" });
    expect(`${tsc.stdout}${tsc.stderr}`).toBe("");
    expect(tsc.status).toBe(0);
  }, 60_000);
});
