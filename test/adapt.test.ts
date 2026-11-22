import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  adaptDraft,
  adaptPublished,
  adaptPythonCommand,
  defaultRegistryPath,
  flattenExportTree,
  installPublished,
  installedPackageVersion,
  introspectNpm,
  loadRegistry,
  mapOpsToExports,
  mappedTarget,
  formatAdapt,
  matchingRegistryPackages,
  publishedInstallError,
  surfaceLagFromMappings,
  officialPolarRoutes,
  polarRouteFromOperationId,
  polarRoutesFromIds,
  readAdaptSurface,
  refuseRemotePackage,
  registryKey,
  type AdaptSurface,
  surfaceLag,
  upsertRegistry,
} from "../src/adapt.js";
import { POLAR_OFFICIAL_ROUTES } from "../bench/lab/polar-official.js";
import { POLAR_OFFICIAL_PY_ROUTES } from "../bench/lab/polar-python.js";
import { parseOpenApi } from "./helpers/compat.js";
import {
  declarationPathsFromEntry,
  declarationPathsFromPackage,
  declarationPathsFromText,
  fileNamespace,
} from "../src/adapt-declarations.js";

const JIKAN_SPEC = readFileSync(resolve("examples/jikan/openapi.yaml"), "utf8");
const TOY_SPEC = readFileSync(resolve("test/fixtures/adapt/toy.yaml"), "utf8");
const JIKAN_TREE = JSON.parse(readFileSync(resolve("test/fixtures/adapt/jikan-exports.json"), "utf8")) as {
  Jikan: { anime: "fn" };
};

describe("adapt draft", () => {
  it("maps Jikan GET /v4/anime/{id} onto Jikan.anime and emits the published adapter", () => {
    const ir = parseOpenApi("jikan", JIKAN_SPEC);
    const result = adaptPublished({
      ir,
      pkg: "jikanpy",
      language: "py",
      className: "JikanPublished",
      tree: JIKAN_TREE,
      importName: "jikanpy",
      ctor: "Jikan",
    });
    const mapped = result.mappings.find((row) => row.operationId === "getAnime");
    expect(mapped?.target).toBe("Jikan.anime");
    expect(mapped?.confidence).not.toBe("low");
    expect(mapped?.method).toBe("GET");
    expect(mapped?.path).toBe("/v4/anime/{id}");
    expect(result.source).toBe(readFileSync(resolve("examples/jikan/adapters/python.py"), "utf8"));
    expect(result.source).toContain("def getAnime(self, id: int | str, query=None):");
    expect(result.source).toContain("return self.client.anime(int(id), **(query or {}))");
  });

  it("maps Polar customers:get by path and verb onto customers.get", () => {
    const ir = parseOpenApi("polar", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const mappings = mapOpsToExports(ir, {
      customers: { get: "fn", list: "fn" },
      products: { get: "fn", list: "fn" },
    }, "ts");
    const get = mappings.find((row) => row.operationId === "customers:get");
    const list = mappings.find((row) => row.operationId === "customers:list");
    expect(get?.target).toBe("customers.get");
    expect(list?.target).toBe("customers.list");
    expect(get?.confidence).not.toBe("low");
    expect(list?.confidence).not.toBe("low");
  });

  it("regenerates the Polar official route tables from the registry", () => {
    expect(polarRouteFromOperationId("checkout-links:get", "ts")).toEqual({ resource: "checkoutLinks", get: "get" });
    expect(polarRouteFromOperationId("checkout-links:get", "py")).toEqual({ resource: "checkout_links", get: "get" });
    expect(polarRouteFromOperationId("webhooks:list_webhook_endpoints", "ts")).toEqual({
      resource: "webhooks",
      list: "listWebhookEndpoints",
    });
    expect(polarRouteFromOperationId("webhooks:list_webhook_endpoints", "py")).toEqual({
      resource: "webhooks",
      list: "list_webhook_endpoints",
    });
    expect(POLAR_OFFICIAL_ROUTES).toEqual(officialPolarRoutes("@polar-sh/sdk", "ts"));
    expect(POLAR_OFFICIAL_PY_ROUTES).toEqual(officialPolarRoutes("polar-sdk", "py"));
    expect(POLAR_OFFICIAL_ROUTES["refunds:get"]?.get).toBe("get");
    expect(POLAR_OFFICIAL_PY_ROUTES["refunds:get"]).toBeUndefined();
    expect(Object.keys(polarRoutesFromIds(["customers:get"], "ts"))).toEqual(["customers:get"]);
  });

  it("installs a local npm package in a sandbox and maps widgets:get", () => {
    const sandbox = installPublished(resolve("test/fixtures/adapt/toy-sdk"), "ts");
    const tree = introspectNpm(sandbox, "toy-sdk");
    const ir = parseOpenApi("toy", TOY_SPEC);
    const mappings = mapOpsToExports(ir, tree, "ts");
    expect(mappings.find((row) => row.operationId === "widgets:get")?.target).toBe("widgets.get");
    expect(mappings.find((row) => row.operationId === "widgets:list")?.target).toBe("widgets.list");
    expect(mappings.find((row) => row.operationId === "widgets:get")?.confidence).not.toBe("low");
    expect(mappings.find((row) => row.operationId === "widgets:list")?.confidence).not.toBe("low");
    rmSync(sandbox, { recursive: true, force: true });
  }, 60_000);

  it("never runs a package postinstall script during a sandboxed install", () => {
    const sandbox = installPublished(resolve("test/fixtures/adapt/evil-sdk"), "ts");
    const marker = join(sandbox, "node_modules", "evil-sdk", "pwned.txt");
    expect(existsSync(marker)).toBe(false);
    const tree = introspectNpm(sandbox, "evil-sdk");
    expect(Object.keys(tree)).toContain("widgets");
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses remote package URLs and writes a versioned registry", () => {
    expect(() => refuseRemotePackage("https://example.test/evil.tgz")).toThrow(/refuses remote URLs/);
    const dir = mkdtempSync(join(tmpdir(), "lockstep-registry-"));
    const path = join(dir, "registry.json");
    const ir = parseOpenApi("jikan", JIKAN_SPEC);
    const result = adaptPublished({
      ir,
      pkg: "jikanpy",
      language: "py",
      className: "JikanPublished",
      tree: JIKAN_TREE,
      importName: "jikanpy",
      ctor: "Jikan",
    });
    upsertRegistry(path, result.entry);
    const registry = loadRegistry(path);
    expect(registry.version).toBe(2);
    expect(registry.packages["py:jikanpy@unversioned"]?.mappings[0]?.target).toBe("Jikan.anime");
    expect(
      loadRegistry(defaultRegistryPath()).packages["ts:@polar-sh/sdk@1.0.0-alpha.17"]?.mappings.length,
    ).toBeGreaterThan(30);
    rmSync(dir, { recursive: true, force: true });
  });

  it("names uncovered operations when the published client lags the spec (wd-015)", () => {
    const ir = parseOpenApi("hopx-class", readFileSync(resolve("test/fixtures/adapt/toy.yaml"), "utf8"));
    const lag = surfaceLag(
      ir,
      [{ operationId: "widgets:get", method: "GET", path: "/v1/widgets/{id}", target: "widgets.get", confidence: "high" }],
      "hopx-sdk",
    );
    expect(lag.covered).toBe(1);
    expect(lag.total).toBe(3);
    expect(lag.uncovered.map((row) => `${row.method} ${row.path}`).sort()).toEqual(["GET /health", "GET /v1/widgets"]);
    const text = formatAdapt("hopx-sdk", [
      { operationId: "widgets:get", method: "GET", path: "/v1/widgets/{id}", target: "widgets.get", confidence: "high" },
      { operationId: "health", method: "GET", path: "/health", target: "", confidence: "medium" },
    ]);
    expect(text).toContain("published client covers 1 of 2 operations");
    expect(text).toContain("uncovered GET /health health");
  });

  it("reads Stripe-style class methods from declarations when the runtime tree is empty", () => {
    expect(fileNamespace("esm/resources/Customers.d.ts")).toBe("customers");
    expect(fileNamespace("esm/resources/Checkout/Sessions.d.ts")).toBe("checkout.sessions");
    const paths = declarationPathsFromPackage(resolve("test/fixtures/adapt/decl-stripe"));
    expect(paths).toEqual(expect.arrayContaining([
      "customers.retrieve",
      "customers.create",
      "customers.list",
      "paymentIntents.capture",
    ]));
    const ir = parseOpenApi("toy", TOY_SPEC);
    const mappings = mapOpsToExports(ir, {
      customers: { retrieve: "fn", list: "fn", create: "fn" },
    }, "ts");
    expect(mappings.find((row) => row.operationId === "widgets:get")).toBeTruthy();
  });

  it("reads a Fern client's lazy resource getters instead of its empty instance", () => {
    // @naturalpay/sdk 1.6.2 exposes 20 resources as prototype getters that build
    // a sub-client on first access. Enumerating an instance sees none of them,
    // which is how POST /wallets/{walletId}/default once mapped to default.fetch.
    // The fixture is that package's own declarations kept for three resources,
    // JSDoc removed, next to the error classes and the Page the old reader
    // latched onto. The spec slice is its openapi.json for the same three.
    const dir = resolve("test/fixtures/adapt/decl-fern-natural");
    const tree = introspectNpm(dir, "@naturalpay/sdk");
    const targets = flattenExportTree(tree);
    expect(targets).toEqual(
      expect.arrayContaining(["wallets.setDefault", "wallets.setAgentDefaultWallet", "parties.get", "agents.list"]),
    );
    // The error classes and the pagination Page are exported next to the client.
    // They are not the surface, and the old reader mapped operations onto them.
    expect(targets.some((path) => /Error|^fetch$|getNextPage/.test(path))).toBe(false);

    const ir = parseOpenApi("natural", readFileSync(resolve(dir, "openapi.json"), "utf8"));
    const mappings = mapOpsToExports(ir, tree, "ts");
    expect(mappings.filter((row) => mappedTarget(row)).length).toBe(mappings.length);
    const byPath = new Map(mappings.map((row) => [`${row.method} ${row.path}`, row]));
    expect(byPath.get("POST /wallets/{walletId}/default")?.target).toBe("wallets.setDefault");
    expect(byPath.get("POST /wallets/{walletId}/agents/{agentId}/default")?.target).toBe("wallets.setAgentDefaultWallet");
    expect(byPath.get("GET /parties/me")?.target).toBe("parties.get");
    expect(byPath.get("DELETE /wallets/{walletId}/agents/{agentId}")?.target).toBe("wallets.detachAgent");
    expect([...new Set(mappings.map((row) => row.confidence))]).toEqual(["high"]);
  });

  it("reads Stainless-shaped resource properties and leaves the plumbing alone", () => {
    const targets = declarationPathsFromEntry(resolve("test/fixtures/adapt/decl-stainless/index.d.ts"));
    expect(targets).toEqual(["chat.completions.create", "chat.completions.retrieve"]);
    // `logger` is an interface, not a resource, and `get`/`post` on the root are
    // the transport. Walking either invents methods the API never had.
    expect(targets.some((path) => path.startsWith("logger."))).toBe(false);
  });

  it("keeps a shared sub-client type under every property it appears on", () => {
    // Same PaymentsClient exposed under two properties. A global visited set drops
    // the second path; a path-stack keeps both.
    const paths = declarationPathsFromEntry(resolve("test/fixtures/adapt/decl-shared/index.d.ts"));
    expect(paths).toEqual(expect.arrayContaining(["live.charge", "live.refund", "test.charge", "test.refund"]));
  });

  it("walks an operation nested past any depth cap", () => {
    // No depth cap: a ten-level chain is walked in full. A silent cap at any number
    // would drop the leaf without a word, which is the bug this guards against.
    const paths = declarationPathsFromEntry(resolve("test/fixtures/adapt/decl-deep/index.d.ts"));
    const deepest = Math.max(...paths.map((path) => path.split(".").length));
    expect(deepest).toBeGreaterThanOrEqual(10);
  });

  it("refuses to draft from a package that ships no declarations", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-untyped-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "untyped-sdk", main: "index.js" }));
    writeFileSync(join(dir, "index.js"), "exports.widgets = { get() {} };\n");
    expect(() => introspectNpm(dir, "untyped-sdk")).toThrow(/untyped-sdk: unbuilt package: no TypeScript declarations/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads Slack-style nested method aliases from a Methods interface", () => {
    const paths = declarationPathsFromText(
      readFileSync(resolve("test/fixtures/adapt/decl-slack/methods.d.ts"), "utf8"),
      "methods.d.ts",
    );
    expect(paths).toEqual(expect.arrayContaining(["chat.postMessage", "chat.delete", "users.info", "users.list"]));
  });

  it("does not borrow a registry package that only shares a path with this spec", () => {
    const harbor = parseOpenApi("harbor", readFileSync(resolve("examples/harbor/openapi.yaml"), "utf8"));
    const registry = loadRegistry(defaultRegistryPath());
    expect(matchingRegistryPackages(harbor, registry)).toEqual([]);
    const polar = registry.packages["ts:@polar-sh/sdk@1.0.0-alpha.17"];
    if (!polar) throw new Error("polar registry missing");
    // Harbor and Polar both publish GET /v1/customers. Sharing a path is not coverage.
    expect(surfaceLag(harbor, polar.mappings, polar.package).covered).toBe(0);
  });

  it("scores Polar slice coverage from the adapt registry", () => {
    const ir = parseOpenApi("polar-slice", readFileSync(resolve("test/fixtures/polar-slice.yaml"), "utf8"));
    const hits = matchingRegistryPackages(ir, loadRegistry(defaultRegistryPath()));
    expect(hits.map((entry) => entry.package).sort()).toEqual(["@polar-sh/sdk", "polar-sdk"]);
    const lag = surfaceLag(ir, hits[0]!.mappings, hits[0]!.package);
    expect(lag.total).toBe(ir.source.operationCount);
    expect(lag.covered).toBeLessThan(lag.total);
    expect(lag.uncovered.some((row) => row.path === "/v1/health")).toBe(true);
  });

  it("does not write a path/verb-only fortune map into the adapter (F18)", () => {
    const ir = parseOpenApi("paykit", readFileSync(resolve("experiments/dogfood/scratch-maint/openapi.json"), "utf8"));
    const tree = {
      cli: { sessions: { store: { list: "fn" as const, get: "fn" as const } } },
      store: { get: "fn" as const, list: "fn" as const },
    };
    const result = adaptPublished({
      ir,
      pkg: "@solana/pay-kit",
      language: "ts",
      className: "PayKitPlaygroundPublished",
      tree,
    });
    const byPath = new Map(result.mappings.map((row) => [row.path, row]));
    for (const path of ["/api/v1/fortune", "/api/v1/joke", "/api/v1/stream", "/api/v1/quote/{symbol}"]) {
      const row = byPath.get(path);
      expect(row?.target).toBe("");
      expect(row?.confidence).toBe("low");
      expect(row?.suggestion).toBeTruthy();
    }
    expect(byPath.get("/api/v1/fortune")?.suggestion).toBe("cli.sessions.store.list");
    expect(result.source).not.toContain("store.list");
    expect(result.source).not.toContain("store.get");
    const lag = surfaceLagFromMappings("@solana/pay-kit", result.mappings);
    expect(lag.covered).toBe(0);
    expect(lag.total).toBe(5);
    const summarize = result.mappings.find((row) => row.path === "/api/v1/summarize");
    expect(summarize?.target).toBe("");
    const text = formatAdapt("@solana/pay-kit", result.mappings);
    expect(text).toContain("0/5 mapped");
    expect(text).toContain("suggested GET /api/v1/fortune → cli.sessions.store.list (low)");
  });

  it("spawns Python through the floor helper, never bare python3 (F16)", () => {
    const install = adaptPythonCommand(["-m", "pip", "install", "solana-pay-kit"]);
    const introspect = adaptPythonCommand(["-c", "print(1)"]);
    expect(install.command).not.toBe("python3");
    expect(introspect.command).not.toBe("python3");
    expect(install.command).toBe("uv");
    expect(install.args[0]).toBe("run");
    expect(install.args).toContain("--python");
    expect(introspect.command).toBe("uv");
    expect(introspect.args).toContain("--python");
  });

  it("introspects --from-dir from declarations when dist is missing (F15)", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-unbuilt-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "unbuilt-sdk",
        exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
      }),
    );
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "src", "index.d.ts"),
      `export declare class Widgets {
  get(id: string): Promise<unknown>;
  list(): Promise<unknown>;
}
`,
    );
    const tree = introspectNpm(dir, "unbuilt-sdk");
    expect(flattenExportTree(tree)).toEqual(expect.arrayContaining(["widgets.get", "widgets.list"]));
    rmSync(dir, { recursive: true, force: true });
  });

  it("names an unbuilt checkout when there is no dist and no declarations (F15)", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-nodist-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "empty-sdk",
        exports: { ".": "./dist/index.js" },
      }),
    );
    expect(() => introspectNpm(dir, "empty-sdk")).toThrow(/unbuilt|no dist|declaration/i);
    try {
      introspectNpm(dir, "empty-sdk");
    } catch (error) {
      expect(String(error)).not.toMatch(/MODULE_NOT_FOUND/);
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("points at --from-dir when the registry has no matching distribution (F17)", () => {
    const pip = publishedInstallError(
      "ERROR: No matching distribution found for solana-pay-kit (from versions: none)\n" + "hint\n".repeat(40),
      "py",
    );
    expect(pip.message).toMatch(/--from-dir|not on the registry/);
    expect(pip.message.length).toBeLessThan(200);
    expect(pip.message).not.toMatch(/from versions/);
    const npm = publishedInstallError("npm ERR! code E404\nnpm ERR! 404 Not Found - GET https://registry.npmjs.org/nope", "ts");
    expect(npm.message).toMatch(/--from-dir|not on the registry/);
  });

  it("keeps honest PayKit static exports at 0/5 (F19)", () => {
    const ir = parseOpenApi("paykit", readFileSync(resolve("experiments/dogfood/scratch-maint/openapi.json"), "utf8"));
    const tree = JSON.parse(readFileSync(resolve("experiments/dogfood/scratch-maint/static-exports-ts.json"), "utf8"));
    const mappings = mapOpsToExports(ir, tree, "ts");
    expect(mappings.filter((row) => row.target).length).toBe(0);
    expect(surfaceLagFromMappings("@solana/pay-kit", mappings)).toEqual(
      expect.objectContaining({ covered: 0, total: 5 }),
    );
  });
});

describe("adapt records the installed version", () => {
  it("reads an npm sandbox, a python sandbox, and refuses a mismatched manifest", () => {
    const npmSandbox = mkdtempSync(join(tmpdir(), "lockstep-npm-version-"));
    mkdirSync(join(npmSandbox, "node_modules", "@polar-sh", "sdk"), { recursive: true });
    writeFileSync(
      join(npmSandbox, "node_modules", "@polar-sh", "sdk", "package.json"),
      JSON.stringify({ name: "@polar-sh/sdk", version: "1.0.0-alpha.17" }),
    );
    expect(installedPackageVersion(npmSandbox, "@polar-sh/sdk", "ts")).toBe("1.0.0-alpha.17");

    mkdirSync(join(npmSandbox, "node_modules", "impostor"), { recursive: true });
    writeFileSync(
      join(npmSandbox, "node_modules", "impostor", "package.json"),
      JSON.stringify({ name: "other-sdk", version: "9.9.9" }),
    );
    expect(installedPackageVersion(npmSandbox, "impostor", "ts")).toBeUndefined();

    const pySandbox = mkdtempSync(join(tmpdir(), "lockstep-py-version-"));
    mkdirSync(join(pySandbox, "polar_sdk-1.0.0a17.dist-info"), { recursive: true });
    expect(installedPackageVersion(pySandbox, "polar-sdk", "py")).toBe("1.0.0a17");
    expect(installedPackageVersion(pySandbox, "jikanpy", "py")).toBeUndefined();
  });

  it("carries the version onto the registry entry so audit can bind it", () => {
    const ir = parseOpenApi("jikan", JIKAN_SPEC);
    const entry = adaptPublished({
      ir,
      pkg: "jikanpy",
      language: "py",
      className: "JikanPublished",
      tree: JIKAN_TREE,
      importName: "jikanpy",
      ctor: "Jikan",
      version: "4.3.2",
    }).entry;
    expect(entry.version).toBe("4.3.2");
    const registryPath = join(mkdtempSync(join(tmpdir(), "lockstep-version-registry-")), "registry.json");
    expect(upsertRegistry(registryPath, entry).packages["py:jikanpy@4.3.2"]?.version).toBe("4.3.2");
  });

  it("stamps the entry the adapt command writes with the installed version", () => {
    const sandbox = mkdtempSync(join(tmpdir(), "lockstep-adapt-wiring-"));
    mkdirSync(join(sandbox, "jikanpy-9.9.9.dist-info"), { recursive: true });
    const draft = adaptDraft({
      ir: parseOpenApi("jikan", JIKAN_SPEC),
      pkg: "jikanpy",
      language: "py",
      className: "JikanPublished",
      surface: { tree: JIKAN_TREE, installRoot: sandbox },
      importName: "jikanpy",
      ctor: "Jikan",
      // The install is readable, so the flag must not restamp it.
      versionFlag: "0.0.0",
    });
    expect(draft.version).toBe("9.9.9");
    expect(draft.entry.version).toBe("9.9.9");
    const path = join(mkdtempSync(join(tmpdir(), "lockstep-adapt-wiring-registry-")), "registry.json");
    expect(upsertRegistry(path, draft.entry).packages["py:jikanpy@9.9.9"]?.version).toBe("9.9.9");

    // No install to read: the flag fills the gap instead of leaving the mapping unversioned.
    const flagOnly = adaptDraft({
      ir: parseOpenApi("jikan", JIKAN_SPEC),
      pkg: "jikanpy",
      language: "py",
      className: "JikanPublished",
      surface: { tree: JIKAN_TREE },
      importName: "jikanpy",
      ctor: "Jikan",
      versionFlag: "4.3.2",
    });
    expect(flagOnly.entry.version).toBe("4.3.2");
    expect(adaptDraft({
      ir: parseOpenApi("jikan", JIKAN_SPEC),
      pkg: "jikanpy",
      language: "py",
      className: "JikanPublished",
      surface: { tree: JIKAN_TREE },
      importName: "jikanpy",
      ctor: "Jikan",
    }).version).toBeUndefined();
    rmSync(sandbox, { recursive: true, force: true });
  });

  // The adapt command reads its exports through readAdaptSurface and stamps the version off
  // the surface it got back, so this drives the same two objects the CLI wires together.
  it("stamps a real sandbox install and leaves an exports file to the flag", () => {
    const exportsFile = join(mkdtempSync(join(tmpdir(), "lockstep-adapt-exports-")), "exports.json");
    writeFileSync(exportsFile, JSON.stringify({ widgets: { get: "fn", list: "fn" } }));
    const fromFile = readAdaptSurface({ pkg: "toy-sdk", language: "ts", exportsFile });
    expect(fromFile.installRoot).toBeUndefined();

    const sandbox = installPublished(resolve("test/fixtures/adapt/toy-sdk"), "ts");
    const fromInstall = readAdaptSurface({ pkg: "toy-sdk", language: "ts", installDir: sandbox });
    expect(fromInstall.installRoot).toBe(sandbox);
    expect(Object.keys(fromInstall.tree)).toContain("widgets");

    const ir = parseOpenApi("toy", TOY_SPEC);
    const draft = (surface: AdaptSurface, versionFlag?: string) =>
      adaptDraft({ ir, pkg: "toy-sdk", language: "ts", className: "ToyPublished", surface, versionFlag });
    // Read off the install, and the flag cannot restamp it.
    expect(draft(fromInstall).entry.version).toBe("1.0.0");
    expect(draft(fromInstall, "9.9.9").entry.version).toBe("1.0.0");
    // No install behind an exports file, so the mapping stays unversioned until the flag fills it.
    expect(draft(fromFile).entry.version).toBeUndefined();
    expect(draft(fromFile, "1.0.0").entry.version).toBe("1.0.0");
    rmSync(sandbox, { recursive: true, force: true });
  }, 60_000);

  it("keeps two builds of one package name apart instead of merging them", () => {
    const ir = parseOpenApi("jikan", JIKAN_SPEC);
    const draft = (language: "ts" | "py", version: string) =>
      adaptPublished({
        ir,
        pkg: "twin-sdk",
        language,
        className: "TwinPublished",
        tree: JIKAN_TREE,
        importName: "jikanpy",
        ctor: "Jikan",
        version,
      }).entry;
    const path = join(mkdtempSync(join(tmpdir(), "lockstep-twin-registry-")), "registry.json");
    upsertRegistry(path, draft("py", "1.0.0"));
    const registry = upsertRegistry(path, draft("ts", "2.0.0"));
    expect(Object.keys(registry.packages).sort()).toEqual(["py:twin-sdk@1.0.0", "ts:twin-sdk@2.0.0"]);
    expect(registry.packages[registryKey({ package: "twin-sdk", language: "py", version: "1.0.0" })]?.language)
      .toBe("py");
  });

  // The adapt flags are only wired together inside src/cli.ts, so drive the real command.
  // A flag missing from VALUE_FLAGS exits 2, and a flag that never reaches adaptDraft leaves
  // the mapping unversioned, which audit then reports as unavailable.
  it("records --pkg-version through the real adapt command", () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-adapt-cli-"));
    copyFileSync(resolve("examples/jikan/openapi.yaml"), join(dir, "openapi.yaml"));
    copyFileSync(resolve("test/fixtures/adapt/jikan-exports.json"), join(dir, "exports.json"));
    // Build first: the command under test is the compiled cli, and a stale dist would
    // grade a version of the wiring that is no longer in src.
    const build = spawnSync(
      process.execPath,
      [resolve("node_modules/typescript/bin/tsc"), "-p", "tsconfig.build.json"],
      { cwd: resolve("."), encoding: "utf8" },
    );
    if (build.status !== 0) throw new Error(`tsc failed: ${build.stdout}${build.stderr}`);
    const run = spawnSync(
      process.execPath,
      [
        resolve("dist/src/cli.js"),
        "adapt",
        "jikanpy",
        "--spec",
        "openapi.yaml",
        "--exports",
        "exports.json",
        "--language",
        "py",
        "--import",
        "jikanpy",
        "--ctor",
        "Jikan",
        "--pkg-version",
        "4.3.2",
        "--out",
        "adapters/python.py",
        "--registry",
        "registry.json",
      ],
      { cwd: dir, encoding: "utf8", env: { ...process.env, INIT_CWD: dir } },
    );
    expect(run.stderr).not.toMatch(/unknown flag/);
    expect(run.status).toBe(0);
    expect(loadRegistry(join(dir, "registry.json")).packages["py:jikanpy@4.3.2"]?.version).toBe("4.3.2");
    // The version was recorded, so the command must not also print the advice for recording it.
    expect(run.stderr).not.toMatch(/--pkg-version <exact>/);
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  it("re-keys a registry written under the old package-name key", () => {
    const path = join(mkdtempSync(join(tmpdir(), "lockstep-legacy-registry-")), "registry.json");
    writeFileSync(
      path,
      `${JSON.stringify({
        version: 1,
        updated: "2026-08-30",
        packages: { jikanpy: { package: "jikanpy", language: "py", version: "4.3.2", mappings: [] } },
      })}\n`,
    );
    expect(Object.keys(loadRegistry(path).packages)).toEqual(["py:jikanpy@4.3.2"]);
  });
});
