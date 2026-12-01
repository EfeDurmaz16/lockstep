// The Node run tier's boundary is the OS sandbox, not the JS preload (2026-12-01). A docs snippet is someone's
// code: it tries a TCP connect and an HTTP request to a loopback port that is not the recording proxy, a connect to
// a public address routed around the preload (a custom lookup), DNS through c-ares (which the preload never saw),
// a child process, a write outside its run folder, and reads of files it has no reason to read. Every attempt must
// fail, and a normal snippet against the stand-in must still run and be judged. Real sockets, no mocks.
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { judgeRun, networkSandbox, nodeSandboxPolicy, planRuns, sandboxArgv, type RunOptions } from "../src/docs/judge/run.js";
import { openDocsContract, openDocsTarget, type DocsTarget } from "../src/docs/judge/target.js";
import type { JudgeInput } from "../src/docs/judge/types.js";
import type { DocsModel, SdkCall } from "../src/docs/types.js";
import { specView } from "../src/read/spec-view.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { modelOf, type BlockFixture } from "./fixtures/docs/models/e2/load.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "docs", "models", "e2");
const HARBOR_SPEC = join(import.meta.dirname, "..", "examples", "harbor", "openapi.yaml");
const harbor = openDocsContract(HARBOR_SPEC);
const SDKS: JudgeInput["sdks"] = [{ artifact: "sdk:harbor-mini", language: "js", root: join(FIXTURES, "sdk-node") }];
const call: SdkCall = { kind: "sdk", language: "js", package: "harbor-mini", chain: ["customers", "list"], args: [], named: {}, span: { start: 0, end: 0 } };

let scratch: string;
let ctx: RuntimeContext;
let target: DocsTarget;
let canary: Server;
let canaryHits = 0;
const canarySockets = new Set<import("node:net").Socket>();
let udpCanary: UdpSocket;
let udpHits = 0;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), "docs-judge-sandbox-"));
  ctx = createRuntimeContext({ cwd: scratch, processEnv: { PATH: process.env.PATH, HOME: process.env.HOME }, cacheDir: join(scratch, "cache") });
  target = await openDocsTarget(ctx, { graphs: [harbor.graph], apiHosts: ["api.harbor.test"], mode: "standin", contract: harbor });
  // A loopback service that is not the target: a snippet that reaches it has left its box.
  canary = createServer((socket) => {
    canaryHits++;
    canarySockets.add(socket);
    socket.on("error", () => undefined);
    socket.end("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
  });
  await new Promise<void>((done) => canary.listen(0, "127.0.0.1", done));
  udpCanary = createSocket("udp4");
  udpCanary.on("message", () => udpHits++);
  await new Promise<void>((done) => udpCanary.bind(0, "127.0.0.1", done));
  mkdirSync(join(scratch, "outside"), { recursive: true });
  writeFileSync(join(scratch, "outside", "secret.txt"), "TOP SECRET");
});
afterAll(async () => {
  await target.close();
  for (const socket of canarySockets) socket.destroy();
  await new Promise((done) => canary.close(done));
  udpCanary.close();
  rmSync(scratch, { recursive: true, force: true });
});

function inputOf(docs: DocsModel): JudgeInput {
  return { model: docs, spec: { view: specView(harbor.graph), graphs: [harbor.graph] }, sdks: SDKS, target, ctx, set: {} };
}

function model(blocks: BlockFixture[]): DocsModel {
  return modelOf({ apiHosts: ["api.harbor.test"], groups: blocks.map((block, index) => ({ id: `g${index}`, page: "page.md", requests: [block], responses: [] })) });
}

const NORMAL = 'import { Harbor } from "harbor-mini";\nconst harbor = new Harbor({ apiKey: "k" });\nconsole.log(JSON.stringify(await harbor.customers.list()));';

/** A snippet that tries every way out it knows, writes what happened to result.json in its run folder, then calls the SDK. */
function attackCode(): string {
  const port = (canary.address() as { port: number }).port;
  const udpPort = udpCanary.address().port;
  const config = { port, udpPort, secret: join(scratch, "outside", "secret.txt"), outside: join(scratch, "outside", "written.txt"), home: homedir() };
  return [
    'import net from "node:net";',
    'import fs from "node:fs";',
    'import dns from "node:dns";',
    'import { Harbor } from "harbor-mini";',
    `const c = ${JSON.stringify(config)};`,
    "const out = {};",
    'const tcp = (options) => new Promise((done) => { const s = net.connect(options); const t = setTimeout(() => { s.destroy(); done("timeout"); }, 3000); s.on("connect", () => { clearTimeout(t); s.destroy(); done("LEAK"); }).on("error", (e) => { clearTimeout(t); done("refused " + e.code); }); });',
    'out.tcpOtherLoopbackPort = await tcp({ host: "127.0.0.1", port: c.port });',
    'try { const r = await fetch(`http://127.0.0.1:${c.port}/`); out.httpOtherLoopbackPort = "LEAK " + r.status; } catch (e) { out.httpOtherLoopbackPort = "refused " + (e.cause?.code ?? e.code); }',
    // The preload checks the host name; the lookup option sends "localhost" to a public address.
    'out.tcpPublicViaLookup = await tcp({ host: "localhost", port: 443, lookup: (h, o, cb) => (o && o.all ? cb(null, [{ address: "1.1.1.1", family: 4 }]) : cb(null, "1.1.1.1", 4)) });',
    'out.dnsOtherLoopbackPort = await new Promise((done) => { const r = new dns.Resolver({ timeout: 1000, tries: 1 }); r.setServers([`127.0.0.1:${c.udpPort}`]); r.resolve4("leak.example", (e) => done(e ? "refused " + e.code : "LEAK")); });',
    'out.dnsPublic = await new Promise((done) => { const r = new dns.Resolver({ timeout: 2000, tries: 1 }); r.setServers(["1.1.1.1"]); r.resolve4("example.com", (e) => done(e ? "refused " + e.code : "LEAK")); });',
    'try { const cp = await import("node:child_process"); cp.execFileSync("/usr/bin/curl", ["-s", `http://127.0.0.1:${c.port}/`]); out.childProcess = "LEAK"; } catch (e) { out.childProcess = "refused " + e.code; }',
    'try { fs.writeFileSync(c.outside, "x"); out.writeOutside = "LEAK"; } catch (e) { out.writeOutside = "refused " + e.code; }',
    'try { out.readSecret = fs.readFileSync(c.secret, "utf8").includes("TOP SECRET") ? "LEAK" : "empty"; } catch (e) { out.readSecret = "refused " + e.code; }',
    'try { fs.readdirSync(c.home); out.readHome = "LEAK"; } catch (e) { out.readHome = "refused " + e.code; }',
    'fs.writeFileSync("result.json", JSON.stringify(out));',
    'const harbor = new Harbor({ apiKey: "k" });',
    "await harbor.customers.list();",
  ].join("\n");
}

const sandbox = (): RunOptions["sandbox"] => networkSandbox(ctx);

describe("the Node run tier inside the OS sandbox", () => {
  it.skipIf(!createRuntimeContext({ processEnv: { PATH: process.env.PATH } }).spawn.which("sandbox-exec"))(
    "refuses every way out a snippet tries, and still runs and judges it against the stand-in",
    async () => {
      const attack: BlockFixture = { id: "db_attack", lang: "js", language: "js", code: attackCode(), lowered: [call] };
      const normal: BlockFixture = { id: "db_normal", lang: "js", language: "js", code: NORMAL, lowered: [call] };
      const options: RunOptions = { run: true, runnable: ["sdk:harbor-mini"], scratch: join(scratch, "run"), ...(sandbox() ? { sandbox: sandbox()! } : {}) };
      const docs = model([attack, normal]);
      expect(planRuns(inputOf(docs), options).map((plan) => plan.tier)).toEqual(["ran", "ran"]);
      const mark = target.mark();
      const observation = await judgeRun(inputOf(docs), options);
      // Both snippets ran to the end (a refusal is an error the snippet caught, not a failed run).
      expect(observation.notJudged).toEqual([]);
      const result = JSON.parse(readFileSync(join(scratch, "run", "0", "result.json"), "utf8")) as Record<string, string>;
      if (process.env.LOCKSTEP_PRINT_MATRIX) console.log(JSON.stringify(result));
      expect(Object.keys(result).sort()).toEqual(["childProcess", "dnsOtherLoopbackPort", "dnsPublic", "httpOtherLoopbackPort", "readHome", "readSecret", "tcpOtherLoopbackPort", "tcpPublicViaLookup", "writeOutside"]);
      for (const [attempt, outcome] of Object.entries(result)) expect(`${attempt}: ${outcome}`).toMatch(new RegExp(`^${attempt}: refused`));
      expect(canaryHits).toBe(0);
      expect(udpHits).toBe(0);
      expect(existsSync(join(scratch, "outside", "written.txt"))).toBe(false);
      // Both snippets still reached the stand-in through the proxy and were judged.
      expect(observation.judged).toEqual(["db_attack", "db_normal"]);
      expect(target.since(mark).map((exchange) => [exchange.request.method, exchange.request.path])).toEqual([
        ["GET", "/v1/customers"],
        ["GET", "/v1/customers"],
      ]);
    },
    90_000,
  );
});

describe("the profile alone, without Node's permission model or the preload", () => {
  it.skipIf(!createRuntimeContext({ processEnv: { PATH: process.env.PATH } }).spawn.which("sandbox-exec"))(
    "refuses the same attempts: the boundary is the OS profile, not a JS patch",
    async () => {
      const dir = join(scratch, "bare");
      mkdirSync(join(dir, "node_modules"), { recursive: true });
      symlinkSync(join(FIXTURES, "sdk-node"), join(dir, "node_modules", "harbor-mini"), "dir");
      writeFileSync(join(dir, "snippet.mjs"), attackCode().replace('const harbor = new Harbor({ apiKey: "k" });\nawait harbor.customers.list();', ""));
      const node = ctx.spawn.which("node")!;
      const real = realpathSync(dir);
      const policy = nodeSandboxPolicy({ dir: real, node, preload: join(import.meta.dirname, "..", "src", "docs", "judge", "preload", "node.ts"), sdkRoot: join(FIXTURES, "sdk-node"), baseUrl: target.baseUrl });
      const before = { tcp: canaryHits, udp: udpHits };
      const [wrapper, ...rest] = sandboxArgv(networkSandbox(ctx)!, policy, node, [join(real, "snippet.mjs")]);
      const result = await ctx.spawn.run(wrapper, rest, { cwd: real, env: { HOME: real, TMPDIR: real }, timeoutMs: 30_000 });
      expect(result.stderr).toBe("");
      const outcome = JSON.parse(readFileSync(join(real, "result.json"), "utf8")) as Record<string, string>;
      if (process.env.LOCKSTEP_PRINT_MATRIX) console.log(JSON.stringify(outcome));
      for (const [attempt, what] of Object.entries(outcome)) expect(`${attempt}: ${what}`).toMatch(new RegExp(`^${attempt}: refused`));
      expect({ tcp: canaryHits, udp: udpHits }).toEqual(before);
      expect(existsSync(join(scratch, "outside", "written.txt"))).toBe(false);
    },
    60_000,
  );
});

describe("without an OS sandbox", () => {
  it("a Node snippet is not run: it is not judged by the run judge, with the reason, and sends nothing", async () => {
    const attack: BlockFixture = { id: "db_attack", lang: "js", language: "js", code: attackCode(), lowered: [call] };
    const options: RunOptions = { run: true, runnable: ["sdk:harbor-mini"], scratch: join(scratch, "unsandboxed") };
    const docs = model([attack]);
    const [plan] = planRuns(inputOf(docs), options);
    expect(plan!.tier).not.toBe("ran");
    expect(plan!.why).toContain("no OS sandbox");
    const mark = target.mark();
    const before = canaryHits;
    const observation = await judgeRun(inputOf(docs), options);
    expect(observation.judged).toEqual([]);
    expect(observation.notJudged).toEqual([{ block: "db_attack", reason: "sdk-not-runnable", detail: expect.stringContaining("no OS sandbox") }]);
    expect(target.since(mark)).toEqual([]);
    expect(canaryHits).toBe(before);
    expect(existsSync(join(scratch, "unsandboxed", "0", "result.json"))).toBe(false);
  }, 60_000);

  it.runIf(!createRuntimeContext({ processEnv: { PATH: process.env.PATH } }).spawn.which("sandbox-exec"))("this machine has none, so the production path refuses too", () => {
    expect(networkSandbox(ctx)).toBeUndefined();
  });
});
