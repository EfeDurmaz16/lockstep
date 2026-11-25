/**
 * The silent greens from experiments/research/2026-11-17/internal/cold-start.md, driven
 * through the real command. Each case exited 0 (or failed with a misleading message)
 * before this change. Set LOCKSTEP_TEST_CLI to another build's cli.js to replay them.
 */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseOpenApi } from "./helpers/compat.js";
import { startReferenceServer } from "../src/serve.js";
import { specUrlCommands } from "../src/spec-source.js";

const CLI = process.env.LOCKSTEP_TEST_CLI ?? resolve("dist/src/cli.js");
const FORMATS = resolve("test/fixtures/formats");
const RESEND = join(FORMATS, "resend-trimmed.yaml");

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Async on purpose: the fixture HTTP server lives in this process and must keep answering. */
function lockstep(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd,
      env: { ...process.env, INIT_CWD: cwd, LOCKSTEP_TOKEN: "", ...env },
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`lockstep ${args.join(" ")} timed out\n${stdout}\n${stderr}`));
    }, 120_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", fail);
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

/** Run until stdout shows `marker`, then stop it. For serve, which runs until Ctrl-C. */
function lockstepUntil(cwd: string, args: string[], marker: string): Promise<Run> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, INIT_CWD: cwd, LOCKSTEP_TOKEN: "" } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      fail(new Error(`lockstep ${args.join(" ")} never printed ${marker}\n${stdout}\n${stderr}`));
    }, 60_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes(marker)) child.kill("SIGTERM");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", fail);
    child.on("close", (status) => {
      clearTimeout(timer);
      done({ status, stdout, stderr });
    });
  });
}

function project(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `lockstep-loud-${prefix}-`));
  mkdirSync(join(dir, ".git"));
  return dir;
}

let files: Server;
let filesUrl = "";
/** Paths the spec file server was asked for, to prove a refused URL was never requested. */
const served: string[] = [];
const notFound: { server?: Server; url: string } = { url: "" };
const toLogin: { server?: Server; url: string } = { url: "" };

function listen(server: Server): Promise<string> {
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

function close(server?: Server): Promise<void> {
  return new Promise((done) => {
    if (!server) return done();
    server.closeAllConnections();
    server.close(() => done());
  });
}

beforeAll(async () => {
  if (!process.env.LOCKSTEP_TEST_CLI) {
    const build = spawnSync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"], { encoding: "utf8" });
    if (build.status !== 0) throw new Error(`tsc failed: ${build.stdout}${build.stderr}`);
  }
  files = createServer((req, res) => {
    served.push(req.url ?? "");
    if (req.url === "/secret") {
      res.setHeader("content-type", "text/plain");
      res.end("SECRET_KEY: hunter2\n  bad: [unclosed\n");
      return;
    }
    if (req.url === "/openapi.yaml") {
      res.setHeader("content-type", "application/yaml");
      res.end(readFileSync(RESEND, "utf8"));
      return;
    }
    if (req.url === "/docs/") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end('<!doctype html><html><head><title>API docs</title></head><body><redoc spec-url="/openapi.yaml"></redoc></body></html>');
      return;
    }
    res.statusCode = 404;
    res.end("missing");
  });
  filesUrl = await listen(files);
  notFound.server = createServer((_req, res) => {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end('{"error":"not found"}');
  });
  notFound.url = await listen(notFound.server);
  // Every path 302s to /login, which answers 200 JSON: the shape of a gateway in front
  // of an API when the token is missing or the base URL is the web app.
  toLogin.server = createServer((req, res) => {
    if (req.url === "/login") {
      res.setHeader("content-type", "application/json");
      res.end('{"message":"please sign in"}');
      return;
    }
    res.statusCode = 302;
    res.setHeader("location", "/login");
    res.end();
  });
  toLogin.url = await listen(toLogin.server);
}, 120_000);

afterAll(async () => {
  await close(files);
  await close(notFound.server);
  await close(toLogin.server);
});

describe("init stub: no judgment on the placeholder", () => {
  it("check on the init stub exits 2 and names the next command", async () => {
    const dir = project("stub-check");
    const init = await lockstep(dir, ["init"]);
    expect(init.status).toBe(0);
    expect(init.stdout).toContain("No OpenAPI, Swagger, or GraphQL spec found.");
    const check = await lockstep(dir, ["check"]);
    expect(check.stdout).not.toContain("Result: PASS");
    expect(check.status).toBe(2);
    expect(check.stderr).toContain("lockstep check cannot judge:");
    expect(check.stderr).toContain("lockstep init --force");
    expect(check.stderr).toContain("lockstep check --allow-stub");
    rmSync(dir, { recursive: true, force: true });
  });

  it("audit and trust refuse the stub too", async () => {
    const dir = project("stub-audit");
    await lockstep(dir, ["init"]);
    const audit = await lockstep(dir, ["audit", "--base-url", notFound.url]);
    expect(audit.status).toBe(2);
    expect(audit.stderr).toContain("lockstep audit cannot judge:");
    const trust = await lockstep(dir, ["trust", "--base-url", notFound.url]);
    expect(trust.status).toBe(2);
    expect(trust.stderr).toContain("lockstep trust cannot judge:");
    expect(existsSync(join(dir, "lockstep-trust"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a copied stub by its marker even without lockstep.yaml", async () => {
    const dir = project("stub-copy");
    copyFileSync(resolve("examples/customer/openapi.yaml"), join(dir, "copied.yaml"));
    const check = await lockstep(dir, ["check", "copied.yaml"]);
    expect(check.status).toBe(2);
    expect(check.stderr).toContain("copied.yaml is the placeholder lockstep init wrote");
    rmSync(dir, { recursive: true, force: true });
  });

  it("inspect still prints the stub but says it is one", async () => {
    const dir = project("stub-inspect");
    await lockstep(dir, ["init"]);
    const inspect = await lockstep(dir, ["inspect"]);
    expect(inspect.status).toBe(0);
    expect(inspect.stdout).toContain("Customer API");
    expect(inspect.stderr).toContain("is the placeholder lockstep init wrote, not your API");
    rmSync(dir, { recursive: true, force: true });
  });

  it("init picks up the spec in the folder, so check is not refused", async () => {
    const dir = project("found");
    copyFileSync(RESEND, join(dir, "resend.yaml"));
    const init = await lockstep(dir, ["init"]);
    expect(init.stdout).toContain('Found OpenAPI 3.1.2 spec: resend.yaml ("Resend"');
    const yaml = readFileSync(join(dir, "lockstep.yaml"), "utf8");
    expect(yaml).toContain("spec: ./resend.yaml");
    expect(yaml).not.toContain("stub: true");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("vacuous success becomes exit 2", () => {
  it("audit right after init compares nothing and exits 2: no token, then scenarios that name no operation of the spec", async () => {
    // cold-start.md B11: "Customer API: 0 findings, 0 scenarios, mode undefined", exit 0.
    const dir = project("audit-nomode");
    copyFileSync(RESEND, join(dir, "resend.yaml"));
    await lockstep(dir, ["init"]);
    const audit = await lockstep(dir, ["audit", "--base-url", notFound.url]);
    expect(audit.status).toBe(2);
    expect(audit.stdout).toContain("Resend: cannot judge: ");
    expect(audit.stdout).not.toContain("0 findings");
    expect(audit.stderr).toContain("lockstep audit cannot judge: live audit configuration needs a token from LOCKSTEP_TOKEN");
    expect(audit.stderr).toContain("export LOCKSTEP_TOKEN=");
    // With a token the template scenarios init wrote are read, and they name an operation this spec does not have.
    const withToken = await lockstep(dir, ["audit", "--base-url", notFound.url], { LOCKSTEP_TOKEN: "x" });
    expect(withToken.status).toBe(2);
    expect(withToken.stderr).toContain("no scenario could be read");
    expect(withToken.stderr).toContain("lockstep propose");
    rmSync(dir, { recursive: true, force: true });
  });

  it("audit with scenarios but no client exits 2 and points at adapt", async () => {
    const harbor = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const server = await startReferenceServer(harbor);
    const dir = project("audit-noclient");
    writeFileSync(join(dir, "scenarios.yaml"), "name: Harbor\nscenarios:\n  - id: health\n    name: health\n    auth: false\n    steps:\n      - id: get-health\n        operation: getHealth\n        name: health\n        auth: false\n");
    writeFileSync(
      join(dir, "lockstep.yaml"),
      `name: Harbor\nmode: live\napi:\n  spec: ${JSON.stringify(resolve("examples/harbor/openapi.yaml"))}\n  baseUrl: ${server.url}\nscenarios: ./scenarios.yaml\n`,
    );
    try {
      const audit = await lockstep(dir, ["audit"], { LOCKSTEP_TOKEN: server.token });
      expect(audit.stdout).toContain("0 findings that fail the audit");
      expect(audit.stdout).toContain("No client is configured: only the API was read against the spec.");
      expect(audit.status).toBe(2);
      expect(audit.stderr).toContain("no client is configured, so no client was compared");
      expect(audit.stderr).toContain("lockstep adapt <npm-or-pypi-package>");
    } finally {
      await server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("trust never passes when every GET is a 404: exit 2 with no token, exit 1 with the missing route named once it has one", async () => {
    // cold-start.md C8: probed /things, got 404, exit 0, "spec-vs-wire 0".
    const dir = project("trust-404");
    copyFileSync(RESEND, join(dir, "resend.yaml"));
    await lockstep(dir, ["init"]);
    const bare = await lockstep(dir, ["trust", "--base-url", notFound.url, "--registry", join(dir, "none.json")]);
    expect(bare.status).toBe(2);
    expect(bare.stderr).toContain("lockstep trust cannot judge: the spec declares a credential and none is set for this target");
    const trust = await lockstep(dir, ["trust", "--base-url", notFound.url, "--registry", join(dir, "none.json")], { LOCKSTEP_TOKEN: "x" });
    expect(trust.stdout).toContain("LOCKSTEP TRUST");
    expect(trust.status).toBe(1);
    expect(trust.stdout).toContain("operations proven 0 of 4");
    expect(trust.stdout).toMatch(/LS-API-ROUTE-MISSING GET \/emails: .*observed HTTP 404/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("audit never passes when every scenario step got a 404: exit 1 with the missing route named", async () => {
    // review of #89: "Resend: 0 findings, 4 scenarios, mode live", exit 0, 48 statuses all 404.
    const dir = project("audit-404");
    copyFileSync(RESEND, join(dir, "resend.yaml"));
    await lockstep(dir, ["init"]);
    await lockstep(dir, ["propose"]);
    writeFileSync(join(dir, "lockstep.yaml"), `${readFileSync(join(dir, "lockstep.yaml"), "utf8")}\nmode: live\nincludeGenerated: true\n`);
    const audit = await lockstep(dir, ["audit", "--base-url", notFound.url, "--out", "auditout"], { LOCKSTEP_TOKEN: "x" });
    expect(audit.stdout).not.toContain("0 findings");
    expect(audit.status).toBe(1);
    expect(audit.stdout).toMatch(/critical LS-API-ROUTE-MISSING api: .*observed HTTP 404/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("trust names the 404 when the 404 page is not JSON", async () => {
    // review of #89: a text/plain 404 dropped the status, so trust said no GET "received an
    // HTTP response" and sent the user to check reachability.
    const dir = project("trust-text-404");
    copyFileSync(RESEND, join(dir, "resend.yaml"));
    const trust = await lockstep(dir, ["trust", "resend.yaml", "--base-url", filesUrl, "--registry", join(dir, "none.json")], { LOCKSTEP_TOKEN: "x" });
    expect(trust.status).toBe(1);
    expect(trust.stdout).toMatch(/LS-API-ROUTE-MISSING GET \/emails: .*observed HTTP 404/);
    expect(trust.stdout + trust.stderr).not.toContain("unreachable");
    rmSync(dir, { recursive: true, force: true });
  });

  it("trust never passes when every GET was redirected to a login page: the redirect is not followed and the 302 is the finding", async () => {
    // review of #89: "Required fields held on the GETs we ran", exit 0.
    const dir = project("trust-login");
    copyFileSync(RESEND, join(dir, "resend.yaml"));
    const trust = await lockstep(dir, ["trust", "resend.yaml", "--base-url", toLogin.url, "--registry", join(dir, "none.json")], { LOCKSTEP_TOKEN: "x" });
    expect(trust.status).toBe(1);
    expect(trust.stdout).toContain("operations proven 0 of 4");
    expect(trust.stdout).toMatch(/LS-RES-STATUS-UNDECLARED GET \/emails: .*observed status 302/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("adapt that maps nothing exits 2 and records no mapping", async () => {
    // cold-start.md B10: "adapt resend: 0/142 mapped", exit 0, registry written.
    const dir = project("adapt-zero");
    copyFileSync(RESEND, join(dir, "resend.yaml"));
    writeFileSync(join(dir, "exports.json"), JSON.stringify({ Unrelated: { ping: "fn" } }));
    const registry = join(dir, "registry.json");
    const adapt = await lockstep(dir, ["adapt", "resend", "--spec", "resend.yaml", "--exports", "exports.json", "--pkg-version", "1.0.0", "--registry", registry]);
    expect(adapt.stdout).toContain("adapt resend: 0/4 mapped");
    expect(adapt.status).toBe(2);
    expect(adapt.stderr).toContain("lockstep adapt resend --language ts");
    expect(existsSync(registry)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });

  // review of #89: init adopted schemas/common.yaml (0 operations), then check said
  // "the spec declares no operations" four times, PASS, exit 0.
  it("check on a spec with no operations and no webhooks exits 2", async () => {
    const dir = project("zero-ops");
    mkdirSync(join(dir, "schemas"));
    writeFileSync(join(dir, "schemas/common.yaml"), 'openapi: 3.0.3\ninfo: {title: Shared components, version: "1"}\npaths: {}\ncomponents:\n  schemas:\n    Id: {type: string}\n');
    const direct = await lockstep(dir, ["check", "schemas/common.yaml", "--json"]);
    expect(direct.status).toBe(2);
    expect(direct.stdout).toBe("");
    expect(direct.stderr).toContain("lockstep check cannot judge: ");
    expect(direct.stderr).toContain("the document declares no operation Lockstep can call");
    const init = await lockstep(dir, ["init"]);
    expect(init.stdout).toContain("also found schemas/common.yaml (OpenAPI 3.0.3, 0 operations), not used");
    const afterInit = await lockstep(dir, ["check"]);
    expect(afterInit.status).toBe(2);
    expect(afterInit.stdout).not.toContain("lockstep check: PASS");
    rmSync(dir, { recursive: true, force: true });
  });

  // The evidence engine judges calls, and a webhooks-only document has none: exit 2. The corpus harness
  // reads the old verdict through `check --legacy`, where such a document still passes (test/MIGRATION-pr5.md).
  it("check on a webhooks-only spec cannot judge; check --legacy keeps the corpus verdict shape", async () => {
    const dir = project("webhooks-only");
    writeFileSync(join(dir, "notifications.json"), JSON.stringify({
      openapi: "3.1.0",
      info: { title: "N", version: "1.0.0" },
      webhooks: { "payment.settled": { post: { requestBody: { content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } }, responses: { 200: { description: "ok" } } } } },
    }));
    const engine = await lockstep(dir, ["check", "notifications.json", "--json"]);
    expect(engine.status).toBe(2);
    expect(engine.stdout).toBe("");
    expect(engine.stderr).toContain("lockstep check cannot judge: ");
    const run = await lockstep(dir, ["check", "notifications.json", "--legacy", "--json"]);
    expect(run.status, run.stderr).toBe(0);
    // #77 moved check --json to the lockstep.check/v2 shape; the verdict keys the corpus reads stay.
    const verdict = JSON.parse(run.stdout) as Record<string, unknown>;
    expect(verdict.schema).toBe("lockstep.check/v2");
    expect(Object.keys(verdict)).toEqual(expect.arrayContaining(["ok", "claims", "omissions"]));
    expect(verdict.ok).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  }, 180_000);

  it("a thrown error exits 2, not 1, so CI does not read it as a finding", async () => {
    const dir = project("missing");
    const inspect = await lockstep(dir, ["inspect", "missing.yaml"]);
    expect(inspect.status).toBe(2);
    expect(inspect.stderr).toContain("missing.yaml not found");
    rmSync(dir, { recursive: true, force: true });
  });
});

// review of #89: docs/cli.md listed omissions under exit 1 for every command, while
// audit and trust refuse to start (exit 2). The docs now say so; this pins both.
describe("operations Lockstep cannot model", () => {
  const OMITTING = `openapi: 3.0.3
info: {title: Omit, version: "1"}
paths:
  /things:
    get:
      operationId: listThings
      responses: {"200": {description: ok, content: {application/json: {schema: {type: array, items: {type: string}}}}}}
    post:
      operationId: uploadThing
      requestBody: {content: {application/xml: {schema: {type: string}}}}
      responses: {"200": {description: ok}}
`;

  it("are a refusal for check above --max-omitted (exit 2), listed as omitted below it, and a refusal for trust (exit 2)", async () => {
    const dir = project("omissions");
    writeFileSync(join(dir, "spec.yaml"), OMITTING);
    const check = await lockstep(dir, ["check", "spec.yaml"]);
    expect(check.status).toBe(2);
    expect(check.stdout).toBe("");
    expect(check.stderr).toContain("lockstep check cannot judge: 1 of 2 declared operations are omitted, above --max-omitted 10%; nothing was generated or sent");
    const allowed = await lockstep(dir, ["check", "spec.yaml", "--max-omitted", "50%", "--subject", "control"]);
    expect(allowed.status, allowed.stderr).toBe(0);
    expect(allowed.stdout).toContain("1 of 2 operations proven on every subject");
    expect(allowed.stdout).toContain("1 omitted from the model");
    expect(allowed.stdout).not.toMatch(/\bverified\b/);
    const trust = await lockstep(dir, ["trust", "spec.yaml", "--base-url", notFound.url, "--registry", "none.json"]);
    expect(trust.status).toBe(2);
    expect(trust.stderr).toContain("lockstep trust cannot judge: 1 of 2 declared operations are omitted, above --max-omitted 10%; nothing was generated or sent");
    const docs = readFileSync(resolve("docs/cli.md"), "utf8");
    expect(docs).toContain("`check` lists them as omitted in its coverage and exits 2 when they exceed `--max-omitted`");
    expect(docs).toContain("`audit` and `trust` judge the live API and refuse to start on such a spec, so they exit 2");
    rmSync(dir, { recursive: true, force: true });
  }, 180_000);
});

describe("spec URLs work wherever a spec does", () => {
  it("inspect accepts an http URL", async () => {
    const dir = project("inspect-url");
    const inspect = await lockstep(dir, ["inspect", `${filesUrl}/openapi.yaml`]);
    expect(inspect.stderr).toBe("");
    expect(inspect.status).toBe(0);
    expect(inspect.stdout).toContain("Resend");
    expect(inspect.stdout).toContain("4 operations");
    rmSync(dir, { recursive: true, force: true });
  });

  it("generate accepts an http URL and keeps a source copy", async () => {
    const dir = project("generate-url");
    const generate = await lockstep(dir, ["generate", `${filesUrl}/openapi.yaml`, "--out", "kit"]);
    expect(generate.status).toBe(0);
    expect(generate.stdout).toContain("wrote ");
    expect(readFileSync(join(dir, "kit/openapi.yaml"), "utf8")).toContain("title: Resend");
    expect(existsSync(join(dir, "kit/sdk.ts"))).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  // The fixture server is on 127.0.0.1, which a project-file URL may reach only with the flag.
  it("reads api.spec as a URL from lockstep.yaml", async () => {
    const dir = project("project-url");
    writeFileSync(join(dir, "lockstep.yaml"), `name: Resend\napi:\n  spec: ${filesUrl}/openapi.yaml\n`);
    const inspect = await lockstep(dir, ["inspect", "--allow-private-spec-url"]);
    expect(inspect.status).toBe(0);
    expect(inspect.stdout).toContain("Resend");
    rmSync(dir, { recursive: true, force: true });
  });

  // review of #89: a lockstep.yaml from a pull request could make CI GET an internal address.
  it("refuses a loopback api.spec URL from lockstep.yaml without the flag", async () => {
    const dir = project("project-url-private");
    writeFileSync(join(dir, "lockstep.yaml"), `name: Resend\napi:\n  spec: ${filesUrl}/openapi.yaml\n`);
    const before = served.length;
    const inspect = await lockstep(dir, ["inspect"]);
    expect(inspect.status).toBe(2);
    expect(inspect.stderr).toContain(`api.spec in lockstep.yaml is ${filesUrl}/openapi.yaml, at 127.0.0.1: a loopback, private or link-local address.`);
    expect(inspect.stderr).toContain("--allow-private-spec-url");
    expect(served.length).toBe(before);
    // Typed on the command line, the same URL is the user's own choice.
    expect((await lockstep(dir, ["inspect", `${filesUrl}/openapi.yaml`])).status).toBe(0);
    rmSync(dir, { recursive: true, force: true });
  });

  // review of #89: a parser error quoted the first line of a fetched non-spec body.
  it("describes a fetched body it cannot read by size, not by its text", async () => {
    const dir = project("url-secret");
    const inspect = await lockstep(dir, ["inspect", `${filesUrl}/secret`]);
    expect(inspect.status).toBe(2);
    expect(inspect.stderr).toContain(`${filesUrl}/secret is not a spec Lockstep reads: unrecognized text, 37 bytes, content-type text/plain.`);
    expect(inspect.stderr).not.toContain("hunter2");
    rmSync(dir, { recursive: true, force: true });
  });

  it("never prints the password in a spec URL", async () => {
    const dir = project("url-userinfo");
    const inspect = await lockstep(dir, ["inspect", `${filesUrl.replace("http://", "http://user:PASSW0RD@")}/openapi.yaml`]);
    expect(inspect.status).toBe(2);
    expect(inspect.stderr).toContain("spec URLs with embedded credentials are not supported");
    expect(inspect.stderr).not.toContain("PASSW0RD");
    rmSync(dir, { recursive: true, force: true });
  });

  it("adapt reads a URL api.spec when --spec is not passed", async () => {
    const dir = project("adapt-url");
    writeFileSync(join(dir, "lockstep.yaml"), `name: Resend\napi:\n  spec: ${filesUrl}/openapi.yaml\n`);
    writeFileSync(join(dir, "exports.json"), JSON.stringify({ Resend: { emails: { send: "fn", get: "fn" } } }));
    const adapt = await lockstep(dir, ["adapt", "resend", "--exports", "exports.json", "--language", "ts", "--pkg-version", "6.38.1", "--registry", join(dir, "registry.json"), "--allow-private-spec-url"]);
    expect(adapt.stderr).not.toContain("was not fetched");
    expect(adapt.stdout).toContain("adapt resend:");
    rmSync(dir, { recursive: true, force: true });
  });

  it("audit names a URL api.spec it cannot read instead of a mangled path", async () => {
    const dir = project("audit-url");
    writeFileSync(join(dir, "lockstep.yaml"), `name: Resend\nmode: live\napi:\n  spec: ${filesUrl}/openapi.yaml\n`);
    const audit = await lockstep(dir, ["audit", "--base-url", notFound.url]);
    expect(audit.status).toBe(2);
    expect(audit.stderr).toContain("audit reads api.spec from a file, and api.spec is a URL");
    rmSync(dir, { recursive: true, force: true });
  });

  it("names a 404 spec URL instead of a parser error", async () => {
    const dir = project("url-404");
    const inspect = await lockstep(dir, ["inspect", `${filesUrl}/nope.yaml`]);
    expect(inspect.status).toBe(2);
    expect(inspect.stderr).toContain(`GET ${filesUrl}/nope.yaml returned HTTP 404`);
    rmSync(dir, { recursive: true, force: true });
  });

  it("run on a docs page says it is HTML and names the spec it links to", async () => {
    // cold-start.md C7: "Implicit keys need to be on a single line at line 1, column 1:".
    const dir = project("run-html");
    const run = await lockstep(dir, ["run", `${filesUrl}/docs/`]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("is an HTML page, not an API description Lockstep reads");
    expect(run.stderr).toContain(`Try: lockstep inspect ${filesUrl}/openapi.yaml`);
    expect(run.stderr).not.toContain("Implicit keys");
    // CS-02: a docs page is not a spec, so the no-spec commands are named.
    expect(run.stderr).toContain("lockstep org <name>");
    expect(run.stderr).toContain("lockstep fleet <sdk>");
    expect(run.stderr).toContain("lockstep recover");
    expect(existsSync(join(dir, "lockstep-out"))).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

/** The commands docs/cli.md says take a spec URL. The test below fails when they drift. */
const DOCS_URL_COMMANDS = (() => {
  const docs = readFileSync(resolve("docs/cli.md"), "utf8");
  const line = /Every command that reads a spec takes a path or an `http\(s\)` URL: (.+?)\. `api\.spec`/.exec(docs)?.[1] ?? "";
  return [...line.matchAll(/`([a-z-]+)[^`]*`/g)].map((match) => match[1]!);
})();

interface UrlCase {
  /** Commands to run first in the same folder, then the case itself. */
  before?: (url: string) => string[][];
  args: (url: string) => string[];
  exit: number;
  stdout?: string;
  stderr?: string;
  /** Serve runs until stopped: stop it once this line shows. */
  until?: string;
}

const URL_CASES: Record<string, UrlCase> = {
  inspect: { args: (url) => ["inspect", url], exit: 0, stdout: "Resend" },
  analyze: { args: (url) => ["analyze", url], exit: 0, stdout: '"name": "Resend"' },
  generate: { args: (url) => ["generate", url, "--out", "kit"], exit: 0, stdout: "wrote " },
  polish: { args: (url) => ["polish", url, "--out", "kit"], exit: 0, stdout: "polish accepted" },
  upgrade: { before: (url) => [["generate", url, "--out", "kit"]], args: (url) => ["upgrade", url, "--out", "kit"], exit: 0, stdout: "upgrade:" },
  check: { args: (url) => ["check", url, "--subject", "control"], exit: 0, stdout: "lockstep check: PASS" },
  // Two of the four operations take an email id no answer of this spec is typed to return; propose names them as not proposed.
  propose: { args: (url) => ["propose", url], exit: 0, stdout: "proposed 2 scenarios\noperations 2/4" },
  serve: { args: (url) => ["serve", url, "--port", "0"], exit: -1, stdout: "Resend reference server", until: "Ctrl-C" },
  trust: { args: (url) => ["trust", url, "--base-url", notFound.url, "--registry", "none.json"], exit: 2, stderr: "lockstep trust cannot judge: the spec declares a credential and none is set for this target" },
  diff: { args: (url) => ["diff", url, url], exit: 0, stdout: "Predicted API change impact" },
  regenerate: { args: (url) => ["regenerate", url, url], exit: 0, stdout: "Resend 1.5.1" },
  run: { args: (url) => ["run", url], exit: 0, stdout: "wrote " },
  ingest: { args: (url) => ["ingest", url, "--out", "ir.json"], exit: 0, stdout: "Resend: 4 operations" },
  adapt: {
    args: (url) => ["adapt", "resend", "--spec", url, "--exports", "exports.json", "--language", "ts", "--pkg-version", "1.0.0", "--registry", "registry.json"],
    exit: 0,
    stdout: "adapt resend:",
  },
};

describe("every command docs/cli.md lists reads a spec URL", () => {
  it("the docs list, the test table, and the prefetch table agree", () => {
    expect(DOCS_URL_COMMANDS.length).toBeGreaterThan(10);
    expect([...DOCS_URL_COMMANDS].sort()).toEqual(Object.keys(URL_CASES).sort());
    const prefetched = new Set([...specUrlCommands(), "run"]);
    expect(DOCS_URL_COMMANDS.filter((command) => !prefetched.has(command))).toEqual([]);
  });

  it.each(DOCS_URL_COMMANDS)("%s reads a spec URL", async (command) => {
    // review of #89: analyze and ingest resolved the URL as a path (ENOENT, "not found").
    const spec = URL_CASES[command];
    expect(spec, `no URL case for ${command}`).toBeDefined();
    const dir = project(`url-${command}`);
    writeFileSync(join(dir, "exports.json"), JSON.stringify({ Resend: { emails: { send: "fn", get: "fn" } } }));
    const url = `${filesUrl}/openapi.yaml`;
    try {
      for (const args of spec!.before?.(url) ?? []) expect((await lockstep(dir, args)).status).toBe(0);
      const run = spec!.until ? await lockstepUntil(dir, spec!.args(url), spec!.until) : await lockstep(dir, spec!.args(url));
      for (const text of [run.stdout, run.stderr]) {
        expect(text).not.toContain("not found");
        expect(text).not.toContain("ENOENT");
        expect(text).not.toContain("was not fetched");
        expect(text).not.toContain("http:/127");
      }
      if (spec!.exit >= 0) expect(run.status, run.stderr).toBe(spec!.exit);
      if (spec!.stdout) expect(run.stdout).toContain(spec!.stdout);
      if (spec!.stderr) expect(run.stderr).toContain(spec!.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("unsupported formats name themselves", () => {
  it.each([
    ["postman.json", "Postman collection v2.1.0"],
    ["traffic.har", "HAR 1.2 traffic recording"],
    ["notes.proto", "Protocol Buffers file (proto3)"],
    ["asyncapi.yaml", "AsyncAPI 2.6.0 document"],
    ["introspection.json", "GraphQL introspection result"],
    ["docs.html", "HTML page"],
  ])("inspect %s says %s and exits 2", async (file, label) => {
    const run = await lockstep(FORMATS, ["inspect", file]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain(label);
    expect(run.stderr).toContain("Lockstep reads OpenAPI 3.x, Swagger 2.0 and GraphQL SDL.");
  });
});

describe("a closed pipe", () => {
  it("inspect | head stops quietly instead of a stack trace", () => {
    // input-breadth.md PR 10: "inspect | head" crashed with an unhandled EPIPE.
    const dir = project("epipe");
    const paths = Array.from({ length: 3000 }, (_, i) => `  /items${i}:\n    get:\n      operationId: listItems${i}\n      responses: { "200": { description: ok } }`).join("\n");
    writeFileSync(join(dir, "big.yaml"), `openapi: 3.0.3\ninfo: { title: Big, version: "1" }\npaths:\n${paths}\n`);
    const run = spawnSync("bash", ["-c", `"${process.execPath}" "${CLI}" inspect big.yaml | head -1; echo "lockstep=\${PIPESTATUS[0]}" >&2`], { cwd: dir, encoding: "utf8" });
    expect(run.stdout.trim()).toBe("Big 1");
    expect(run.stderr).not.toContain("EPIPE");
    expect(run.stderr).toMatch(/lockstep=(0|2)\n/);
    rmSync(dir, { recursive: true, force: true });
  });
});
