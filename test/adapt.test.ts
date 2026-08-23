import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  adaptPublished,
  defaultRegistryPath,
  installPublished,
  introspectNpm,
  loadRegistry,
  mapOpsToExports,
  formatAdapt,
  matchingRegistryPackages,
  surfaceLagFromMappings,
  officialPolarRoutes,
  polarRouteFromOperationId,
  polarRoutesFromIds,
  refuseRemotePackage,
  surfaceLag,
  upsertRegistry,
} from "../src/adapt.js";
import { POLAR_OFFICIAL_ROUTES } from "../src/polar-official.js";
import { POLAR_OFFICIAL_PY_ROUTES } from "../src/polar-python.js";
import { parseOpenApi } from "../src/parse.js";
import { declarationPathsFromPackage, declarationPathsFromText, fileNamespace } from "../src/adapt-declarations.js";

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
    expect(registry.version).toBe(1);
    expect(registry.packages.jikanpy?.mappings[0]?.target).toBe("Jikan.anime");
    expect(loadRegistry(defaultRegistryPath()).packages["@polar-sh/sdk"]?.mappings.length).toBeGreaterThan(30);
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

  it("reads Slack-style nested method aliases from a Methods interface", () => {
    const paths = declarationPathsFromText(
      readFileSync(resolve("test/fixtures/adapt/decl-slack/methods.d.ts"), "utf8"),
      "methods.d.ts",
    );
    expect(paths).toEqual(expect.arrayContaining(["chat.postMessage", "chat.delete", "users.info", "users.list"]));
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
