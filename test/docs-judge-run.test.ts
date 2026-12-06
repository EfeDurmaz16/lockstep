// The run judge, its tiers and the Node preload (design PR 9 4.5 "Run", stage E2). Targets are PR 5's
// stand-in behind the recording proxy, on real sockets. The stand-in cases of test/docs-check-execute.test.ts
// are ported here; that file is deleted (stage F2).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { goFindingMessages, judgeRun, loopbackPorts, networkSandbox, planRuns, sandboxArgv, sandboxProfile, splitGoImports, wrapGo, type RunOptions } from "../src/docs/judge/run.js";
import { openDocsContract, openDocsTarget, type DocsTarget } from "../src/docs/judge/target.js";
import type { JudgeInput } from "../src/docs/judge/types.js";
import type { DocsModel, Lowered, SdkCall, WireCall } from "../src/docs/types.js";
import type { LanguageId } from "../src/lang.js";
import type { OperationKey } from "../src/match/key.js";
import { specView } from "../src/read/spec-view.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer } from "../src/wirekit/server.js";
import { modelOf, type BlockFixture } from "./fixtures/docs/models/e2/load.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "docs", "models", "e2");
const HARBOR_SPEC = join(import.meta.dirname, "..", "examples", "harbor", "openapi.yaml");
const harbor = openDocsContract(HARBOR_SPEC);
const PRELOAD = join(import.meta.dirname, "..", "src", "docs", "judge", "preload", "node.ts");

let scratch: string;
let ctx: RuntimeContext;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "docs-judge-run-"));
  ctx = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(scratch, "cache") });
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const sdkCall = (language: LanguageId, pkg: string, chain: string[]): SdkCall => ({ kind: "sdk", language, package: pkg, chain, args: [], named: {}, span: { start: 0, end: 0 } });
const wire = (method: string, path: string, body?: WireCall["body"]): WireCall => ({ kind: "wire", method, host: "api.harbor.test", path, query: [], headers: [], ...(body ? { body } : {}), via: "curl", span: { start: 0, end: 0 } });

function model(blocks: Array<BlockFixture & { operation?: OperationKey }>): DocsModel {
  return modelOf({ apiHosts: ["api.harbor.test"], groups: blocks.map((block, index) => ({ id: `g${index}`, ...(block.operation ? { operation: block.operation } : {}), page: block.session ?? "page.md", requests: [block], responses: [] })) });
}

function inputOf(docs: DocsModel, target: DocsTarget | undefined, sdks: JudgeInput["sdks"] = [], set: Record<string, string> = {}): JudgeInput {
  return { model: docs, spec: { view: specView(harbor.graph), graphs: [harbor.graph] }, sdks, ...(target ? { target } : {}), ctx, set };
}

const block = (id: string, language: LanguageId | undefined, lowered: Lowered[], code = "", extra: Partial<BlockFixture> = {}): BlockFixture => ({ id, lang: language ?? "bash", ...(language ? { language } : {}), code, lowered, ...extra });

describe("planRuns", () => {
  const python = block("db_py", "python", [sdkCall("python", "harbor", ["customers", "list"])], "import harbor\nharbor.Client().customers.list()");
  const pySdk: JudgeInput["sdks"] = [{ artifact: "sdk:harbor", language: "python", root: "/sdk/python" }];
  const fakeTarget = { kind: "standin", readOnly: false } as unknown as DocsTarget;
  const liveTarget = { kind: "live", readOnly: true } as unknown as DocsTarget;
  const run: RunOptions = { run: true, runnable: ["sdk:harbor"] };

  it("a Python snippet with no known base URL setting is compiled or static, never run", () => {
    const plans = planRuns(inputOf(model([python]), fakeTarget, pySdk), run);
    expect(plans).toHaveLength(1);
    expect(["compiled", "static"]).toContain(plans[0]!.tier);
    expect(plans[0]!.why).toContain("cannot be set from outside");
    // With the variable named and an OS network sandbox, it runs. Without the sandbox it does not (fix-review:
    // proxy variables are a convention a raw socket ignores).
    const sandbox = { seatbelt: "/usr/bin/sandbox-exec" };
    expect(planRuns(inputOf(model([python]), fakeTarget, pySdk, { "base-url-env:harbor": "HARBOR_BASE_URL" }), { ...run, sandbox })[0]!.tier).toBe("ran");
    expect(planRuns(inputOf(model([python]), fakeTarget, pySdk), { ...run, sandbox, baseUrlEnv: { "sdk:harbor": "HARBOR_BASE_URL" } })[0]!.tier).toBe("ran");
    expect(planRuns(inputOf(model([python]), fakeTarget, pySdk), { ...run, baseUrlEnv: { "sdk:harbor": "HARBOR_BASE_URL" } })[0]).toMatchObject({ tier: "static", why: expect.stringContaining("no OS network sandbox") });
  });

  it("a snippet read from a docs URL is never run, only one from a local docs folder (fix-review)", () => {
    const fromUrl = block("db_url", "python", [sdkCall("python", "harbor", ["customers", "list"])], "import harbor");
    const docs = model([fromUrl]);
    docs.blocks[0]!.anchor.rendition = "html";
    const sandbox = { seatbelt: "/usr/bin/sandbox-exec" };
    expect(planRuns(inputOf(docs, fakeTarget, pySdk), { ...run, sandbox, baseUrlEnv: { "sdk:harbor": "HARBOR_BASE_URL" } })[0]).toMatchObject({ tier: "static", why: expect.stringContaining("docs URL is never run") });
  });

  it("never runs an SDK that was not given by local path or as a kit, and nothing without --run", () => {
    const set = { "base-url-env:harbor": "HARBOR_BASE_URL" };
    expect(planRuns(inputOf(model([python]), fakeTarget, pySdk, set), { run: true })[0]).toMatchObject({ tier: "static", why: expect.stringContaining("decision D4") });
    expect(planRuns(inputOf(model([python]), fakeTarget, pySdk, set), { runnable: ["sdk:harbor"] })[0]).toMatchObject({ tier: "static", why: "--run was not given" });
    expect(planRuns(inputOf(model([python]), fakeTarget, [{ artifact: "sdk:harbor", language: "python" }], set), run)[0]!.tier).toBe("static");
  });

  it("tiers for curl, TypeScript, Go and the fence contract", () => {
    const curl = block("db_curl", undefined, [wire("GET", "/v1/customers")]);
    const post = block("db_post", undefined, [wire("POST", "/v1/customers")]);
    const ts = block("db_ts", "ts", [sdkCall("ts", "harbor-mini", ["customers", "list"])]);
    const go = block("db_go", "go", [sdkCall("go", "example.com/harbor", ["Customers"])]);
    const skipped = block("db_skip", undefined, [wire("GET", "/v1/customers")], "", { check: "skip" });
    const sdks: JudgeInput["sdks"] = [
      { artifact: "sdk:harbor-mini", language: "ts", root: "/sdk/ts" },
      { artifact: "sdk:go", language: "go", root: "/sdk/go" },
    ];
    const docs = model([curl, post, ts, go, skipped]);
    const tiers = (target: DocsTarget | undefined, options: RunOptions) => Object.fromEntries(planRuns(inputOf(docs, target, sdks), options).map((plan) => [plan.block, plan.tier]));
    expect(tiers(undefined, {})).toEqual({ db_curl: "static", db_post: "static", db_ts: "compiled", db_go: "static", db_skip: "static" });
    expect(tiers(fakeTarget, { run: true, runnable: ["sdk:harbor-mini", "sdk:go"], sandbox: { seatbelt: "/usr/bin/sandbox-exec" } })).toEqual({ db_curl: "sent", db_post: "sent", db_ts: "ran", db_go: "compiled", db_skip: "static" });
    // Without an OS sandbox a Node snippet is type-checked, never run under the preload alone.
    expect(tiers(fakeTarget, { run: true, runnable: ["sdk:harbor-mini", "sdk:go"] })).toMatchObject({ db_ts: "compiled" });
    expect(tiers(liveTarget, {})).toMatchObject({ db_curl: "sent", db_post: "static" });
  });
});

describe("the Node preload", () => {
  it("refuses a connection to an address that is not loopback, and sends an API host's fetch to the target", async () => {
    const server = await startRecordingServer();
    try {
      server.load({ name: "ok", steps: [{ id: "any", match: {}, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { ok: true } } }] }] });
      const dir = join(scratch, "preload");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, ".lockstep-preload.json"), JSON.stringify({ apiHosts: ["api.harbor.test"], baseUrl: server.url }));
      writeFileSync(
        join(dir, "probe.mjs"),
        [
          'import net from "node:net";',
          'import { connect } from "node:tls";',
          "const codes = [];",
          'await new Promise((done) => net.connect(443, "93.184.215.14").on("error", (error) => { codes.push(error.code); done(); }).on("connect", done));',
          'await new Promise((done) => connect({ host: "1.1.1.1", port: 443 }).on("error", (error) => { codes.push(error.code); done(); }).on("secureConnect", done));',
          'try { await fetch("https://example.com/"); } catch (error) { codes.push(error.cause?.code ?? error.code); }',
          'await new Promise((done) => new net.Socket().on("error", (error) => { codes.push(error.code); done(); }).on("connect", done).connect(443, "93.184.215.14"));',
          'import dgram from "node:dgram";',
          'try { dgram.createSocket("udp4").send("x", 53, "1.1.1.1"); codes.push("udp sent"); } catch (error) { codes.push(error.code); }',
          'const answer = await fetch("https://api.harbor.test/v1/customers?limit=1");',
          "codes.push(answer.status);",
          "console.log(JSON.stringify(codes));",
        ].join("\n"),
      );
      const result = await ctx.spawn.run("node", ["--import", PRELOAD, join(dir, "probe.mjs")], { cwd: dir, timeoutMs: 30_000 });
      expect(result.stderr).toBe("");
      // new net.Socket().connect() and a UDP send are refused too (fix-review: the prototype path was open).
      expect(JSON.parse(result.stdout)).toEqual(["LOCKSTEP_EGRESS_REFUSED", "LOCKSTEP_EGRESS_REFUSED", "LOCKSTEP_EGRESS_REFUSED", "LOCKSTEP_EGRESS_REFUSED", "LOCKSTEP_EGRESS_REFUSED", 200]);
      expect(server.exchanges().map((exchange) => [exchange.request.method, exchange.request.path, exchange.request.query])).toEqual([["GET", "/v1/customers", "limit=1"]]);
    } finally {
      await server.close();
    }
  });
});

const hasSeatbelt = Boolean(createRuntimeContext({ processEnv: { PATH: process.env.PATH } }).spawn.which("sandbox-exec"));

describe("the OS network sandbox and Node's permission model (fix-review)", () => {
  it("the profile allows only the proxy's loopback port, and no network for a base URL off loopback", () => {
    expect(loopbackPorts("http://127.0.0.1:4100")).toEqual([4100]);
    expect(loopbackPorts("http://localhost")).toEqual([80]);
    expect(loopbackPorts("https://api.harbor.test")).toEqual([]);
    const profile = sandboxProfile({ ports: [4100], write: ["/w"], read: ["/r"], readFiles: ['/a "b"'], exec: ["/bin/node"] });
    expect(profile).toContain('(allow network* (remote ip "localhost:4100"))');
    expect(profile).not.toContain("localhost:*");
    expect(profile).toContain('(literal "/a \\"b\\"")');
    expect(sandboxProfile({ ports: [] })).toBe("(version 1)\n(allow default)\n(deny network*)");
  });

  it.skipIf(!hasSeatbelt)("a Python child in the sandbox reaches the proxy's port and nothing else, not even another loopback port", async () => {
    const sandbox = networkSandbox(ctx);
    expect(sandbox).toBeDefined();
    const server = await startRecordingServer();
    const other = await startRecordingServer();
    try {
      for (const one of [server, other]) one.load({ name: "ok", steps: [{ id: "any", match: {}, respond: [{ status: 200, body: { text: "ok" } }] }] });
      const code = [
        "import socket, urllib.request",
        `print(urllib.request.urlopen("${server.url}/x").status)`,
        "for host, port in (('1.1.1.1', 443), ('127.0.0.1', " + new URL(other.url).port + ")):",
        "    try:",
        "        socket.create_connection((host, port), timeout=3); print('LEAK')",
        "    except OSError as e:",
        "        print('refused', e.errno)",
      ].join("\n");
      const [wrapper, ...rest] = sandboxArgv(sandbox!, { ports: loopbackPorts(server.url) }, "python3", ["-I", "-c", code]);
      const result = await ctx.spawn.run(wrapper, rest, { cwd: scratch, timeoutMs: 30_000 });
      expect(result.stdout.trim().split("\n")).toEqual(["200", "refused 1", "refused 1"]);
      expect(other.exchanges()).toEqual([]);
    } finally {
      await server.close();
      await other.close();
    }
  });

  it("a Node snippet under --permission cannot start a child process", async () => {
    const dir = join(scratch, "permission");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "cp.mjs"), 'import { execSync } from "node:child_process";\ntry { execSync("echo hi"); console.log("LEAK"); } catch (error) { console.log(error.code); }');
    const result = await ctx.spawn.run("node", ["--permission", "--allow-fs-read=*", `--allow-fs-write=${dir}`, "--allow-net", "--no-warnings=ExperimentalWarning", "--import", PRELOAD, join(dir, "cp.mjs")], { cwd: dir, timeoutMs: 30_000 });
    expect(result.stdout.trim()).toBe("ERR_ACCESS_DENIED");
  });
});

describe("run judge on the stand-in", () => {
  let target: DocsTarget;
  beforeAll(async () => {
    target = await openDocsTarget(ctx, { graphs: [harbor.graph], apiHosts: ["api.harbor.test"], mode: "standin", contract: harbor });
  });
  afterAll(() => target.close());

  it("sends a lowered request and judges the exchange; a request the contract rejects is an issue (execution-rejected port)", async () => {
    const good = block("db_get", undefined, [wire("GET", "/v1/customers")]);
    const bad = block("db_bad", undefined, [wire("POST", "/v1/customers", { encoding: "json", value: { t: "obj", fields: [["nickname", { t: "lit", v: "x" }]] }, fields: ["nickname"] })]);
    const observation = await judgeRun(inputOf(model([good, bad]), target), {});
    expect(observation.judged).toEqual(["db_get", "db_bad"]);
    expect(observation.issues.filter((issue) => issue.blocks[0] === "db_get")).toEqual([]);
    const issues = observation.issues.filter((issue) => issue.blocks[0] === "db_bad");
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((issue) => issue.evidence[0]!.class === "executed-wire")).toBe(true);
    // The body leaves out the required fields of the create: PR 5 says so, mapped to the v1 kind.
    expect(issues.map((issue) => issue.kind)).toContain("missing-required");
  });

  it.skipIf(!hasSeatbelt)("runs a Node snippet against a local SDK in the OS sandbox: its requests are recorded and judged; a missing method is sample-fails", async () => {
    const sdks: JudgeInput["sdks"] = [{ artifact: "sdk:harbor-mini", language: "js", root: join(FIXTURES, "sdk-node") }];
    const ok = block("db_ok", "js", [sdkCall("js", "harbor-mini", ["customers", "list"])], 'import { Harbor } from "harbor-mini";\nconst harbor = new Harbor({ apiKey: process.env.HARBOR_API_KEY });\nconsole.log(JSON.stringify(await harbor.customers.list()));', {
      holes: [{ raw: "HARBOR_API_KEY", kind: "credential", name: "HARBOR_API_KEY", start: 0, end: 0 }],
    });
    const stale = block("db_stale", "ts", [sdkCall("ts", "harbor-mini", ["customers", "fetchAll"])], 'import { Harbor } from "harbor-mini";\nconst harbor: Harbor = new Harbor({ apiKey: "k" });\nawait (harbor.customers as any).fetchAll();');
    const options: RunOptions = { run: true, runnable: ["sdk:harbor-mini"], scratch: join(scratch, "node-run"), sandbox: networkSandbox(ctx)! };
    const plans = planRuns(inputOf(model([ok, stale]), target, sdks), options);
    expect(plans.map((plan) => plan.tier)).toEqual(["ran", "ran"]);
    const mark = target.mark();
    const observation = await judgeRun(inputOf(model([ok, stale]), target, sdks), options);
    expect(observation.notJudged).toEqual([]);
    expect(observation.judged).toEqual(["db_ok", "db_stale"]);
    const sent = target.since(mark).map((exchange) => [exchange.request.method, exchange.request.path]);
    expect(sent).toEqual([["GET", "/v1/customers"]]);
    expect(observation.issues.map((issue) => [issue.kind, issue.blocks[0], issue.evidence[0]!.class])).toEqual([["sample-fails", "db_stale", "executed-result"]]);
    expect(observation.issues[0]!.found).toContain("fetchAll is not a function");
  }, 60_000);

  it.skipIf(!hasSeatbelt)("a snippet that tries another host is egress-refused, never sent", async () => {
    const sdks: JudgeInput["sdks"] = [{ artifact: "sdk:harbor-mini", language: "js", root: join(FIXTURES, "sdk-node") }];
    const away = block("db_away", "js", [sdkCall("js", "harbor-mini", ["customers", "list"])], 'import { Harbor } from "harbor-mini";\nconst harbor = new Harbor({ apiKey: "k", baseUrl: "https://api.elsewhere.test" });\nawait harbor.customers.list();');
    const observation = await judgeRun(inputOf(model([away]), target, sdks), { run: true, runnable: ["sdk:harbor-mini"], scratch: join(scratch, "node-away"), sandbox: networkSandbox(ctx)! });
    expect(observation.notJudged).toEqual([{ block: "db_away", reason: "egress-refused", detail: expect.any(String) }]);
    expect(observation.issues).toEqual([]);
  }, 60_000);
});

describe("Go", () => {
  it("wraps a fragment in main with the session's imports, and keeps a block that has its own package clause", () => {
    expect(splitGoImports('import (\n\t"fmt"\n\th "example.com/harbor"\n)\nfmt.Println(1)')).toEqual({ imports: ['"fmt"', 'h "example.com/harbor"'], body: "\nfmt.Println(1)" });
    const wrapped = wrapGo('c := harbor.New("k")\nfor _, x := range c.Customers() {\n\tfmt.Println(x)\n}', ['"fmt"', '"example.com/harbor"']);
    expect(wrapped).toBe('package main\n\nimport (\n\t"fmt"\n\t"example.com/harbor"\n)\n\n\n\nfunc main() {\nc := harbor.New("k")\nfor _, x := range c.Customers() {\n\tfmt.Println(x)\n}\n}\n');
    expect(wrapGo("package main\nfunc main() {}", ['"fmt"'])).toBe("package main\nfunc main() {}");
  });

  it("keeps only the compiler messages that are about the page", () => {
    const stderr = [
      "# lockstep.snippet/docs",
      "./main.go:9:2: declared and not used: c",
      '"fmt" imported and not used',
      "./main.go:10:8: undefined: sc",
      "./main.go:11:7: undefined: stripe.CustomerListParamz",
      "./main.go:12:9: sc.Customers undefined (type *client.API has no field or method Customers)",
      "./main.go:13:17: cannot range over i (variable of type *customer.Iter)",
      "./main.go:14:2: missing return",
      "./main.go:15:3: not enough arguments in call to harbor.New",
    ].join("\n");
    expect(goFindingMessages(stderr)).toEqual([
      "undefined: stripe.CustomerListParamz",
      "sc.Customers undefined (type *client.API has no field or method Customers)",
      "cannot range over i (variable of type *customer.Iter)",
      "not enough arguments in call to harbor.New",
    ]);
  });

  it.runIf(Boolean(ctx_go()))("builds a fragment against the local module with go build -gcflags=-e; only page errors are findings", async () => {
    const sdks: JudgeInput["sdks"] = [{ artifact: "sdk:go", language: "go", root: join(FIXTURES, "sdk-go") }];
    const imports = block("db_imports", "go", [], 'import (\n\t"fmt"\n\t"example.com/harbor"\n)', { session: "go.md" });
    const fragment = block("db_go", "go", [sdkCall("go", "example.com/harbor", ["Orders"])], 'c := harbor.New("k")\nfor _, x := range c.Customers() {\n\tfmt.Println(x.Name)\n}\nc.Orders()\nunused := 1', { session: "go.md" });
    const options: RunOptions = { run: true, runnable: ["sdk:go"], scratch: join(scratch, "go"), goCache: process.env.GOCACHE ?? join(scratch, "gocache") };
    const observation = await judgeRun(inputOf(model([imports, fragment]), undefined, sdks), options);
    expect(planRuns(inputOf(model([imports, fragment]), undefined, sdks), options).map((plan) => plan.tier)).toEqual(["static", "compiled"]);
    expect(observation.notJudged).toEqual([]);
    expect(observation.issues.map((issue) => [issue.kind, issue.found, issue.evidence[0]!.class])).toEqual([["sample-fails", "c.Orders undefined (type *harbor.Client has no field or method Orders)", "compiled"]]);
  }, 180_000);
});

function ctx_go(): string | undefined {
  return createRuntimeContext({ processEnv: { PATH: process.env.PATH } }).spawn.which("go");
}
