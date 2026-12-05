import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { kitIdentity } from "../src/client/identity.js";
import { asyncClientClassName, clientClassName, kitVersion } from "../src/legacy-emit/plan.js";
import { packageNames } from "../src/package-artifacts.js";
import { GO_KEYWORDS, GO_PREDECLARED, STDLIB_IMPORTS } from "../src/client/targets/registry.js";
/** The product rule src/kit-brand.ts applied before the identity replaced it (m1-switch deleted it), kept as the reference. */
function productNameFor(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  while (words.length > 1 && ["api", "apis", "rest", "http", "documentation", "docs", "reference", "specification", "spec", "openapi"].includes(words.at(-1)!.toLowerCase())) words.pop();
  return words.join(" ") || "API";
}
import { graphFromV1, literalGraph, requires } from "./support/graph-literal.js";
/** The Go package rule src/go/names.ts applied before the identity replaced it (flip-go deleted it), kept as the reference. */
function goWords(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}
function goPackageName(apiName: string): string {
  const words = goWords(apiName).filter((word) => !["api", "rest", "openapi", "sdk", "service", "the"].includes(word) && !/^v\d+$/.test(word));
  let name = (words.length ? words : goWords(apiName)).join("").replace(/[^a-z0-9]/g, "");
  if (!name) name = "client";
  if (/^[0-9]/.test(name)) name = `api${name}`;
  if (GO_KEYWORDS.has(name) || GO_PREDECLARED.has(name) || STDLIB_IMPORTS.has(name)) name = `${name}api`;
  return name;
}
/** The module path rule src/go/emit.ts applied (flip-go deleted it), kept as the reference, without a repository. */
function goModulePath(pkg: string, version: string): string {
  const major = Number(/^v?(\d+)\./.exec(version.trim())?.[1] ?? "0");
  return `example.com/${pkg}${major >= 2 ? `/v${major}` : ""}`;
}

import { parseV1 } from "./support/parse-v1/index.js";

const ROOT = join(import.meta.dirname, "..");

function titled(title: string, version = "1.0.0") {
  return literalGraph({ title, version, operations: [{ method: "get", path: "/things", operationId: "listThings" }] });
}

describe("kitIdentity", () => {
  test("a title ending in API drops it: one credential name, LEDGERLINE_API_KEY, on the bench trap", () => {
    const file = join(ROOT, "bench/data/traps/title-api.yaml");
    const identity = kitIdentity(graphFromV1(file, readFileSync(file, "utf8")), {});
    expect(identity).toMatchObject({
      product: "Ledgerline",
      slug: "ledgerline",
      envPrefix: "LEDGERLINE",
      credentialEnv: "LEDGERLINE_API_KEY",
      baseUrlEnv: "LEDGERLINE_BASE_URL",
      extraCredentialEnv: {},
      cliEnv: { profile: "LEDGERLINE_PROFILE", configDir: "LEDGERLINE_CONFIG_DIR", debug: "LEDGERLINE_DEBUG" },
      // Package names keep today's rule: the whole title, so an existing package keeps its name.
      packages: { npm: "ledgerline-api", pypi: "ledgerline-api", pyImport: "ledgerline_api", goPackage: "ledgerline", goModule: "example.com/ledgerline" },
      bins: { cli: "ledgerline-api", mcp: "ledgerline-api-mcp" },
      clientClass: { ts: "LedgerlineClient", python: "LedgerlineClient", pythonAsync: "AsyncLedgerlineClient", go: "Client" },
      // "2026-11" is not a package version.
      version: "0.1.0",
      userAgent: { ts: "ledgerline-ts/0.1.0", python: "ledgerline-python/0.1.0", go: "ledgerline-go/0.1.0", cli: "ledgerline-cli/0.1.0", mcp: "ledgerline-mcp/0.1.0" },
    });
    // Not one other env name on any surface: every env name the identity holds is distinct and starts with the prefix.
    const names = [identity.credentialEnv, identity.baseUrlEnv, ...Object.values(identity.cliEnv)];
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((name) => name.startsWith("LEDGERLINE_"))).toBe(true);
  });

  test("a title that starts with digits gets an env prefix that can be a shell variable", () => {
    const identity = kitIdentity(titled("1Password Connect"));
    expect(identity).toMatchObject({
      product: "1Password Connect",
      slug: "1password-connect",
      envPrefix: "API_1PASSWORD_CONNECT",
      credentialEnv: "API_1PASSWORD_CONNECT_API_KEY",
      baseUrlEnv: "API_1PASSWORD_CONNECT_BASE_URL",
      packages: { npm: "1password-connect", pyImport: "_1password_connect", goPackage: "api1passwordconnect" },
      clientClass: { ts: "Api1PasswordConnectClient" },
    });
  });

  test("a client class never takes the name of a runtime client base it extends", () => {
    // Sentry's title "API Reference" spelled APIClient, and its async twin AsyncAPIClient is the Python runtime's base:
    // the kit's _client.py could not import the base and declare the class under one spelling.
    expect(kitIdentity(titled("API Reference")).clientClass).toEqual({ ts: "ApiClient", python: "ApiClient", pythonAsync: "AsyncApiClient", go: "Client" });
    expect(kitIdentity(titled("Sync API Client")).clientClass).toMatchObject({ ts: "SyncApiClient", pythonAsync: "AsyncSyncApiClient" });
    // BaseClient is the TypeScript runtime's base.
    expect(kitIdentity(titled("Base")).clientClass).toMatchObject({ ts: "BaseApiClient", python: "BaseApiClient" });
    expect(kitIdentity(titled("Harbor")).clientClass.ts).toBe("HarborClient");
  });

  test("a tokenEnv override names the credential; a LOCKSTEP_ tokenEnv is the project default and counts as unset", () => {
    expect(kitIdentity(titled("Ledgerline API"), { tokenEnv: "LEDGER_TOKEN" })).toMatchObject({ credentialEnv: "LEDGER_TOKEN", baseUrlEnv: "LEDGERLINE_BASE_URL" });
    expect(kitIdentity(titled("Harbor"), { tokenEnv: "LOCKSTEP_TOKEN" }).credentialEnv).toBe("HARBOR_API_KEY");
    expect(kitIdentity(titled("Harbor"), { tokenEnv: "LOCKSTEP_HARBOR" }).credentialEnv).toBe("HARBOR_API_KEY");
    expect(kitIdentity(titled("Harbor"), { tokenEnv: "not-an-env-name" }).credentialEnv).toBe("HARBOR_API_KEY");
  });

  test("an AND requirement gives the schemes sent beside the primary one their own env names, and nothing else does", () => {
    const graph = literalGraph({
      title: "Acme Pay",
      schemes: {
        bearer: { kind: "bearer" },
        accountId: { kind: "apiKey", in: "header", name: "X-Account" },
        api_key: { kind: "apiKey", in: "header", name: "X-Api-Key" },
        oauth: { kind: "oauth2", flows: {} },
      },
      defaultAuth: [requires("bearer"), requires("oauth", "api_key")],
      operations: [
        { method: "get", path: "/charges", operationId: "listCharges" },
        { method: "post", path: "/charges", operationId: "createCharge", auth: [requires("bearer", "accountId"), requires("bearer", "api_key")] },
      ],
    });
    const identity = kitIdentity(graph);
    expect(identity.credentialEnv).toBe("ACME_PAY_API_KEY");
    // `api_key` would be ACME_PAY_API_KEY, the credential itself, so it takes the next free name. The oauth AND cannot be sent.
    expect(identity.extraCredentialEnv).toEqual({ accountId: "ACME_PAY_ACCOUNT_ID", api_key: "ACME_PAY_API_KEY_2" });
    expect(kitIdentity(literalGraph({ title: "Solo", schemes: { bearer: { kind: "bearer" } }, defaultAuth: [requires("bearer")], operations: [] })).extraCredentialEnv).toEqual({});
  });

  test("publish settings and a version flag outrank the derived names", () => {
    const identity = kitIdentity(titled("Harbor", "2.3.0"), {
      publish: { envPrefix: "HBR", repository: "https://github.com/acme/harbor-sdk.git", npm: { name: "@acme/harbor", bin: "hbr" }, pypi: { distribution: "acme-harbor", import: "acme.harbor" } },
      version: "3.0.0",
    });
    expect(identity).toMatchObject({
      envPrefix: "HBR",
      credentialEnv: "HBR_API_KEY",
      packages: { npm: "@acme/harbor", pypi: "acme-harbor", pyImport: "acme.harbor", goModule: "github.com/acme/harbor-sdk/go/v3", goPackage: "harbor" },
      bins: { cli: "hbr", mcp: "hbr-mcp" },
      version: "3.0.0",
    });
    expect(kitIdentity(titled("Harbor", "2.3.0")).version).toBe("2.3.0");
    expect(() => kitIdentity(titled("Harbor"), { version: "next" })).toThrow(/not portable/);
    expect(kitIdentity(titled("Hetzner Cloud API"), { name: "Hetzner" })).toMatchObject({ product: "Hetzner", slug: "hetzner", envPrefix: "HETZNER" });
  });

  test("packages, classes, version and the product keep the rules of the functions that decide them today, on every fixture spec", () => {
    const index = JSON.parse(readFileSync(join(ROOT, "test/fixtures/name-parity/index.json"), "utf8")) as { specs: Record<string, { spec?: string }> };
    const files = Object.values(index.specs).flatMap((row) => (row.spec && existsSync(join(ROOT, row.spec)) ? [join(ROOT, row.spec)] : []));
    expect(files.length).toBeGreaterThanOrEqual(43);
    const titles = ["ElevenLabs API Documentation 1.0", "OpenAPI Petstore", "GitHub v3 REST API", "API", "Café API", "Http", "the Platform Service", "Stripe API (2026-07-29.dahlia)"];
    const checks = [
      ...files.map((file) => parseV1(file, readFileSync(file, "utf8"))),
      ...titles.map((name) => ({ ...parseV1("t.yaml", `openapi: 3.0.3\ninfo: { title: ${JSON.stringify(name)}, version: "1.2.3" }\npaths: {}\n`), name })),
    ];
    for (const api of checks) {
      const identity = kitIdentity(literalGraph({ title: api.name, version: api.version, operations: [] }));
      const names = packageNames(api);
      const goPackage = goPackageName(clientClassName(api).replace(/Client$/, "") || api.name);
      expect({
        product: identity.product,
        npm: identity.packages.npm,
        pypi: identity.packages.pypi,
        pyImport: identity.packages.pyImport,
        bin: identity.bins.cli,
        ts: identity.clientClass.ts,
        pythonAsync: identity.clientClass.pythonAsync,
        version: identity.version,
        goPackage: identity.packages.goPackage,
        goModule: identity.packages.goModule,
      }, api.name).toEqual({
        product: productNameFor(api.name),
        npm: names.npm,
        pypi: names.pythonDistribution,
        pyImport: names.pythonImport,
        bin: names.npmBin,
        ts: clientClassName(api),
        pythonAsync: asyncClientClassName(api),
        version: kitVersion(api),
        goPackage,
        goModule: goModulePath(goPackage, kitVersion(api)),
      });
    }
  });
});
