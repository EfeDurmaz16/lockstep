// The example programs (design-pr7 4.9, 5.10, stage d1): the snippet rule, the CLI line and the MCP call printed
// from the kit table row, the curl line printed from PR 5's expected request and run over a real socket, the
// recordings file, and the programs themselves compiled by each language's own checker.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliArgv, cliLine, exampleDeps, mcpCall, packPrograms } from "../src/examples/render.js";
import { buildCatalog } from "../src/examples/catalog.js";
import { currentRecording, formatRecordings, parseRecordings, RECORDINGS_SCHEMA } from "../src/examples/recordings.js";
import { dedent, extractSnippet, indexSnippets, tagEnd, tagStart } from "../src/examples/snippets.js";
import type { ExampleEntry, RecordingFile } from "../src/examples/types.js";
import type { OperationRow } from "../src/kit-runtime/core/row.js";
import { typeLookup } from "../src/kit-runtime/core/shapes.js";
import { generateKit, kitFiles } from "../src/kit/generate.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";
import { bodyText, header } from "../src/wirekit/exchange.js";
import { exampleFixture } from "./fixtures/examples/context.js";

const ROOT = resolve(".");
const harbor = exampleFixture(join(ROOT, "examples/harbor/openapi.yaml"));
const kinds = exampleFixture(join(ROOT, "test/fixtures/examples/kinds.yaml"));
const scratch = mkdtempSync(join(tmpdir(), "lockstep-examples-"));
const run = promisify(execFile);

/** PR 5's expected request of each example of a fixture, from a contract of its own. */
function expectedRequests(fixture: typeof harbor): (entry: ExampleEntry) => ReturnType<ReturnType<typeof exampleDeps>["request"]> {
  const deps = exampleDeps({ graph: fixture.graph, index: fixture.index, inputs: fixture.inputs }, packPrograms(fixture.model, buildCatalog(fixture.model)));
  return (entry) => deps.request(entry);
}
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("snippets", () => {
  it("cuts each tagged region out, dedented, the same way one at a time and all at once", () => {
    const text = ["x", `  // ${tagStart("a#minimal")}`, "    one()", "", "      two()", `  // ${tagEnd("a#minimal")}`, `# ${tagStart("b#page")}`, "b", `# ${tagEnd("b#page")}`, `# ${tagStart("c#open")}`, "never closed"].join("\n");
    expect(extractSnippet(text, "a#minimal")).toBe("one()\n\n  two()");
    expect(extractSnippet(text, "c#open")).toBeUndefined();
    expect(extractSnippet(text, "missing")).toBeUndefined();
    expect(indexSnippets(text)).toEqual(new Map([["a#minimal", "one()\n\n  two()"], ["b#page", "b"]]));
    expect(dedent(["\t\tx", "\t\t\ty"])).toBe("x\n\ty");
  });

  it("gives every example region of every program the text the program holds", () => {
    for (const program of harbor.examples.programs()) {
      if (program.lang === "mcp") continue;
      for (const id of program.ids) expect(harbor.examples.snippet(id, program.lang), `${program.path} ${id}`).toBe(extractSnippet(program.text, id));
    }
  });
});

/** A hand-made row with one input of each placement, for the CLI and MCP printers. */
function row(inputs: OperationRow["inputs"], body?: OperationRow["body"]): OperationRow {
  return {
    key: "POST /teams/{team}/members", method: "post", path: "/teams/{team}/members", kind: "create",
    sdk: { descriptor: {} as OperationRow["sdk"]["descriptor"] }, inputs, ...(body ? { body } : {}),
    response: { kind: "json" }, safety: { class: "write", reason: "", confirm: "none" },
    retry: { class: "never", statuses: [], respectRetryAfter: false }, idempotency: { mint: "never" }, auth: { required: true }, errors: [],
    cli: { path: ["teams", "members", "add"] }, mcp: { tool: "acme_teams_members_add", title: "", toolset: "teams" }, docs: { anchor: "", page: [] }, prose: {}, examples: [],
  };
}
const STRING = { scalar: { k: "string" as const } };

describe("the CLI line and the MCP call", () => {
  const add = row([
    { id: "path:team", in: "path", wire: "team", type: STRING, required: true, position: 0, arg: "team" },
    { id: "query:notify", in: "query", wire: "notify", type: { scalar: { k: "boolean" } }, required: false, flag: "--notify", arg: "notify" },
    { id: "header:X-Trace", in: "header", wire: "X-Trace", type: STRING, required: false, flag: "--x-trace", arg: "X-Trace" },
    { id: "body:user", in: "body", wire: "user", type: STRING, required: true, bodyPath: ["user"], flag: "--user", arg: "user" },
    { id: "body:roles", in: "body", wire: "roles", type: STRING, required: false, bodyPath: ["roles"], flag: "--roles", arg: "roles" },
    { id: "body:profile", in: "body", wire: "profile", type: STRING, required: false, bodyPath: ["profile"], flag: "--profile", arg: "profile" },
  ], { encoding: "json", required: true, type: STRING, mode: "fields" });
  const values = {
    source: "spec-example" as const,
    path: { team: "core team" },
    query: { notify: true },
    headers: { "X-Trace": "t-1" },
    body: { user: "ada", roles: ["admin", "dev"], profile: { city: "Berlin", zip: 10115 }, extra: { nested: [1] } },
  };

  it("prints positionals in order, a flag per input, body fields as flags with an object's leaves as --parent.child, and the rest as --data", () => {
    expect(cliArgv(add, values)).toEqual(["teams", "members", "add", "core team", "--notify=true", "--x-trace=t-1", "--user=ada", "--roles=admin", "--roles=dev", "--profile.city=Berlin", "--profile.zip=10115", '--data={"extra":{"nested":[1]}}']);
    expect(cliLine("acme", cliArgv(add, values))).toBe(`acme teams members add 'core team' --notify=true --x-trace=t-1 --user=ada --roles=admin --roles=dev --profile.city=Berlin --profile.zip=10115 --data='{"extra":{"nested":[1]}}'`);
  });

  // Resend's forward: `to` is a string or a list. --to=a read as the text "a", so the example sent "a", not ["a"].
  it("prints a list on a flag of a text-or-list union as one JSON word, and repeats a list flag", () => {
    const types = typeLookup([
      { id: "c:Recipients", name: "Recipients", shape: { k: "union", mode: "oneOf", variants: [STRING, { ref: "c:Emails" }] } },
      { id: "c:Emails", name: "Emails", shape: { k: "array", items: STRING } },
    ]);
    const forward = row([
      { id: "body:to", in: "body", wire: "to", type: { ref: "c:Recipients" }, required: true, bodyPath: ["to"], flag: "--to", arg: "to" },
      { id: "body:cc", in: "body", wire: "cc", type: { ref: "c:Emails" }, required: false, bodyPath: ["cc"], flag: "--cc", arg: "cc" },
    ], { encoding: "json", required: true, type: STRING, mode: "fields" });
    const argv = cliArgv(forward, { ...values, path: {}, query: {}, headers: {}, body: { to: ["colleague@example.org"], cc: ["a@example.org", "b@example.org"] } }, [], types);
    expect(argv).toEqual(["teams", "members", "add", '--to=["colleague@example.org"]', "--cc=a@example.org", "--cc=b@example.org"]);
  });

  // GitHub's webhook config, gists, rulesets, budgets, advisories and deployments: flag words the CLI read back as
  // another value (a number, two path parts, a nested list kept to its last word, nothing, an object).
  it("puts a body value in --data when the CLI would read its flag words back as another value", () => {
    const NUMBER = { scalar: { k: "number" as const } };
    const types = typeLookup([
      { id: "c:Ssl", name: "Ssl", shape: { k: "union", mode: "oneOf", variants: [STRING, NUMBER] } },
      { id: "c:Config", name: "Config", shape: { k: "object", extra: "open", fields: [{ wire: "url", type: STRING }, { wire: "insecure_ssl", type: { ref: "c:Ssl" } }] } },
      { id: "c:File", name: "File", shape: { k: "object", extra: "open", fields: [{ wire: "content", type: STRING }] } },
      { id: "c:Files", name: "Files", shape: { k: "map", values: { ref: "c:File" } } },
      { id: "c:Names", name: "Names", shape: { k: "array", items: STRING } },
      { id: "c:RefName", name: "RefName", shape: { k: "object", extra: "open", fields: [{ wire: "include", type: { ref: "c:Names" } }] } },
      { id: "c:RefCondition", name: "RefCondition", shape: { k: "object", extra: "open", fields: [{ wire: "ref_name", type: { ref: "c:RefName" } }] } },
      { id: "c:RepoCondition", name: "RepoCondition", shape: { k: "object", extra: "open", fields: [{ wire: "repository_id", type: NUMBER }] } },
      { id: "c:Conditions", name: "Conditions", shape: { k: "union", mode: "anyOf", variants: [{ ref: "c:RefCondition" }, { ref: "c:RepoCondition" }] } },
      { id: "c:Payload", name: "Payload", shape: { k: "map", values: STRING } },
      { id: "c:PayloadOrText", name: "PayloadOrText", shape: { k: "union", mode: "oneOf", variants: [{ ref: "c:Payload" }, STRING] } },
    ]);
    const input = (wire: string, type: OperationRow["inputs"][number]["type"]): OperationRow["inputs"][number] =>
      ({ id: `body:${wire}`, in: "body", wire, type, required: false, bodyPath: [wire], flag: `--${wire.replace(/_/g, "-")}`, arg: wire });
    const hook = row([
      input("user", STRING), input("config", { ref: "c:Config" }), input("files", { ref: "c:Files" }), input("conditions", { ref: "c:Conditions" }),
      input("recipients", { ref: "c:Names" }), input("cve_id", { ...STRING, nullable: true }), input("payload", { ref: "c:PayloadOrText" }),
    ], { encoding: "json", required: true, type: STRING, mode: "fields" });
    const body = {
      user: "ada",
      config: { url: "https://example.com/hook", insecure_ssl: "0" },
      files: { "README.md": { content: "Hello" } },
      conditions: { ref_name: { include: ["refs/heads/main", "refs/heads/dev*"] } },
      recipients: [],
      cve_id: null,
      payload: '{ "deploy": "migrate" }',
    };
    const argv = cliArgv(hook, { ...values, path: {}, query: {}, headers: {}, body }, [], types);
    expect(argv).toEqual([
      "teams", "members", "add", "--user=ada", '--conditions.ref_name.include=["refs/heads/main","refs/heads/dev*"]',
      `--data=${JSON.stringify({ config: body.config, files: body.files, recipients: [], cve_id: null, payload: body.payload })}`,
    ]);
  });

  it("puts a positional that starts with a dash after --, and a body the row takes whole under --data", () => {
    const whole = row([
      { id: "path:team", in: "path", wire: "team", type: STRING, required: true, position: 0, arg: "team" },
      { id: "body", in: "body", wire: "body", type: STRING, required: true, bodyPath: [], arg: "body" },
    ], { encoding: "json", required: true, type: STRING, mode: "value" });
    expect(cliArgv(whole, { ...values, path: { team: "-x" }, body: [1, 2] })).toEqual(["teams", "members", "add", "--data=[1,2]", "--", "-x"]);
  });

  it("keeps an example on one line: a body value with a line break or a tab goes in --data, where JSON escapes it", () => {
    const zone = { ...values, body: { user: "ada", profile: { city: "Ber\tlin" }, notes: "$ORIGIN example.com.\n$TTL 3600\n" } };
    const argv = cliArgv(add, zone);
    expect(argv).toEqual(["teams", "members", "add", "core team", "--notify=true", "--x-trace=t-1", "--user=ada", '--data={"profile":{"city":"Ber\\tlin"},"notes":"$ORIGIN example.com.\\n$TTL 3600\\n"}']);
    expect(cliLine("acme", argv)).not.toMatch(/[\n\t]/);
  });

  it("sends path, query and header values under their tool properties and the body whole under body", () => {
    expect(mcpCall(add, values)).toEqual({ tool: "acme_teams_members_add", arguments: { team: "core team", notify: true, "X-Trace": "t-1", body: values.body } });
  });
});

describe("the curl line", () => {
  let server: RecordingServer;
  beforeAll(async () => {
    server = await startRecordingServer();
  });
  afterAll(() => server.close());

  /** Runs every curl example of a kit against the recording server and compares the request with PR 5's expected one. */
  async function sendEvery(fixture: typeof harbor): Promise<number> {
    const identity = fixture.model.identity;
    const expectedOf = expectedRequests(fixture);
    let sent = 0;
    for (const entry of fixture.examples.catalog.entries) {
      const text = fixture.examples.snippet(entry.id, "curl");
      if (text === undefined) continue;
      const expected = expectedOf(entry)!;
      server.openWindow(entry.id);
      // The line as printed, run by the shell; the server answers in this process, so the run is not blocking.
      await run("sh", ["-c", `${text} -s -o /dev/null`], { env: { PATH: process.env.PATH, [identity.baseUrlEnv]: server.url, [identity.credentialEnv]: "test-key" }, timeout: 10_000 });
      const [exchange] = await server.closeWindow({ maxWaitMs: 5000 });
      expect(exchange, entry.id).toBeDefined();
      const request = exchange!.request;
      expect(request.method, entry.id).toBe(expected.method);
      expect(request.path, entry.id).toBe(expected.path);
      const pairs = (query: string) => query ? query.split("&").map((pair) => pair.split("=").map(decodeURIComponent)).sort() : [];
      expect(pairs(request.query), entry.id).toEqual(pairs(expected.query.map(([name, value]) => `${name}=${value}`).join("&")));
      if (expected.body?.json !== undefined) expect(JSON.parse(bodyText(request)), entry.id).toEqual(expected.body.json);
      if (expected.body?.mediaType) expect(header(request, "content-type"), entry.id).toBe(expected.body.mediaType);
      // The credential is sent where the operation's first auth alternative puts it, and only then.
      const placement = fixture.model.operations.get(entry.operation)!.auth.alternatives[0]?.[0]?.placement;
      const sentKey = placement === "bearer" ? header(request, "authorization") === "Bearer test-key" : placement && typeof placement === "object" && "header" in placement ? header(request, placement.header) === "test-key" : header(request, "authorization") === undefined;
      expect(sentKey, `${entry.id} credential`).toBe(true);
      sent += 1;
    }
    return sent;
  }

  it("sends what PR 5 expects for every Harbor example, with the key from its environment name", async () => {
    expect(await sendEvery(harbor)).toBe(harbor.examples.catalog.entries.length);
    expect(server.exchanges().filter((exchange) => header(exchange.request, "authorization") === "Bearer test-key").length).toBeGreaterThan(10);
  });

  it("sends a header key, a text body and the server's base path the way PR 5 expects", async () => {
    server.reset();
    expect(await sendEvery(kinds)).toBe(kinds.examples.catalog.entries.length);
    expect(server.exchanges().every((exchange) => header(exchange.request, "x-api-key") === "test-key")).toBe(true);
    expect(server.exchanges().find((exchange) => exchange.request.path === "/render")!.request.bodyBytes).toBe("example body".length);
    const search = server.exchanges().find((exchange) => exchange.request.path === "/search")!.request;
    expect(new URLSearchParams(search.query).get("q")).toBe("milk & eggs");
    expect(header(search, "x-client")).toBe("docs");
    const text = kinds.examples.snippet("renderText#minimal", "curl")!;
    expect(text).toContain("${KINDS_BASE_URL:-https://api.kinds.test/v1}/render");
  });
});

describe("recordings", () => {
  const file: RecordingFile = {
    schema: RECORDINGS_SCHEMA,
    graph: "sha256:g" as never,
    entries: {
      "b#minimal": { example: "b#minimal", contract: "sha256:2" as never, request: { method: "GET", path: "/b", query: "" }, status: 200, result: { z: 1, a: [{ y: 2, b: 1 }] } },
      "a#minimal": { example: "a#minimal", contract: "sha256:1" as never, request: { method: "GET", path: "/a", query: "x=1" }, status: 200, result: null },
    },
  };

  it("writes the same bytes for the same recordings, sorted by id with sorted keys, and reads them back", () => {
    const text = formatRecordings(file);
    expect(Object.keys(JSON.parse(text).entries)).toEqual(["a#minimal", "b#minimal"]);
    expect(text).toContain('"a": [\n          {\n            "b": 1,');
    expect(parseRecordings(text)).toEqual(JSON.parse(text));
    expect(formatRecordings(parseRecordings(text))).toBe(text);
  });

  it("refuses a file that is not a recordings file, and names what is wrong", () => {
    expect(() => parseRecordings("{")).toThrow(/examples\/recordings.json: not JSON/);
    expect(() => parseRecordings(JSON.stringify({ schema: "x" }))).toThrow(/not a lockstep.recordings\/1 file/);
    expect(() => parseRecordings(JSON.stringify({ ...file, entries: { "a#minimal": { ...file.entries["a#minimal"], example: "other" } } }))).toThrow(/names example "other"/);
  });

  it("counts a recording only while it was made against the operation's current contract", () => {
    expect(currentRecording(file.entries["a#minimal"]!, "sha256:1" as never)).toBe(file.entries["a#minimal"]);
    expect(currentRecording(file.entries["a#minimal"]!, "sha256:other" as never)).toBeUndefined();
  });
});

describe("the programs compile", () => {
  /** The Harbor kit as generateKit writes it, with the example programs and support files beside it. */
  function writeKit(dir: string): void {
    const files = { ...kitFiles(generateKit(harbor.graph, harbor.inputs, { view: harbor.view })), ...Object.fromEntries(harbor.examples.files().map((file) => [file.path, file.text])) };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  }
  const kit = join(scratch, "harbor");
  beforeAll(() => writeKit(kit));

  it("TypeScript: strict tsc with the kit's own SDK settings", () => {
    writeFileSync(join(scratch, "tsconfig.json"), JSON.stringify({
      extends: join(kit, "tsconfig.sdk.json"),
      compilerOptions: { noEmit: true, typeRoots: [join(ROOT, "node_modules/@types")], types: ["node"], skipLibCheck: true },
      include: [join(kit, "sdk/**/*.ts"), join(kit, "examples/ts/*.ts")],
    }));
    execFileSync(process.execPath, [join(ROOT, "node_modules/typescript/bin/tsc"), "-p", join(scratch, "tsconfig.json")], { encoding: "utf8" });
  }, 60_000);

  it.skipIf(spawnSync("go", ["version"]).status !== 0)("Go: go vet over the examples module", () => {
    execFileSync("go", ["vet", "./..."], { cwd: join(kit, "examples/go"), env: { ...process.env, GOFLAGS: "-mod=mod", GOPROXY: "off" }, encoding: "utf8" });
  }, 120_000);

  it.skipIf(spawnSync("uv", ["--version"]).status !== 0)("Python: pyright strict over the sync and async programs", () => {
    mkdirSync(join(kit, ".pyright-examples"), { recursive: true });
    writeFileSync(join(kit, ".pyright-examples/pyrightconfig.json"), JSON.stringify({ include: ["../examples/python", "../examples/python_async"], extraPaths: ["../src"], typeCheckingMode: "strict", pythonVersion: "3.9" }));
    const run = spawnSync("uv", ["run", "--no-project", "--python", "3.9", "--with", "typing-extensions==4.16.0", "--with", "httpx==0.28.1", "--with", "pydantic==2.13.5", process.execPath, join(ROOT, "node_modules/pyright/index.js"), "-p", ".pyright-examples/pyrightconfig.json"], { cwd: kit, encoding: "utf8" });
    expect(run.stdout).not.toContain("No source files found");
    expect(run.status, run.stdout).toBe(0);
  }, 180_000);
});
