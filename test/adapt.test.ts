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
  officialPolarRoutes,
  polarRouteFromOperationId,
  polarRoutesFromIds,
  refuseRemotePackage,
  upsertRegistry,
} from "../src/adapt.js";
import { POLAR_OFFICIAL_ROUTES } from "../src/polar-official.js";
import { POLAR_OFFICIAL_PY_ROUTES } from "../src/polar-python.js";
import { parseOpenApi } from "../src/parse.js";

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
    expect(mappings.find((row) => row.operationId === "customers:get")?.target).toBe("customers.get");
    expect(mappings.find((row) => row.operationId === "customers:list")?.target).toBe("customers.list");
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
});
