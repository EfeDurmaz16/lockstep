// Port of test/docs-check-command.test.ts (design PR 9 section 5, step M4): the docs-check command on checkDocs,
// its kept flags and its exit codes 0, 1, 2. The command module runs in process with a runtime context built
// here, so the --base-url credential comes from the context's credential store, as bootstrap fills it.
// Changed from v1: an unreadable --cli-source now says "no command declarations found" (the inventory reads
// cobra, urfave/cli, commander, oclif, click and typer, not commander alone).
import { cpSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HARBOR_TOKEN, harborApiScript, type ApiToggle } from "../bench/criteria/check-engine/harbor-api.js";
import { parseDocsCheckArgs, run } from "../src/commands/docs-check.js";
import type { CommandContext } from "../src/commands/registry.js";
import { formatDocs, type DocsReport } from "../src/docs/report.js";
import { createRuntimeContext, type RuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/server.js";

const fixture = join(import.meta.dirname, "fixtures", "docs-check");
const HARBOR_SPEC = join(import.meta.dirname, "..", "examples", "harbor", "openapi.yaml");
const DM_FIXTURES = join(import.meta.dirname, "..", "bench", "criteria", "published-audit", "fixtures");

interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

function sink(): { stream: NodeJS.WriteStream; text: () => string } {
  let text = "";
  const stream = { write: (chunk: string | Uint8Array) => ((text += String(chunk)), true) } as unknown as NodeJS.WriteStream;
  return { stream, text: () => text };
}

async function docsCheck(args: string[], options: { cwd?: string; runtime?: RuntimeContext } = {}): Promise<Ran> {
  const cwd = options.cwd ?? fixture;
  const runtime = options.runtime ?? createRuntimeContext({ cwd, processEnv: { INIT_CWD: cwd } });
  const out = sink();
  const err = sink();
  const context: CommandContext = { command: "docs-check", argv: args, stdout: out.stream, stderr: err.stream, runtime };
  const status = await run(context);
  return { status, stdout: out.text(), stderr: err.text() };
}

describe("lockstep docs-check: flags and exit codes", () => {
  it("exits 1 on drift and prints the JSON report", async () => {
    const ran = await docsCheck(["docs", "--spec", "openapi.yaml", "--sdk", "sdk-ts", "--sdk", "py:sdk-py", "--cli", "parcel", "--cli-source", "cli", "--format", "json"]);
    expect(ran.status).toBe(1);
    const report = JSON.parse(ran.stdout) as DocsReport;
    expect(report).toMatchObject({ schema: "lockstep.docs-check/v2", version: 2 });
    expect(report.counts).toMatchObject({ drift: 5, ok: 4 });
    expect(report.examples.filter((example) => example.status === "drift").map((example) => example.id)).toEqual(expect.arrayContaining(["guides/messages.mdx:41", "guides/messages.mdx:47", "guides/messages.mdx:54"]));
  }, 120_000);

  it("exits 0 when what is judged matches, and 2 when nothing can be judged or the input is bad", async () => {
    // One file, TS SDK only: the Node example is judged and clean, the rest is not judged.
    expect((await docsCheck([join("docs", "quickstart.md"), "--sdk", "sdk-ts"])).status).toBe(0);
    const unreadable = await docsCheck(["docs", "--cli", "parcel", "--cli-source", "sdk-py"]);
    expect([unreadable.status, unreadable.stderr]).toEqual([2, expect.stringContaining("no command declarations found")]);
    expect((await docsCheck([join("docs", "quickstart.md"), "--cli", "parcel", "--cli-source", "cli"])).status).toBe(2);
    expect((await docsCheck(["docs"])).status).toBe(2);
    expect((await docsCheck(["docs", "--spec", "missing.yaml"])).status).toBe(2);
    const typo = await docsCheck(["docs", "--spec", "openapi.yaml", "--frmat", "json"]);
    expect([typo.status, typo.stderr]).toEqual([2, expect.stringContaining("unknown flag --frmat for docs-check")]);
    expect((await docsCheck(["docs", "--spec", "openapi.yaml", "--execute", "--base-url", "https://x.test"])).status).toBe(2);
    expect((await docsCheck(["docs", "--spec", "openapi.yaml", "--write", "--patch", "a.diff"])).status).toBe(2);
  }, 120_000);

  it("parses the kept v1 flags and the new flags of design 3.9", () => {
    const args = parseDocsCheckArgs([
      "docs", "--spec", "a.yaml", "--spec", "b.yaml", "--sdk", "go:sdk-go", "--cli", "acme", "--cli-source", "cli", "--host", "api.acme.test", "--execute", "--run",
      "--set", "order_id=ord_1", "--set", "url=https://x/?a=b", "--format", "github", "--out", "r.json", "--strict", "--baseline", "lockstep-baseline.json",
      "--max-pages", "300", "--delay-ms", "250", "--site-out", "site.json", "--no-agent-docs", "--patch", "fix.diff", "--config", "lockstep.yaml",
    ]);
    expect(args).toMatchObject({
      source: "docs", spec: ["a.yaml", "b.yaml"], sdks: ["go:sdk-go"], cli: "acme", cliSource: "cli", hosts: ["api.acme.test"], execute: true, run: true,
      set: { order_id: "ord_1", url: "https://x/?a=b" }, format: "github", out: "r.json", strict: true, baseline: "lockstep-baseline.json",
      maxPages: 300, delayMs: 250, siteOut: "site.json", agentDocs: false, write: false, patch: "fix.diff", config: "lockstep.yaml",
    });
    expect(parseDocsCheckArgs(["docs", "--json"]).format).toBe("json");
    expect(() => parseDocsCheckArgs(["docs", "--set", "novalue"])).toThrow(/name=value/);
    expect(() => parseDocsCheckArgs(["docs", "--max-pages", "-1"])).toThrow(/whole number/);
  });
});

/** Copy a bench fixture dir, writing *.txt files under their real names (as bench materialize does). */
function materialize(relative: string, dest: string): string {
  cpSync(join(DM_FIXTURES, relative), dest, { recursive: true });
  for (const file of readdirSync(dest, { recursive: true }) as string[]) if (file.endsWith(".txt")) renameSync(join(dest, file), join(dest, file.slice(0, -4)));
  return dest;
}

describe("lockstep docs-check --base-url: the drift-matrix DM-06 pages against a live API on a real socket", () => {
  let server: RecordingServer;
  let scratch: string;
  beforeAll(async () => {
    server = await startRecordingServer();
    scratch = mkdtempSync(join(tmpdir(), "docs-command-"));
  });
  afterAll(async () => {
    await server.close();
    rmSync(scratch, { recursive: true, force: true });
  });

  async function live(toggles: ApiToggle[], tag: string): Promise<{ ran: Ran; report: DocsReport }> {
    const dir = join(scratch, tag);
    const docs = materialize(join("docs", "api"), join(dir, "api"));
    server.reset();
    server.load(harborApiScript({ toggles }));
    const runtime = createRuntimeContext({ cwd: dir, processEnv: {} });
    runtime.creds.add("LOCKSTEP_TOKEN", HARBOR_TOKEN, { from: "env" });
    const ran = await docsCheck([docs, "--spec", HARBOR_SPEC, "--host", "api.harbor.test", "--format", "json", "--base-url", server.url], { cwd: dir, runtime });
    return { ran, report: JSON.parse(ran.stdout) as DocsReport };
  }

  it("the correct API exits 0 and each plant exits 1 with its page's example not ok", async () => {
    const clean = await live([], "clean");
    expect(clean.ran.status).toBe(0);
    expect(clean.report.examples.every((example) => example.status === "ok")).toBe(true);
    for (const [toggle, page, kind] of [["removed", "items.md", "route-gone-live"], ["rename", "order.md", "response-field-live"], ["auth", "health.md", "auth-live"]] as const) {
      const planted = await live([toggle], toggle);
      expect([toggle, planted.ran.status]).toEqual([toggle, 1]);
      expect(planted.report.examples.filter((example) => example.file === page).some((example) => example.status === "drift")).toBe(true);
      expect(planted.report.findings.map((finding) => finding.kind)).toContain(kind);
      // The token is the store's credential: it reached the API, and it is in no report and no recorded request.
      expect(planted.ran.stdout).not.toContain(HARBOR_TOKEN);
      for (const format of ["text", "markdown", "github", "json"] as const) expect(formatDocs(planted.report, format)).not.toContain(HARBOR_TOKEN);
    }
    expect(server.exchanges().some((exchange) => exchange.request.headers.some(([name, value]) => name.toLowerCase() === "authorization" && value === `Bearer ${HARBOR_TOKEN}`))).toBe(true);
    expect(server.exchanges().every((exchange) => exchange.request.method === "GET" || exchange.request.method === "HEAD")).toBe(true);
  }, 120_000);
});
