import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyRepo, deprecationPhrase, type Classification } from "../src/org/classify.js";
import type { RegistryFact } from "../src/org/registry.js";
import { localRepoView } from "../src/org/repo-view.js";
import type { RepoListing } from "../src/org/types.js";
import { detectGenerator } from "../src/read/dialects/fingerprint.js";
import { ORG_FIXTURES } from "./fixtures/org/scripts.js";

const NOW = new Date("2026-11-18T12:00:00Z");

function listing(name: string, extra: Partial<RepoListing> = {}): RepoListing {
  return { owner: "acme", name, description: "", language: null, topics: [], archived: false, fork: false, disabled: false, sizeKb: 40, pushedAt: "2026-10-01T00:00:00Z", defaultBranch: "main", homepage: "", stars: 3, ...extra };
}

async function classify(dir: string, repo: RepoListing, extra: Parameters<typeof classifyRepo>[4] = {}): Promise<Classification> {
  const view = localRepoView(join(ORG_FIXTURES, dir));
  return classifyRepo(repo, view, await detectGenerator(view), ["acme"], { now: NOW, ...extra });
}

function rules(result: Classification): string[] {
  return result.because.map((evidence) => evidence.rule);
}

describe("org classify: kind", () => {
  it("sdk from a generator marker", async () => {
    const result = await classify("markers/stainless", listing("acme-node", { language: "TypeScript" }));
    expect(result).toMatchObject({ kind: "sdk", language: "typescript", parts: [] });
    expect(result.because).toContainEqual({ rule: "kind:sdk-generator-marker", file: ".stats.yml", text: "stainless" });
  });

  it("sdk from a publishable library manifest and a listing score of 3 or more", async () => {
    const result = await classify("classify/sdk-hand", listing("acme-node", { language: "TypeScript", description: "Official Node.js client library" }));
    expect(result).toMatchObject({ kind: "sdk", language: "typescript" });
    expect(result.because).toContainEqual({ rule: "kind:sdk-library-manifest", file: "package.json", text: "npm:acme, listing score 7" });
  });

  it("sdk with no package manifest when the listing calls it a client and it holds source files", async () => {
    const result = await classify("classify/sdk-no-manifest", listing("acme-api-ruby", { language: "Ruby", description: "Acme API - Ruby Client" }));
    expect(result).toMatchObject({ kind: "sdk", language: "ruby" });
    expect(result.because).toContainEqual({ rule: "kind:sdk-listing-and-source", file: "https://github.com/acme/acme-api-ruby", text: "Acme API - Ruby Client; 3 source files" });
  });

  it("not sdk for a published package with no SDK role in its name, topics or description", async () => {
    const result = await classify("classify/build-tool", listing("zenith", { language: "TypeScript", topics: ["build", "javascript", "js", "monorepo"], description: "Lightning-fast javascript monorepo build tool" }));
    expect(result.kind).toBe("other");
  });

  it("cli from a bin the README runs as a command", async () => {
    const result = await classify("classify/cli", listing("acme-cli", { language: "JavaScript" }));
    expect(result.kind).toBe("cli");
    expect(result.because).toContainEqual({ rule: "kind:cli-bin", file: "package.json", text: "bin acme" });
    expect(result.because).toContainEqual({ rule: "kind:cli-readme-command", file: "README.md", line: 5, text: "$ acme forms list --json" });
  });

  it("cli from a bin the README shows in inline code with an argument (modeled on getbrevo/brevo-cli)", async () => {
    const result = await classify("classify/cli-inline", listing("acme-cli", { language: "TypeScript", description: "Acme Developer CLI" }));
    expect(result.kind).toBe("cli");
    expect(result.because).toContainEqual({ rule: "kind:cli-readme-command", file: "README.md", line: 5, text: "> Upgrade with `npm install -g @acme/cli@latest`, then run `acme app upload` again." });
  });

  // salesforcecli/plugin-api (hand check, 2026-11-25): an oclif plugin of the Salesforce CLI ships no bin of its own.
  it("cli from an oclif plugin package that names commands and has no bin", async () => {
    const result = await classify("classify/cli-oclif-plugin", listing("plugin-api", { language: "TypeScript" }), { score: 2 });
    expect(result.kind).toBe("cli");
    expect(result.because).toContainEqual({ rule: "kind:cli-plugin", file: "package.json", text: "@acme/plugin-api, an oclif plugin" });
    expect((await classify("classify/cli-oclif-plugin", listing("plugin-api-examples", { language: "TypeScript" }), { score: 2 })).kind).not.toBe("cli");
  });

  it("cli from a Go main package the README runs", async () => {
    const result = await classify("classify/go-cli", listing("acmectl", { language: "Go" }));
    expect(result).toMatchObject({ kind: "cli", language: "go" });
    expect(result.because).toContainEqual({ rule: "kind:cli-go-main", file: "main.go", text: "acmectl" });
  });

  it("an sdk that also ships a cli is an sdk with a cli part", async () => {
    const result = await classify("classify/python-sdk-with-cli", listing("acme-python", { language: "Python", description: "The official Python library for the Acme API" }));
    expect(result).toMatchObject({ kind: "sdk", language: "python" });
    expect(result.parts).toEqual([
      {
        kind: "cli",
        language: "python",
        dir: "",
        because: [
          { rule: "kind:cli-bin", file: "pyproject.toml", text: "bin acme" },
          { rule: "kind:cli-readme-command", file: "README.md", line: 6, text: "acme --help" },
        ],
      },
    ]);
  });

  it("mcp from an MCP SDK dependency", async () => {
    const result = await classify("classify/mcp", listing("acme-mcp-server", { language: "TypeScript" }));
    expect(result.kind).toBe("mcp");
    expect(result.because).toContainEqual({ rule: "kind:mcp-dependency", file: "package.json", text: "@modelcontextprotocol/sdk ^1.0.0" });
  });

  it("mcp for the settings of a hosted MCP server in a repository named mcp", async () => {
    const result = await classify("classify/mcp-hosted", listing("mcp-server"));
    expect(result.kind).toBe("mcp");
    expect(result.because).toContainEqual({ rule: "kind:mcp-name-and-server-config", file: "gemini-extension.json", line: 4, text: '"mcpServers": {' });
  });

  it("spec from a root OpenAPI file and few source files", async () => {
    const result = await classify("classify/spec", listing("acme-openapi"));
    expect(result.kind).toBe("spec");
    expect(result.because).toContainEqual({ rule: "kind:spec-openapi", file: "openapi.yaml", line: 1, text: "openapi: 3.1.0" });
    expect(rules(result)).toContain("kind:spec-few-source-files");
  });

  it("docs from a docs site config at the root", async () => {
    const result = await classify("classify/docs", listing("acme-docs"));
    expect(result.kind).toBe("docs");
    expect(result.because).toContainEqual({ rule: "kind:docs-site-config", file: "docusaurus.config.ts" });
  });

  it("other for everything else", async () => {
    const result = await classify("classify/other", listing("brand-assets"));
    expect(result.kind).toBe("other");
    expect(rules(result)).toContain("kind:other");
  });
});

describe("org classify: a name that is the company's and a language (cronofy-ruby, posthog-python)", () => {
  it("sdk when the name is the company's plus a language word and nothing else, with no SDK word anywhere", async () => {
    const result = await classify("classify/sdk-hand", listing("acme-node", { language: "TypeScript", description: "Send events to Acme" }), { score: 5 });
    expect(result.kind).toBe("sdk");
    expect(result.because).toContainEqual({ rule: "kind:sdk-library-manifest", file: "package.json", text: "npm:acme, listing score 5; the name is the company's and a language" });
  });

  it("sdk for a repository named only a language word when its package names the company (Greipio/go)", async () => {
    expect((await classify("classify/sdk-hand", listing("go", { language: "Go" }), { score: 5 })).kind).toBe("sdk");
  });

  it("not sdk for a name of language words only (Shopify/go-lua) or a language word whose package does not name the company", async () => {
    expect((await classify("classify/sdk-hand", listing("go-lua", { language: "Go" }), { score: 5 })).kind).toBe("other");
    expect((await classify("classify/foreign-package", listing("javascript", { language: "JavaScript" }), { score: 5 })).kind).toBe("other");
  });

  it("an SDK word may stand in for the company's name (server-sdk-kotlin), a word like core may not (core-go)", async () => {
    expect((await classify("classify/sdk-no-manifest", listing("server-sdk-kotlin", { language: "Kotlin" }), { score: 5 })).kind).toBe("sdk");
    expect((await classify("classify/sdk-no-manifest", listing("core-go", { language: "Go" }), { score: 5 })).kind).toBe("other");
  });

  it("not sdk when the name says it shows how to use one (acme-sdk-demo, checkout-mobile-docs)", async () => {
    expect((await classify("classify/sdk-hand", listing("acme-sdk-demo", { language: "TypeScript", description: "Acme SDK" }), { score: 5 })).kind).toBe("other");
    // groq-api-cookbook has a package manifest and an api word; a cookbook is recipes for the SDK, not the SDK.
    expect((await classify("classify/sdk-hand", listing("acme-api-cookbook", { language: "TypeScript" }), { score: 5 })).kind).toBe("other");
    expect((await classify("classify/sdk-no-manifest", listing("client-sdk-ios-getting-started", { language: "Swift", description: "Acme client SDK" }), { score: 5 })).kind).toBe("other");
    // mcp-course depends on the MCP SDK; a course is not an MCP server.
    expect((await classify("classify/mcp", listing("mcp-course", { language: "TypeScript" }), { score: 5 })).kind).toBe("other");
  });
});

describe("org classify: a CLI the listing names", () => {
  it("cli when a repository named cli builds a bin, though the README shows no command", async () => {
    const result = await classify("classify/cli-listing", listing("cli", { language: "TypeScript", description: "The CLI for Acme" }), { score: 6 });
    expect(result.kind).toBe("cli");
    expect(result.because).toContainEqual({ rule: "kind:cli-bin", file: "package.json", text: "bin acme" });
    expect(result.because).toContainEqual({ rule: "kind:cli-listing", file: "https://github.com/acme/cli", text: "The CLI for Acme" });
  });

  it("cli for a monorepo whose package in a folder ships the company's name as its bin, and that part is the CLI", async () => {
    const result = await classify("classify/cli-monorepo", listing("acme", { language: "TypeScript", topics: ["cli", "hosting"], description: "Develop. Preview. Ship." }), { score: 6 });
    expect(result.kind).toBe("cli");
    expect(result.because).toContainEqual({ rule: "kind:cli-bin", file: "packages/cli/package.json", text: "bin acme" });
    expect(result.parts.map((part) => [part.kind, part.dir]).sort()).toEqual([["cli", "packages/cli"], ["sdk", "packages/build-utils"]]);
  });

  it("not a cli when the listing names another company's tool or an example", async () => {
    expect((await classify("classify/cli-listing", listing("ember-tools", { language: "TypeScript", description: "A CLI to bundle ember apps" }), { score: 4 })).kind).toBe("other");
    expect((await classify("classify/cli-listing", listing("acme-cli-example", { language: "TypeScript", description: "Acme CLI" }), { score: 4 })).kind).toBe("other");
  });
});

describe("org classify: a monorepo whose root manifest the registries do not list", () => {
  it("treats the root manifest as the workspace's and keeps every published package in its own folder", async () => {
    const fact = (name: string, status: "published" | "not-found") => ({ ref: { system: "npm", name }, status, sources: [] }) as unknown as RegistryFact;
    const registry = [fact("acme-workspace", "not-found"), fact("@acme/sdk", "published"), fact("@acme/react", "published")];
    const result = await classify("classify/monorepo-workspace-root", listing("acme-js", { language: "TypeScript", description: "Acme SDK for JavaScript" }), { score: 7, primary: { system: "npm", name: "@acme/sdk" }, registry });
    expect(result.parts.map((part) => part.dir).sort()).toEqual(["packages/react", "packages/sdk"]);
    // With the root package published, the primary package is the root's surface, as before.
    const published = await classify("classify/monorepo-workspace-root", listing("acme-js", { language: "TypeScript", description: "Acme SDK for JavaScript" }), { score: 7, primary: { system: "npm", name: "@acme/sdk" }, registry: [fact("acme-workspace", "published"), ...registry.slice(1)] });
    expect(published.parts.map((part) => part.dir)).toEqual(["packages/react"]);
  });
});

describe("org classify: a Gradle or Maven build of modules", () => {
  it("keeps the primary module's package on the root surface: a parent POM makes one SDK, not a monorepo", async () => {
    const result = await classify("classify/maven-aggregator", listing("acme-sdk-java", { language: "Java", description: "Acme SDK for Java" }), { score: 7, primary: { system: "maven", name: "com.acme:acme-core-sdk" } });
    expect(result.kind).toBe("sdk");
    expect(result.parts.map((part) => part.dir)).toEqual(["android"]);
  });
});

describe("org classify: a monorepo the listing names no surface", () => {
  it("stays other, with the parts whose own name or folder says client, and none under a test folder (netlify/build)", async () => {
    const result = await classify("classify/tooling-monorepo", listing("build", { language: "TypeScript", description: "Runs the build command and bundles functions" }), { score: 3 });
    expect(result.kind).toBe("other");
    expect(result.parts.map((part) => [part.kind, part.dir])).toEqual([["sdk", "packages/js-client"]]);
  });
});

describe("org classify: a monorepo with no package at its root", () => {
  it("keeps the primary package in its own folder as a part, beside the other packages", async () => {
    const result = await classify("classify/monorepo-primary", listing("acme-js", { language: "TypeScript", description: "Acme SDK for JavaScript" }), { score: 7, primary: { system: "npm", name: "@acme/sdk" } });
    expect(result.kind).toBe("sdk");
    expect(result.parts.map((part) => part.dir).sort()).toEqual(["packages/react", "packages/sdk"]);
  });
});

describe("org classify: provenance, first match wins", () => {
  const deprecatedPackage: RegistryFact = {
    ref: { system: "npm", name: "acme" },
    status: "published",
    sources: [{ name: "deps.dev", url: "https://api.deps.dev/v3/systems/npm/packages/acme", status: 200 }],
    defaultVersion: "1.2.0",
    versions: 4,
    deprecated: true,
    checkedAt: NOW.toISOString(),
  };

  it("archived, even when the description also says deprecated", async () => {
    const result = await classify("classify/sdk-hand", listing("acme-node", { archived: true, description: "Deprecated, no longer maintained" }));
    expect(result.provenance).toBe("archived");
    expect(result.because).toContainEqual({ rule: "provenance:archived", file: "https://github.com/acme/acme-node", text: "GitHub marks the repository archived" });
  });

  it("deprecated from the description", async () => {
    const result = await classify("classify/sdk-hand", listing("acme-node", { description: "Deprecated: use acme-js instead" }));
    expect(result.provenance).toBe("deprecated");
    expect(rules(result)).toContain("provenance:deprecated-description");
  });

  it("deprecated from the README's first lines", async () => {
    const result = await classify("classify/deprecated-readme", listing("acme-ruby", { language: "Ruby" }));
    expect(result.provenance).toBe("deprecated");
    expect(result.because).toContainEqual({ rule: "provenance:deprecated-readme", file: "README.md", line: 3, text: "> **Deprecated.** This gem is no longer maintained; please use acme-ruby-v2 instead." });
  });

  it("deprecated from the registry, before community", async () => {
    const result = await classify("classify/sdk-hand", listing("acme-node", { owner: "someone" }), { registry: [deprecatedPackage] });
    expect(result.provenance).toBe("deprecated");
    expect(result.because).toContainEqual({ rule: "provenance:deprecated-registry", file: "https://api.deps.dev/v3/systems/npm/packages/acme", text: "npm:acme 1.2.0 is marked deprecated" });
  });

  it("community when the repository is not under the company's logins, even if a vendor generated it", async () => {
    const result = await classify("markers/stainless", listing("acme-node", { owner: "someone" }));
    expect(result.provenance).toBe("community");
    expect(result.because).toContainEqual({ rule: "provenance:community", text: "someone is not one of acme" });
  });

  it("vendor-generated for Stainless, Fern, Speakeasy and the other vendors", async () => {
    for (const generator of ["stainless", "fern", "speakeasy", "apimatic"]) {
      const result = await classify(`markers/${generator}`, listing("acme-sdk"));
      expect(result.provenance).toBe("vendor-generated");
      expect(result.because).toContainEqual(expect.objectContaining({ rule: "provenance:vendor-generated", text: generator }));
    }
  });

  it("first-party for the rest, in-house generators and OpenAPI Generator run by the company included", async () => {
    expect((await classify("classify/sdk-hand", listing("acme-node"))).provenance).toBe("first-party");
    const openapi = await classify("markers/openapi-generator", listing("acme-python"));
    expect(openapi.provenance).toBe("first-party");
    expect(openapi.because).toContainEqual({ rule: "provenance:first-party", text: "under the company's login, built with openapi-generator" });
    expect((await classify("markers/castiron", listing("acme-node"))).provenance).toBe("first-party");
  });
});

// README lines read from the org snapshots of 2026-11-22. The first five deprecate something other than the SDK (a
// Ruby or Python version, an API key, one event type) and were read as the SDK's own deprecation: the hand check
// labeled those facts false, and G2-06 counted checkout, hashicorp, hubspot, dropbox and newrelic as contradicted.
describe("a README deprecation line names the SDK itself", () => {
  it("does not read a line about a runtime version, an API key or an event type as the SDK's deprecation", () => {
    for (const line of [
      "> **Note**: Ruby 2.6 reached end-of-life in March 2022 and is no longer supported. Please upgrade to Ruby 2.7 or later for security and compatibility.",
      "> Please note that as of Vault Ruby version 0.19.0, the minimum required Ruby version is 3.1. All EOL Ruby versions are no longer supported.",
      "Please, note that hapikey is no longer supported after v13.1.0. You can get more info about hapikey sunset [here](https://developers.hubspot.com/changelog/upcoming-api-key-sunset).",
      "of life and are no longer maintained upstream.",
      "> **Note:** The `PageAction` event type is officially deprecated and is no longer maintained.",
    ]) expect(deprecationPhrase(line), line).toBeUndefined();
  });

  it("reads a line whose subject is the SDK, the project or the library, and quotes that part", () => {
    expect(deprecationPhrase("> The Asana Ruby SDK is no longer supported. While it remains available on [RubyGems](https://rubygems.org/gems/asana), it will not receive bug fixes")).toBe("The Asana Ruby SDK is no longer supported");
    expect(deprecationPhrase("> This project is deprecated. Use [Asana's Command MCP server](https://developers.asana.com) instead.")).toBe("This project is deprecated");
    expect(deprecationPhrase("> **Deprecated.** This gem is no longer maintained; please use acme-ruby-v2 instead.")).toBe("Deprecated");
    expect(deprecationPhrase("This library has been superseded by acme-node.")).toBe("This library has been superseded");
  });
});

describe("a community login", () => {
  // The supabase snapshot of 2026-11-22: supabase.com links supabase-community, whose client libraries were then
  // called the company's own.
  it("marks the repositories of a login named as a community organization as community", async () => {
    const view = localRepoView(join(ORG_FIXTURES, "classify/sdk-hand"));
    const repo = listing("postgrest-go", { owner: "acme-community", language: "Go", description: "Official client library" });
    const result = await classifyRepo(repo, view, await detectGenerator(view), ["acme", "acme-community"], { now: NOW });
    expect(result.provenance).toBe("community");
    expect(result.because).toContainEqual({ rule: "provenance:community", text: "acme-community is named as a community organization" });
    const own = await classifyRepo(listing("acme-node", { description: "Official client library" }), view, await detectGenerator(view), ["acme", "acme-community"], { now: NOW });
    expect(own.provenance).not.toBe("community");
  });
});
