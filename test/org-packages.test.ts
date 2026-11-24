import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { manifestsIn, pickPrimaryPackages, readTomlTables } from "../src/org/packages.js";
import { createRegistryClient, type RegistryClient } from "../src/org/registry.js";
import { localRepoView } from "../src/org/repo-view.js";
import { memoryFactStore } from "../src/org/store.js";
import { RateLimited } from "../src/org/github.js";
import { BudgetSpent, type RepoRef } from "../src/org/types.js";
import type { RuntimeContext } from "../src/runtime/index.js";
import type { RecordingServer, Step } from "../src/wirekit/index.js";
import { loopbackContext, ORG_FIXTURES, orgScript, registryEndpoints, serve } from "./fixtures/org/scripts.js";

const NOW = new Date("2026-11-18T12:00:00Z");
const repo = (name: string): RepoRef => ({ host: "github.com", owner: "acme", name, sha: "0123456789abcdef0123456789abcdef01234567", defaultBranch: "main" });
const view = (name: string) => localRepoView(join(ORG_FIXTURES, "packages", name), repo(name === "monorepo" ? "acme-js" : `acme-${name}`));

/** deps.dev answers in the recorded shape (test/fixtures/org/depsdev/maven-brevo.json) for packages that exist only in this fixture. */
function depsDevPackage(system: string, name: string, version: string, publishedAt: string, sourceRepo: string): Step[] {
  const path = `/v3/systems/${system}/packages/${encodeURIComponent(name)}`;
  return [
    { match: { path: `${path}/versions/${encodeURIComponent(version)}` }, respond: [{ status: 200, body: { json: { versionKey: { system: system.toUpperCase(), name, version }, publishedAt, isDefault: true, links: [{ label: "SOURCE_REPO", url: sourceRepo }], relatedProjects: [] } } }] },
    { match: { path }, respond: [{ status: 200, body: { json: { packageKey: { system: system.toUpperCase(), name }, versions: [{ versionKey: { system: system.toUpperCase(), name, version }, publishedAt, isDefault: true, isDeprecated: false, deprecatedReason: "" }] } } }] },
  ];
}

let server: RecordingServer;
let ctx: RuntimeContext;
let registry: RegistryClient;

beforeAll(async () => {
  server = await serve({ steps: [] });
  ctx = loopbackContext(registryEndpoints(server.url), { now: () => NOW });
  registry = createRegistryClient(ctx, memoryFactStore(() => NOW));
});

/** Loads the registry answers one test needs; everything else answers 404 as deps.dev and npm do. */
function answer(...steps: Step[]): void {
  server.reset();
  server.load({ steps, fallback: orgScript("depsdev/not-found.json").fallback! });
}

afterAll(async () => {
  await server.close();
  rmSync(ctx.workspace.root, { recursive: true, force: true });
});

describe("org packages", () => {
  it("picks the published packages whose registry points back at the repository in a workspace monorepo", async () => {
    const hits = await manifestsIn(view("monorepo"));
    expect(hits.map((hit) => hit.path)).toEqual(["package.json", "packages/cli/package.json", "packages/internal/package.json", "packages/legacy/package.json", "packages/sdk/package.json"]);
    answer(
      ...depsDevPackage("npm", "@acme/sdk", "2.1.0", "2026-10-01T00:00:00Z", "https://github.com/acme/acme-js"),
      ...depsDevPackage("npm", "@acme/cli", "2.1.0", "2026-10-02T00:00:00Z", "https://github.com/acme/acme-js/tree/main/packages/cli"),
      ...depsDevPackage("npm", "acme-legacy", "0.9.0", "2021-01-01T00:00:00Z", "https://github.com/acme/acme-legacy-js"),
      // Would be published, so a request for it would show; the example folder is never read.
      ...depsDevPackage("npm", "acme-demo", "1.0.0", "2026-01-01T00:00:00Z", "https://github.com/acme/acme-js"),
    );
    const pick = await pickPrimaryPackages(hits, repo("acme-js"), registry, ["acme"]);
    expect(pick.primary.map((entry) => [entry.ref.name, entry.backPointer, entry.path])).toEqual([
      ["@acme/cli", "match", "packages/cli/package.json"],
      ["@acme/sdk", "match", "packages/sdk/package.json"],
    ]);
    expect(pick.others).toEqual([{ system: "npm", name: "acme-legacy" }]);
    expect(pick.notFound).toEqual([]);
    const asked = server.exchanges().map((exchange) => decodeURIComponent(exchange.request.path));
    for (const never of ["acme-monorepo", "@acme/internal", "acme-demo", "acme-docs-site"]) expect(asked.some((path) => path.includes(never))).toBe(false);
  });

  it("keeps a single published root package with no back pointer, and calls a fully read name nobody lists not found", async () => {
    answer(...depsDevPackage("npm", "acme-legacy", "0.9.0", "2021-01-01T00:00:00Z", "https://github.com/acme/acme-legacy-js"));
    const hits = [{ path: "package.json", system: "npm" as const, name: "acme-legacy", version: "0.9.0", dependencies: [] }, { path: "pkg/package.json", system: "npm" as const, name: "acme-unpublished", dependencies: [] }];
    const pick = await pickPrimaryPackages(hits, repo("other"), registry, ["acme"]);
    expect(pick.primary.map((entry) => [entry.ref.name, entry.backPointer])).toEqual([["acme-legacy", "other-repo"]]);
    expect(pick.notFound.map((entry) => entry.ref.name)).toEqual(["acme-unpublished"]);
  });

  it("leaves Gradle and .NET forms that only a build could compute unresolved, never not published", async () => {
    answer(...depsDevPackage("maven", "com.acme:acme-java", "3.0.0", "2026-09-01T00:00:00Z", "https://github.com/acme/acme-jvm-dotnet"));
    const hits = await manifestsIn(view("jvm-dotnet"));
    const byPath = Object.fromEntries(hits.map((hit) => [hit.path, hit]));
    expect(byPath["build.gradle"]).toMatchObject({ system: "maven", name: "com.acme:acme-java", version: "3.0.0" });
    expect(byPath["build.gradle"]!.unresolved).toBeUndefined();
    expect(byPath["build.gradle"]!.dependencies).toEqual([{ system: "maven", name: "com.squareup.okhttp3:okhttp", range: "4.12.0" }]);
    expect(byPath["lib-dynamic/build.gradle"]!.name).toBeUndefined();
    expect(byPath["lib-dynamic/build.gradle"]!.unresolved).toMatch(/not a literal/);
    expect(byPath["src/Acme.Sdk/Acme.Sdk.csproj"]).toMatchObject({ system: "nuget", version: "5.0.0" });
    expect(byPath["src/Acme.Sdk/Acme.Sdk.csproj"]!.name).toBeUndefined();
    expect(byPath["src/Acme.Sdk/Acme.Sdk.csproj"]!.unresolved).toMatch(/MSBuild expression/);
    expect(byPath["src/Acme.Core/Acme.Core.csproj"]).toMatchObject({ system: "nuget", name: "Acme.Core", unresolved: expect.stringMatching(/sets no PackageId/) });
    expect(byPath["src/Acme.Tests/Acme.Tests.csproj"]).toBeUndefined();
    const pick = await pickPrimaryPackages(hits, repo("jvm-dotnet"), registry, ["acme"]);
    expect(pick.primary.map((entry) => entry.ref.name)).toEqual(["com.acme:acme-java"]);
    // Acme.Core: deps.dev and NuGet both answer 404, but the name was a default, so it is unresolved, not "not published".
    expect(pick.notFound).toEqual([]);
    expect(pick.unresolved.map((hit) => hit.path).sort()).toEqual(["lib-dynamic/build.gradle", "src/Acme.Core/Acme.Core.csproj", "src/Acme.Sdk/Acme.Sdk.csproj"]);
  });

  it("reads a setup.py that names the package through a module constant (Shopify/shopify_python_api)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-setup-py-"));
    try {
      writeFileSync(join(dir, "setup.py"), 'from setuptools import setup\n\nNAME = "AcmeAPI"\nVERSION = "12.7.0"\n\nsetup(\n    name=NAME,\n    version=VERSION,\n)\n');
      const [hit] = await manifestsIn(localRepoView(dir, repo("acme-python-api")));
      expect(hit).toMatchObject({ path: "setup.py", system: "pypi", name: "AcmeAPI" });
      expect(hit!.unresolved).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads pyproject, setup.cfg, go.mod with a major suffix, a pom with a parent, composer.json and a gemspec statically", async () => {
    const hits = await manifestsIn(view("polyglot"));
    const byPath = Object.fromEntries(hits.map((hit) => [hit.path, hit]));
    expect(byPath["pyproject.toml"]).toEqual({
      path: "pyproject.toml",
      system: "pypi",
      name: "acme-sdk",
      version: "1.4.0",
      bin: ["acme"],
      dependencies: [
        { system: "pypi", name: "httpx", range: ">=0.23.0, <1" },
        { system: "pypi", name: "pydantic", range: ">=2" },
      ],
    });
    expect(byPath["setup.py"]).toBeUndefined();
    expect(byPath["go/go.mod"]).toMatchObject({ system: "go", name: "github.com/acme/acme-go/v2" });
    expect(byPath["go/go.mod"]!.dependencies.map((dependency) => dependency.name)).toEqual(["github.com/google/uuid", "golang.org/x/net"]);
    expect(byPath["java/pom.xml"]).toMatchObject({ system: "maven", name: "com.acme:acme-java", version: "4.2.0", dependencies: [{ system: "maven", name: "com.google.code.gson:gson", range: "2.11.0" }] });
    expect(byPath["php/composer.json"]).toMatchObject({ system: "packagist", name: "acme/acme-php", dependencies: [{ system: "packagist", name: "guzzlehttp/guzzle", range: "^7.0" }] });
    expect(byPath["ruby/acme.gemspec"]).toMatchObject({ system: "rubygems", name: "acme", bin: ["acme"], dependencies: [{ system: "rubygems", name: "faraday", range: ">= 1.0" }] });
    expect(byPath["ruby/acme.gemspec"]!.version).toBeUndefined();
    expect(byPath["python-cfg/setup.cfg"]).toMatchObject({ system: "pypi", name: "acme-legacy", bin: ["acme-legacy"], dependencies: [{ system: "pypi", name: "requests", range: ">=2.0" }] });
    expect(byPath["python-cfg/setup.cfg"]!.version).toBeUndefined();
  });

  // A spent budget used to be swallowed like an unreadable file, so a stopped run read the repository with holes.
  it("leaves out one manifest it cannot read, and lets a spent budget or a rate limit stop the run", async () => {
    const base = view("monorepo");
    const failing = (error: Error) => ({ ...base, read: async () => Promise.reject(error) });
    expect(await manifestsIn(failing(new Error("raw answered 500")))).toEqual([]);
    await expect(manifestsIn(failing(new BudgetSpent("raw", "this run's budget of 2 raw file reads is spent")))).rejects.toBeInstanceOf(BudgetSpent);
    await expect(manifestsIn(failing(new RateLimited("GitHub's REST limit is spent", 403)))).rejects.toBeInstanceOf(RateLimited);
  });

  it("reads TOML tables, multi-line arrays and quoted keys", () => {
    const tables = readTomlTables('[tool.poetry]\nname = "acme"\n[tool.poetry.dependencies]\npython = "^3.9"\n"acme-core" = { version = "^1" }\n[project]\ndependencies = [\n  "a>=1", # comment ]\n  "b",\n]\n');
    expect(tables.get("tool.poetry")).toEqual({ name: "acme" });
    expect(Object.keys(tables.get("tool.poetry.dependencies")!)).toEqual(["python", "acme-core"]);
    expect(tables.get("project")!.dependencies).toEqual(["a>=1", "b"]);
  });
});

// From the 200-fact hand check (2026-11-22): auth0-java sets `version = getVersionFromFile()` and its gradle.properties
// holds an old VERSION_NAME (3.0.0), which was read as the declared version; algolia's version lives in
// gradle.properties and the sentence named build.gradle.kts. Dwolla's ExampleApp folder was read as a package.
describe("org packages: where a version is read from", () => {
  const scratchRepo = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "lockstep-org-packages-"));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    return { dir, view: localRepoView(dir, repo("acme-java")) };
  };

  it("leaves the version unread when the build file assigns it from an expression, and names gradle.properties when it is read there", async () => {
    const expression = scratchRepo({ "build.gradle": "group = 'com.acme'\nversion = getVersionFromFile()\n", "gradle.properties": "POM_ARTIFACT_ID=acme\nVERSION_NAME=3.0.0\n" });
    const fromFile = scratchRepo({ "build.gradle.kts": 'group = "com.acme"\n', "gradle.properties": "POM_ARTIFACT_ID=acme\nVERSION_NAME=3.55.0\n" });
    const literal = scratchRepo({ "build.gradle": "group = 'com.acme'\nversion = '1.2.3'\n", "gradle.properties": "POM_ARTIFACT_ID=acme\nVERSION_NAME=9.9.9\n" });
    try {
      const [a] = await manifestsIn(expression.view);
      expect(a).toMatchObject({ system: "maven", name: "com.acme:acme" });
      expect(a).not.toHaveProperty("version");
      expect((await manifestsIn(fromFile.view))[0]).toMatchObject({ name: "com.acme:acme", version: "3.55.0", versionFile: "gradle.properties" });
      const [c] = await manifestsIn(literal.view);
      expect(c).toMatchObject({ version: "1.2.3" });
      expect(c).not.toHaveProperty("versionFile");
    } finally {
      for (const dir of [expression.dir, fromFile.dir, literal.dir]) rmSync(dir, { recursive: true, force: true });
    }
  });

  // resend/resend-java build.gradle (review of 2026-11-25): `group = GROUP` at the top, and `group = "verification"`
  // inside a tasks.register block on line 36. The task's group was read as the Maven group, Maven answered 404 for
  // verification:resend-java, and a published SDK was called not published. Six more SDKs had the same shape.
  it("reads the Maven group from the project, never from a task block", async () => {
    const resend = scratchRepo({
      "build.gradle": [
        "plugins {",
        "    id 'java-library'",
        "}",
        "",
        "group = GROUP",
        "version = VERSION_NAME",
        "",
        "tasks.register('integrationTest', Test) {",
        "    description = 'Runs integration tests.'",
        '    group = "verification"',
        "}",
        "",
      ].join("\n"),
      "gradle.properties": "GROUP=com.resend\nPOM_ARTIFACT_ID=resend-java\nVERSION_NAME=4.31.0\n",
    });
    // Only a task block sets a group: the group is not read, so the hit is unresolved and never "not published".
    const onlyTask = scratchRepo({
      "build.gradle.kts": 'version = "1.0.0"\n\ntasks.register<Test>("integrationTest") {\n    group = "verification" // a task group { not a block\n}\n',
      "settings.gradle.kts": 'rootProject.name = "acme-java"\n',
    });
    const allProjects = scratchRepo({ "build.gradle": "allprojects {\n    group = 'com.acme'\n    tasks.withType(Test) {\n        group = 'verification'\n    }\n}\n", "settings.gradle": "rootProject.name = 'acme-java'\n" });
    try {
      expect((await manifestsIn(resend.view))[0]).toMatchObject({ system: "maven", name: "com.resend:resend-java", version: "4.31.0", versionFile: "gradle.properties" });
      const [task] = await manifestsIn(onlyTask.view);
      expect(task).not.toHaveProperty("name");
      expect(task!.unresolved).toMatch(/group of build\.gradle\.kts is not a literal/);
      expect((await manifestsIn(allProjects.view))[0]).toMatchObject({ name: "com.acme:acme-java" });
    } finally {
      for (const dir of [resend.dir, onlyTask.dir, allProjects.dir]) rmSync(dir, { recursive: true, force: true });
    }
  });

  // Modern-Treasury/modern-treasury-java: rootProject.name is modern-treasury-java-root, which is not on Maven
  // Central, and the repository was called not published; its subprojects publish, with coordinates set in code.
  it("never calls the root of a multi-project Gradle build not published", async () => {
    const tree = scratchRepo({
      "build.gradle.kts": 'allprojects {\n    group = "com.acme"\n}\n\nsubprojects {\n    // populated by buildSrc\n}\n',
      "settings.gradle.kts": 'rootProject.name = "acme-java-root"\nval names = listOf("acme-java", "acme-java-core")\nnames.forEach { include(it) }\n',
      "acme-java/build.gradle.kts": "plugins { id(\"acme.publish\") }\n",
    });
    try {
      const [root] = await manifestsIn(tree.view);
      expect(root).toMatchObject({ path: "build.gradle.kts", name: "com.acme:acme-java-root", unresolved: "build.gradle.kts is the root of a multi-project Gradle build; its subprojects are what it publishes" });
    } finally {
      rmSync(tree.dir, { recursive: true, force: true });
    }
  });

  it("reads no manifest in a folder named as an example or a demo", async () => {
    const tree = scratchRepo({
      "Acme.Client/Acme.Client.csproj": "<Project><PropertyGroup><PackageId>Acme.Client</PackageId></PropertyGroup></Project>\n",
      "ExampleApp/ExampleApp.csproj": "<Project><PropertyGroup><OutputType>Exe</OutputType></PropertyGroup></Project>\n",
      "examples-composer/composer.json": '{ "name": "acme/examples" }\n',
      "demo/package.json": '{ "name": "acme-demo" }\n',
    });
    try {
      expect((await manifestsIn(tree.view)).map((hit) => hit.path)).toEqual(["Acme.Client/Acme.Client.csproj"]);
    } finally {
      rmSync(tree.dir, { recursive: true, force: true });
    }
  });
});
