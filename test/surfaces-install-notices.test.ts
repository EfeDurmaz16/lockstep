// The notices `lockstep generate` prints after it writes a kit (design-pr7 stage m2): whether publish.npm.name
// already belongs to another repository, through the runtime's network against a loopback registry, and how many
// recorded outputs are stale. The registry answers here come from a real local server, never a mocked fetch.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { checkPublishName, run, staleRecordingsIn } from "../src/commands/generate.js";
import type { RuntimeContext } from "../src/runtime/context.js";
import { startRecordingServer, type RecordingServer, type Script } from "../src/wirekit/index.js";
import { loopbackContext, registryEndpoints } from "./fixtures/org/scripts.js";

const ROOT = resolve(".");
const HARBOR = join(ROOT, "examples/harbor/openapi.yaml");
const scratch = mkdtempSync(join(tmpdir(), "surfaces-install-notices-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

const notFound: Script = { steps: [], fallback: { status: 404, body: { text: "not found" } } };
function npmDocument(name: string, repository: string | undefined, delayMs = 0): Script {
  const version = { name, version: "1.0.0", ...(repository ? { repository: { type: "git", url: repository } } : {}) };
  return {
    steps: [{
      match: { path: `/${name.replace("/", "%2f")}` },
      ...(delayMs ? { delayMs } : {}),
      respond: [{ status: 200, body: { json: { name, "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": version }, time: { "1.0.0": "2026-01-01T00:00:00.000Z" } } } }],
    }],
    fallback: { status: 404, body: { text: "not found" } },
  };
}

async function withRegistry<T>(script: Script, body: (runtime: RuntimeContext, server: RecordingServer) => Promise<T>): Promise<T> {
  const server = await startRecordingServer();
  server.load(script);
  const runtime = loopbackContext(registryEndpoints(server.url), { cacheDir: mkdtempSync(join(scratch, "cache-")) });
  try {
    return await body(runtime, server);
  } finally {
    await server.close();
  }
}

describe("the npm name check", () => {
  it("asks nothing when the project sets no npm name", async () => {
    await withRegistry(notFound, async (runtime, server) => {
      expect(await checkPublishName(runtime, undefined)).toBeUndefined();
      expect(await checkPublishName(runtime, { repository: "https://github.com/acme/harbor" })).toBeUndefined();
      expect(server.exchanges()).toEqual([]);
    });
  });

  it("names a package published from another repository, and stays quiet for the project's own or a free name", async () => {
    await withRegistry(npmDocument("harbor-kit", "git+https://github.com/someone-else/harbor.git"), async (runtime) => {
      const check = await checkPublishName(runtime, { repository: "https://github.com/acme/harbor", npm: { name: "harbor-kit" } });
      expect(check?.verdict).toBe("taken");
      expect(check?.notice).toBe("publish: npm name harbor-kit is already published from git+https://github.com/someone-else/harbor.git, not from publish.repository (https://github.com/acme/harbor). The kit's install lines name it; pick a name this project owns.");
      expect((await checkPublishName(runtime, { npm: { name: "harbor-kit" } }))?.notice).toContain("and publish.repository is not set");
    });
    await withRegistry(npmDocument("harbor-kit", "https://github.com/Acme/Harbor"), async (runtime) => {
      expect(await checkPublishName(runtime, { repository: "https://github.com/acme/harbor", npm: { name: "harbor-kit" } })).toEqual({ name: "harbor-kit", verdict: "ours" });
    });
    await withRegistry(notFound, async (runtime) => {
      expect(await checkPublishName(runtime, { repository: "https://github.com/acme/harbor", npm: { name: "@acme/harbor" } })).toEqual({ name: "@acme/harbor", verdict: "free" });
    });
  });

  it("says not checked, and never fails, when the registry does not answer or names no repository", async () => {
    const down: Script = { steps: [], fallback: { status: 503, body: { text: "unavailable" } } };
    await withRegistry(down, async (runtime) => {
      const check = await checkPublishName(runtime, { npm: { name: "harbor-kit" } });
      expect(check).toEqual({ name: "harbor-kit", verdict: "unchecked", notice: "publish: npm name harbor-kit not checked (the registry did not answer)." });
    });
    await withRegistry(npmDocument("harbor-kit", "https://gitlab.com/acme/harbor"), async (runtime) => {
      expect((await checkPublishName(runtime, { repository: "https://github.com/acme/harbor", npm: { name: "harbor-kit" } }))?.verdict).toBe("unchecked");
    });
    await withRegistry(npmDocument("harbor-kit", "https://github.com/x/y", 2_000), async (runtime) => {
      const started = Date.now();
      const check = await checkPublishName(runtime, { npm: { name: "harbor-kit" } }, { totalMs: 200 });
      expect(check?.verdict).toBe("unchecked");
      expect(Date.now() - started).toBeLessThan(1_500);
    });
  });
});

describe("lockstep generate", () => {
  async function generate(argv: string[], runtime: RuntimeContext): Promise<{ stderr: string; exitCode: typeof process.exitCode }> {
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    vi.spyOn(process.stdout, "write").mockImplementation((() => true) as typeof process.stdout.write);
    await run({ command: "generate", argv, stdout: process.stdout, stderr: process.stderr, runtime });
    const exitCode = process.exitCode;
    vi.restoreAllMocks();
    return { stderr: written.join(""), exitCode };
  }

  it("prints no new notice for harbor without a publish name, and asks the network nothing", async () => {
    await withRegistry(notFound, async (runtime, server) => {
      const out = join(scratch, "harbor-plain");
      const { stderr } = await generate([HARBOR, "--out", out, "--skip-gates"], runtime);
      expect(stderr).not.toMatch(/^publish:|^examples:/m);
      expect(server.exchanges()).toEqual([]);
    });
  });

  it("prints the taken-name notice for a project whose npm name another repository publishes, and fails --strict", async () => {
    const project = mkdtempSync(join(scratch, "project-"));
    cpSync(HARBOR, join(project, "openapi.yaml"));
    writeFileSync(join(project, "lockstep.yaml"), "api:\n  spec: openapi.yaml\npublish:\n  repository: https://github.com/acme/harbor\n  npm:\n    name: harbor-kit\n");
    await withRegistry(npmDocument("harbor-kit", "https://github.com/someone-else/harbor"), async (runtime, server) => {
      const config = ["--config", join(project, "lockstep.yaml"), "--out", join(project, "kit"), "--skip-gates"];
      const plain = await generate(config, runtime);
      expect(plain.stderr).toContain("publish: npm name harbor-kit is already published from https://github.com/someone-else/harbor");
      expect(plain.exitCode).toBeFalsy();
      expect(server.exchanges().length).toBeGreaterThan(0);
      vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
        throw new Error(`process.exit(${code})`);
      }) as typeof process.exit);
      const strict = await generate([...config, "--strict"], runtime);
      expect(strict.stderr).toContain("publish: npm name harbor-kit is already published");
      expect(strict.exitCode).toBe(1);
    });
  });
});

describe("stale recordings", () => {
  it("counts recordings whose contract digest is not the operation's current one", async () => {
    const kit = join(scratch, "harbor-plain");
    const lock = JSON.parse(readFileSync(join(kit, "lockstep.lock"), "utf8")) as { graph: string; units: Record<string, { kind: string; route?: string; contract: string }> };
    const operations = Object.values(lock.units).filter((unit) => unit.kind === "operation" && unit.route);
    const [first, second] = operations;
    // A catalog as parseCatalog reads it: every entry has an id, an operation, values and files.
    const entry = (id: string, operation: string) => ({ id, operation, values: {}, files: {} });
    const catalog = { schema: "lockstep.examples/1", graph: lock.graph, entries: [entry("a", first!.route!), entry("b", second!.route!), entry("c", "GET /gone")] };
    const copy = mkdtempSync(join(scratch, "stale-"));
    cpSync(join(kit, "lockstep.lock"), join(copy, "lockstep.lock"));
    mkdirSync(join(copy, "examples"), { recursive: true });
    writeFileSync(join(copy, "examples/catalog.yaml"), `# header one\n# header two\n${JSON.stringify(catalog, null, 2)}\n`);
    const recording = (id: string, contract: string) => ({ example: id, contract, request: { method: "GET", path: "/", query: "" }, status: 200, result: null });
    writeFileSync(join(copy, "examples/recordings.json"), JSON.stringify({
      schema: "lockstep.recordings/1",
      graph: lock.graph,
      entries: { a: recording("a", first!.contract), b: recording("b", `sha256:${"0".repeat(64)}`), c: recording("c", first!.contract) },
    }));
    expect(await staleRecordingsIn(copy)).toEqual({ stale: 2, total: 3 });
    // A kit with no recordings file, or a catalog of another graph, gives no count at all.
    expect(await staleRecordingsIn(kit)).toBeUndefined();
    writeFileSync(join(copy, "examples/catalog.yaml"), JSON.stringify({ ...catalog, graph: "sha256:other" }));
    expect(await staleRecordingsIn(copy)).toBeUndefined();
  });
});
