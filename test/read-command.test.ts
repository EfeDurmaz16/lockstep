// `lockstep read`, in process through the command module: the lockstep.read/v1 JSON shape bench
// parses, and exit 0 (read, no high or medium finding), 1 (such a finding) and 2 (not judged, or the
// source cannot be resolved, or a usage error).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { findCommand } from "../src/commands/registry.js";
import { parseReadArgs, READ_VALUE_FLAGS, run, runRead, type ReadArgs } from "../src/commands/read.js";
import { createRuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer } from "../src/wirekit/index.js";
import { typedClaimsFleetFixtures } from "./helpers/read.js";
import { tarGz } from "./helpers/runtime-archives.js";

// The claims fleet fixtures with notes-js and witnessed-js keeping a typed transport (axios.create()): an untyped
// `this.http.get("/notes")` only names its verb, so those two SDKs as committed are not judged.
const TYPED = typedClaimsFleetFixtures();
const DIR = TYPED.dir;
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  TYPED.remove();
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

describe("lockstep read --sibling", () => {
  const DELEGATE = resolve("test/fixtures/read/delegate");

  it("reads each sibling as an SDK first and prints what the source sends through it, in text and in JSON", async () => {
    const json = await runRead(args(join(DELEGATE, "mercury-cli"), { kind: "cli", siblings: [join(DELEGATE, "mercury-go")] }));
    const doc = JSON.parse(json.stdout) as { model: { kind: string; producers: string[]; methods: Array<{ callPath: string }> } };
    expect(Object.keys(doc)).toEqual(["schema", "model"]);
    expect(doc.model.kind).toBe("cli");
    expect(doc.model.producers).toContain("delegate");
    expect(doc.model.methods.map((method) => method.callPath)).toEqual(expect.arrayContaining(["mercury accounts list", "mercury accounts get", "mercury cards get"]));
    const text = await runRead(args(join(DELEGATE, "mercury-cli"), { kind: "cli", siblings: [join(DELEGATE, "mercury-go")], json: false }));
    expect(text.stdout).toMatch(/^GET\s+\/account\/\{accountID\}\s+literal\/literal\s+pkg\/cmd\/account\.go:43 handleAccountsGet$/m);
    expect(text.stdout).toContain("note: delegates to github.com/MercuryTechnologies/mercury-go; 1 call(s) on it unresolved");
    // Without the sibling the same CLI sends nothing it can name: delegation needs the SDK's model. Its calls on
    // the company's own SDK are unread sites, so nothing is judged or proven absent from what was not read.
    const alone = JSON.parse((await runRead(args(join(DELEGATE, "mercury-cli"), { kind: "cli" }))).stdout) as { model: { requests: unknown[]; unread: Array<{ callee: string; reason: string }>; abstain?: unknown; notes: string[] } };
    expect(alone.model.requests).toEqual([]);
    expect(alone.model.unread.map((site) => `${site.reason} ${site.callee}`)).toEqual(["unresolved-callee client.Accounts.List", "unresolved-callee client.Accounts.Get", "unresolved-callee client.Cards.Get"]);
    expect(alone.model.abstain).toBeDefined();
    expect(alone.model.notes).toContain("calls github.com/MercuryTechnologies/mercury-go, the company's own SDK, 3 time(s); it was not read, so those calls are unread sites (pass --sibling to read through it)");
  });

  it("refuses a sibling for an SDK read, and exits 2 for a sibling that cannot be resolved", async () => {
    const sdk = await runRead(args(join(DELEGATE, "mercury-cli"), { siblings: [join(DELEGATE, "mercury-go")] }));
    expect(sdk.exitCode).toBe(2);
    expect(sdk.stderr).toMatch(/--sibling needs --kind cli or --kind mcp/);
    const missing = await runRead(args(join(DELEGATE, "mercury-cli"), { kind: "cli", siblings: [join(DELEGATE, "no-such-sdk")] }));
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toMatch(/^lockstep read: /);
  });
});

describe("lockstep read, TEMPORARY build levers", () => {
  // --syntax-frontend and --legacy exist while landing B moves Java, PHP, Ruby and C# onto tree-sitter; they go
  // when src/lang.ts gives those languages the frontend.
  const sdk = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-read-lever-"));
    scratch.push(dir);
    for (const [rel, text] of Object.entries(files)) writeFileSync(join(dir, rel), text);
    return dir;
  };
  const JAVA = sdk({
    "Emails.java": 'public class Emails {\n  private final Client client;\n  public Response get(String id) {\n    return client.send("GET", "/emails/" + id);\n  }\n}\n',
  });
  const GO = sdk({
    "go.mod": "module example.test/emails\n\ngo 1.22\n",
    "emails.go": 'package emails\n\nimport "net/http"\n\nfunc Get(id string) (*http.Request, error) {\n\treturn http.NewRequest(http.MethodGet, "https://api.example.test/emails/"+id, nil)\n}\n',
  });
  const producers = async (source: string, extra: Partial<ReadArgs>): Promise<string[]> => {
    const result = await runRead(args(source, extra));
    return (JSON.parse(result.stdout) as { model: { producers: string[] } }).model.producers;
  };

  it("--syntax-frontend reads a language with its tree-sitter frontend and the old extractors off for it", async () => {
    expect(await producers(JAVA, {})).toEqual(["legacy-extractor"]);
    expect(await producers(JAVA, { syntaxFrontends: ["java"] })).toEqual(["evaluator"]);
    const result = await runRead(args(JAVA, { syntaxFrontends: ["java"] }));
    const doc = JSON.parse(result.stdout) as { model: { unread: Array<{ callee: string; reason: string }> } };
    // The bare field `client` reads as self.client: the tree-sitter frontend, not the old extractor, saw the call.
    expect(doc.model.unread.map((site) => `${site.callee} ${site.reason}`)).toEqual(["self.client.send unresolved-callee"]);
  });

  it("--lang cs with --syntax-frontend csharp reads and judges a C# source", async () => {
    const CS = sdk({ "Client.cs": "using System.Net.Http;\nnamespace Acme {\n  public class Client {\n    private readonly HttpClient _http;\n    public Task<HttpResponseMessage> A(string id) => _http.GetAsync(\"/v1/a/\" + id);\n  }\n}\n" });
    const result = await runRead(args(CS, { languages: ["cs"], syntaxFrontends: ["csharp"] }));
    const doc = JSON.parse(result.stdout) as { model: { languages: string[]; requests: Array<{ shape: string }>; abstain?: unknown } };
    expect(doc.model.languages).toEqual(["csharp"]);
    expect(doc.model.requests.map((request) => request.shape)).toEqual(["GET /v1/a/{}"]);
    expect(doc.model.abstain).toBeUndefined();
  });

  it("--legacy off turns the old extractors off for a language that has a syntax frontend; dual keeps both", async () => {
    expect(await producers(GO, {})).toEqual(expect.arrayContaining(["evaluator", "legacy-extractor"]));
    expect(await producers(GO, { legacy: "dual" })).toEqual(expect.arrayContaining(["evaluator", "legacy-extractor"]));
    expect(await producers(GO, { legacy: "off" })).toEqual(["evaluator"]);
  });

  it("parses both flags from argv and refuses a value it does not know", async () => {
    expect(parseReadArgs(["sdk", "--syntax-frontend", "java", "--syntax-frontend", "csharp", "--legacy", "off"])).toEqual({ source: "sdk", specs: [], claims: false, json: false, syntaxFrontends: ["java", "csharp"], legacy: "off" });
    expect(parseReadArgs(["sdk", "--legacy"])).toEqual({ error: "--legacy requires a value" });
    const kotlin = await runRead(args(JAVA, { syntaxFrontends: ["kotlin"] }));
    expect(kotlin.exitCode).toBe(2);
    expect(kotlin.stderr).toMatch(/^lockstep read: --syntax-frontend kotlin: expected one of python, go, java, php, ruby, csharp\n/);
    const legacy = await runRead(args(JAVA, { legacy: "maybe" }));
    expect(legacy.exitCode).toBe(2);
    expect(legacy.stderr).toMatch(/^lockstep read: --legacy maybe: expected off or dual\n/);
  });

  it("marks both flags TEMPORARY in the command table and in help", async () => {
    const flags = findCommand("read")!.flags as ReadonlyArray<{ name: string; summary?: string }>;
    for (const name of ["--syntax-frontend", "--legacy"]) expect(flags.find((flag) => flag.name === name)?.summary).toMatch(/^TEMPORARY build lever: /);
    const { formatHelp } = await import("../src/help.js");
    expect(formatHelp("read")).toMatch(/TEMPORARY build levers[^]*--syntax-frontend <lang>[^]*--legacy off\|dual/);
  });
});

describe("the read command module", () => {
  it("is one integrator row of the command table", () => {
    expect(findCommand("read")).toMatchObject({ name: "read", group: "integrator", summary: "Read the requests an SDK, CLI or MCP source sends" });
  });

  it("lists in its row every flag the parser takes a value for, so the command table never refuses one (--sibling)", () => {
    const flags = findCommand("read")!.flags;
    expect(Array.isArray(flags)).toBe(true);
    const values = (flags as Array<{ name: string; kind: string }>).filter((spec) => spec.kind === "value").map((spec) => spec.name).sort();
    expect(values).toEqual([...READ_VALUE_FLAGS].sort());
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
    expect(parseReadArgs(["cli", "--kind", "mcp", "--sibling", "../sdk-go", "--sibling", "npm:@acme/sdk"])).toEqual({ source: "cli", specs: [], claims: false, kind: "mcp", siblings: ["../sdk-go", "npm:@acme/sdk"], json: false });
    expect(parseReadArgs(["cli", "--sibling"])).toEqual({ error: "--sibling requires a value" });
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
