import { rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createRegistryClient, depsDevPackageUrl, githubRepoOf, nativeRegistryUrl, registryPageUrl, type RegistryClient } from "../src/org/registry.js";
import { factStoreFromSnapshot, memoryFactStore, OfflineMiss, type FactStore } from "../src/org/store.js";
import { createRunMeter } from "../src/org/types.js";
import { DEFAULT_ENDPOINTS } from "../src/runtime/index.js";
import type { RecordingServer, Script } from "../src/wirekit/index.js";
import { loopbackContext, mergeScripts, orgScript, registryEndpoints, serve } from "./fixtures/org/scripts.js";

const NOW = new Date("2026-11-18T12:00:00Z");
const DEPS_DEV_DOWN: Script = { steps: [{ id: "deps.dev 500", match: { pathPattern: "^/v3/" }, respond: [{ status: 500, body: { text: "internal error" } }] }] };
const NOT_FOUND = orgScript("depsdev/not-found.json");

async function withRegistry(script: Script, run: (client: RegistryClient, server: RecordingServer, store: FactStore) => Promise<void>, store: FactStore = memoryFactStore(() => NOW)): Promise<void> {
  const server = await serve(script);
  const ctx = loopbackContext(registryEndpoints(server.url), { now: () => NOW });
  try {
    await run(createRegistryClient(ctx, store), server, store);
  } finally {
    await server.close();
    rmSync(ctx.workspace.root, { recursive: true, force: true });
  }
}

function paths(server: RecordingServer): string[] {
  return server.exchanges().map((exchange) => exchange.request.path);
}

describe("org registry: deps.dev first, the native registry second", () => {
  // deps.dev's publish date of a Maven version can be a day after Maven Central's own (the registry hand check of
  // 2026-11-22: cohere-java, descope, docusign, firebase-admin, paypal and vonage on Maven were each one day late).
  // The release POM's Last-Modified on repo1 is Maven Central's publish time, so it is asked for the default version.
  it("reads Brevo's Maven package from deps.dev, and its publish time from the POM on repo1 when that names one", async () => {
    await withRegistry(mergeScripts(orgScript("depsdev/maven-brevo.json"), orgScript("registry/repo1-brevo.json"), NOT_FOUND), async (client, server) => {
      const fact = await client.lookupPackage({ system: "maven", name: "com.brevo:brevo" });
      // The recorded POM answer carries no Last-Modified: deps.dev's date stands.
      expect(fact).toMatchObject({ status: "published", defaultVersion: "1.1.11", defaultPublishedAt: "2026-10-29T10:03:01.000Z", versions: 13, deprecated: false });
      expect(fact.sourceRepo).toEqual({ url: "https://github.com/getbrevo/brevo-java", provenance: "UNVERIFIED_METADATA" });
      expect(fact.sources.map((source) => `${source.name} ${source.status}`)).toEqual(["deps.dev 200", "maven-repo1 200"]);
      expect(paths(server)).toEqual(["/v3/systems/maven/packages/com.brevo%3Abrevo", "/v3/systems/maven/packages/com.brevo%3Abrevo/versions/1.1.11", "/maven2/com/brevo/brevo/1.1.11/brevo-1.1.11.pom"]);
    });
    const dated: Script = { steps: [{ match: { path: "/maven2/com/brevo/brevo/1.1.11/brevo-1.1.11.pom" }, respond: [{ status: 200, headers: { "content-type": "text/xml", "last-modified": "Tue, 28 Oct 2026 21:40:12 GMT" }, body: { text: "<project></project>" } }] }] };
    await withRegistry(mergeScripts(orgScript("depsdev/maven-brevo.json"), dated, NOT_FOUND), async (client) => {
      const fact = await client.lookupPackage({ system: "maven", name: "com.brevo:brevo" });
      expect(fact).toMatchObject({ defaultVersion: "1.1.11", defaultPublishedAt: "2026-10-28T21:40:12.000Z" });
    });
  });

  // com.vonage:server-sdk (gate run, 2026-11-25): deps.dev named no source repository, so the native lookup read the
  // POM for its scm, and the publish-time step then skipped the POM as already asked and kept deps.dev's later day.
  it("takes a Maven publish time from the POM the source-repository lookup already read", async () => {
    const depsDev: Script = {
      steps: [
        { match: { path: "/v3/systems/maven/packages/com.vonage%3Aserver-sdk" }, respond: [{ status: 200, body: { json: { versions: [{ versionKey: { version: "9.15.1" }, publishedAt: "2026-10-15T02:20:15Z", isDefault: true }] } } }] },
        { match: { path: "/v3/systems/maven/packages/com.vonage%3Aserver-sdk/versions/9.15.1" }, respond: [{ status: 200, body: { json: { links: [] } } }] },
      ],
    };
    const repo1: Script = {
      steps: [
        { match: { path: "/maven2/com/vonage/server-sdk/maven-metadata.xml" }, respond: [{ status: 200, headers: { "content-type": "text/xml" }, body: { text: "<metadata><versioning><release>9.15.1</release><versions><version>9.15.1</version></versions><lastUpdated>20261015022015</lastUpdated></versioning></metadata>" } }] },
        { match: { path: "/maven2/com/vonage/server-sdk/9.15.1/server-sdk-9.15.1.pom" }, respond: [{ status: 200, headers: { "content-type": "text/xml", "last-modified": "Wed, 14 Oct 2026 20:40:52 GMT" }, body: { text: "<project><scm><url>https://github.com/Vonage/vonage-java-sdk</url></scm></project>" } }] },
      ],
    };
    await withRegistry(mergeScripts(depsDev, repo1, NOT_FOUND), async (client, server) => {
      const fact = await client.lookupPackage({ system: "maven", name: "com.vonage:server-sdk" });
      expect(fact).toMatchObject({ defaultVersion: "9.15.1", defaultPublishedAt: "2026-10-14T20:40:52.000Z", sourceRepo: { url: "https://github.com/Vonage/vonage-java-sdk" } });
      expect(paths(server).filter((path) => path.endsWith(".pom"))).toHaveLength(1);
    });
  });

  // stagger and ssf on RubyGems and sprocket on PyPI share a manifest's name and are other projects (hand check,
  // 2026-11-22). deps.dev names no source repository for many gems and Python packages that state one, so the
  // registry's own metadata is asked for it, and the pairing rule in facts.ts reads a true answer.
  it("asks the native registry for the source repository when deps.dev names none", async () => {
    const depsDev: Script = {
      steps: [
        { match: { path: "/v3/systems/rubygems/packages/droplet_kit" }, respond: [{ status: 200, body: { json: { versions: [{ versionKey: { version: "3.22.0" }, publishedAt: "2025-01-01T00:00:00Z", isDefault: true }] } } }] },
        { match: { path: "/v3/systems/rubygems/packages/droplet_kit/versions/3.22.0" }, respond: [{ status: 200, body: { json: { links: [] } } }] },
      ],
    };
    const gems: Script = {
      steps: [
        { match: { path: "/api/v1/gems/droplet_kit.json" }, respond: [{ status: 200, body: { json: { version: "3.22.0", version_created_at: "2025-01-01T00:00:00Z", homepage_uri: "https://github.com/digitalocean/droplet_kit" } } }] },
        { match: { path: "/api/v1/versions/droplet_kit.json" }, respond: [{ status: 200, body: { json: [{ number: "3.22.0", created_at: "2025-01-01T00:00:00Z" }] } }] },
      ],
    };
    await withRegistry(mergeScripts(depsDev, gems, NOT_FOUND), async (client) => {
      const fact = await client.lookupPackage({ system: "rubygems", name: "droplet_kit" });
      expect(fact).toMatchObject({ status: "published", defaultVersion: "3.22.0" });
      expect(githubRepoOf(fact.sourceRepo?.url)).toEqual({ owner: "digitalocean", name: "droplet_kit" });
      expect(fact.sources.map((source) => `${source.name} ${source.status}`)).toEqual(["deps.dev 200", "rubygems 200", "rubygems 200"]);
    });
  });

  // Two surfaces of one org often name the same package and are read at the same time. Both asked, and the later
  // answer overwrote the stored one, so a replay gave the first surface a later checkedAt than the live run had.
  it("asks once for a package, a version and a repository that two callers look up at the same time", async () => {
    await withRegistry(mergeScripts(orgScript("depsdev/maven-brevo.json"), orgScript("registry/repo1-brevo.json"), NOT_FOUND), async (client, server, store) => {
      const ref = { system: "maven" as const, name: "com.brevo:brevo" };
      const [first, second] = await Promise.all([client.lookupPackage(ref), client.lookupPackage(ref)]);
      expect(second).toEqual(first);
      // One package lookup reads the package, its default version and the version's POM, once.
      expect(paths(server)).toEqual(["/v3/systems/maven/packages/com.brevo%3Abrevo", "/v3/systems/maven/packages/com.brevo%3Abrevo/versions/1.1.11", "/maven2/com/brevo/brevo/1.1.11/brevo-1.1.11.pom"]);
      const [one, two] = await Promise.all([client.lookupVersion(ref, "1.1.11"), client.lookupVersion(ref, "1.1.11")]);
      expect(two).toEqual(one);
      const repo = { host: "github.com" as const, owner: "getbrevo", name: "brevo-java" };
      await Promise.all([client.packagesOfRepo(repo), client.packagesOfRepo(repo)]);
      // The two version lookups asked once, and the two repository lookups asked once.
      expect(paths(server).slice(3)).toEqual(["/v3/systems/maven/packages/com.brevo%3Abrevo/versions/1.1.11", `/v3/projects/${encodeURIComponent("github.com/getbrevo/brevo-java")}:packageversions`]);
      expect(store.snapshot().entries.find((entry) => entry.key.kind === "pkg")?.value).toMatchObject({ checkedAt: first.checkedAt });
    });
  });

  it("still reads Brevo's Maven package as published when deps.dev answers 500, from repo1's maven-metadata.xml", async () => {
    await withRegistry(mergeScripts(DEPS_DEV_DOWN, orgScript("registry/repo1-brevo.json"), NOT_FOUND), async (client, server) => {
      const fact = await client.lookupPackage({ system: "maven", name: "com.brevo:brevo" });
      expect(fact).toMatchObject({ status: "published", defaultVersion: "1.1.11", defaultPublishedAt: "2026-10-29T10:08:53.000Z", versions: 13 });
      expect(fact.sourceRepo?.url).toBe("https://github.com/getbrevo/brevo-java");
      expect(fact.sources.map((source) => `${source.name} ${source.status}`)).toEqual(["deps.dev 500", "maven-repo1 200", "maven-repo1 200"]);
      expect(paths(server)).toContain("/maven2/com/brevo/brevo/maven-metadata.xml");
      expect(paths(server).some((path) => path.includes("solrsearch"))).toBe(false);
    });
  });

  it("calls a package deps.dev does not know and the native registry does know published", async () => {
    await withRegistry(mergeScripts(orgScript("registry/npm-jotform.json"), NOT_FOUND), async (client) => {
      const fact = await client.lookupPackage({ system: "npm", name: "jotform" });
      expect(fact).toMatchObject({ status: "published", defaultVersion: "1.0.1", versions: 16 });
      expect(fact.defaultPublishedAt).toMatch(/^2023-12-27T/);
      expect(githubRepoOf(fact.sourceRepo?.url)).toEqual({ owner: "jotform", name: "jotform-api-nodejs" });
      expect(fact.sources.map((source) => `${source.name} ${source.status}`)).toEqual(["deps.dev 404", "npm 200"]);
    });
  });

  it("says not-found only when two sources agree, and unknown when one of them did not answer", async () => {
    await withRegistry(NOT_FOUND, async (client) => {
      const fact = await client.lookupPackage({ system: "npm", name: "no-such-package-lockstep-xyz" });
      expect(fact.status).toBe("not-found");
      expect(fact.sources.map((source) => `${source.name} ${source.status}`)).toEqual(["deps.dev 404", "npm 404"]);
    });
    const npmDown: Script = { steps: [{ match: { path: "/no-such-package-lockstep-xyz" }, respond: [{ status: 503 }] }] };
    await withRegistry(mergeScripts(npmDown, NOT_FOUND), async (client) => {
      expect((await client.lookupPackage({ system: "npm", name: "no-such-package-lockstep-xyz" })).status).toBe("unknown");
    });
    await withRegistry(mergeScripts(DEPS_DEV_DOWN, NOT_FOUND), async (client) => {
      const fact = await client.lookupPackage({ system: "npm", name: "no-such-package-lockstep-xyz" });
      expect(fact.status).toBe("unknown");
      expect(fact.detail).toContain("deps.dev 500");
    });
    // Nothing listens on the deps.dev endpoint: a network failure is unknown, and it is kept only as a failure that
    // a replay reads back; a live run does not read it and asks again.
    const store = memoryFactStore(() => NOW);
    const ctx = loopbackContext({ ...registryEndpoints("http://127.0.0.1:9"), depsDev: "http://127.0.0.1:9" }, { now: () => NOW });
    try {
      const fact = await createRegistryClient(ctx, store).lookupPackage({ system: "rubygems", name: "nope" });
      expect(fact.status).toBe("unknown");
      expect(store.snapshot().entries.map((entry) => entry.failed)).toEqual([true]);
      expect(store.get({ kind: "pkg", system: "rubygems", name: "nope" })).toBeUndefined();
    } finally {
      rmSync(ctx.workspace.root, { recursive: true, force: true });
    }
  });

  it("needs the packagist.org page as the second source for Packagist, and reads a branch-only package as published", async () => {
    await withRegistry(mergeScripts(orgScript("registry/packagist.json"), NOT_FOUND), async (client, server) => {
      const missing = await client.lookupPackage({ system: "packagist", name: "jotform/no-such-package-lockstep" });
      expect(missing.status).toBe("not-found");
      expect(missing.sources.map((source) => `${source.name} ${source.status}`)).toEqual(["packagist 404", "packagist 404"]);
      expect(paths(server)).toContain("/packages/jotform/no-such-package-lockstep.json");
      const branchOnly = await client.lookupPackage({ system: "packagist", name: "jotform/jotform-api-php" });
      expect(branchOnly).toMatchObject({ status: "published", defaultVersion: "dev-master", detail: "only branch versions are published; no tagged release" });
      expect(branchOnly.sourceRepo?.url).toBe("https://github.com/jotform/jotform-api-php.git");
    });
    const pageAlive: Script = { steps: [{ match: { path: "/packages/jotform/no-such-package-lockstep.json" }, respond: [{ status: 200, body: { json: { package: {} } } }] }] };
    await withRegistry(mergeScripts(pageAlive, orgScript("registry/packagist.json")), async (client) => {
      expect((await client.lookupPackage({ system: "packagist", name: "jotform/no-such-package-lockstep" })).status).toBe("unknown");
    });
  });

  it("finds NuGet's Stripe.net whatever its case, on deps.dev and on the lower-case flat container", async () => {
    await withRegistry(mergeScripts(orgScript("depsdev/nuget-stripe.json"), NOT_FOUND), async (client) => {
      const fact = await client.lookupPackage({ system: "nuget", name: "Stripe.net" });
      expect(fact).toMatchObject({ status: "published", defaultVersion: "53.1.0", ref: { system: "nuget", name: "Stripe.net" } });
      expect(fact.sourceRepo?.url).toBe("https://github.com/stripe/stripe-dotnet");
    });
    await withRegistry(mergeScripts(DEPS_DEV_DOWN, orgScript("registry/nuget-stripe.json"), NOT_FOUND), async (client, server) => {
      const fact = await client.lookupPackage({ system: "nuget", name: "Stripe.net" });
      expect(fact).toMatchObject({ status: "published", defaultVersion: "53.1.0" });
      expect(fact.sourceRepo?.url).toBe("https://github.com/stripe/stripe-dotnet");
      expect(paths(server)).toContain("/v3-flatcontainer/stripe.net/index.json");
    });
  });

  // deps.dev marked Intuit's unlisted 999.9.9.9 as the default of IppDotNetSdkForQuickBooksApiV3 (hand check,
  // 2026-11-22: nuget.org lists 14.7.1.6 as the newest). An unlisted version has no publish time on deps.dev, so the
  // registration index is asked which versions are listed.
  it("moves a NuGet default off an unlisted version that deps.dev names, through the registration index", async () => {
    const name = "IppDotNetSdkForQuickBooksApiV3";
    const depsDev: Script = {
      steps: [
        {
          match: { path: `/v3/systems/nuget/packages/${name.toLowerCase()}` },
          respond: [{ status: 200, body: { json: { versions: [
            { versionKey: { version: "14.7.1.5" }, publishedAt: "2026-07-16T17:16:39Z", isDefault: false },
            { versionKey: { version: "14.7.1.6" }, publishedAt: "2026-09-17T05:44:23Z", isDefault: false },
            { versionKey: { version: "999.9.9.9" }, isDefault: true },
          ] } } }],
        },
        { match: { path: `/v3/systems/nuget/packages/${name.toLowerCase()}/versions/999.9.9.9` }, respond: [{ status: 200, body: { json: { links: [{ label: "SOURCE_REPO", url: "https://github.com/intuit/QuickBooks-V3-DotNET-SDK" }] } } }] },
      ],
    };
    const leaf = (version: string, listed: boolean, published: string) => ({ catalogEntry: { version, listed, published } });
    const registration: Script = {
      steps: [
        {
          match: { path: "/v3/registration5-gz-semver2/ippdotnetsdkforquickbooksapiv3/index.json" },
          respond: [{ status: 200, body: { json: { count: 2, items: [
            { "@id": "https://api.nuget.org/v3/registration5-gz-semver2/ippdotnetsdkforquickbooksapiv3/index.json#page/1", items: [leaf("8.1.0", true, "2019-08-28T23:49:46.687+00:00")] },
            // The page link names nuget.org; it is read from the configured endpoint (this server).
            { "@id": "https://api.nuget.org/v3/registration5-gz-semver2/ippdotnetsdkforquickbooksapiv3/page/2.json" },
          ] } } }],
        },
        {
          match: { path: "/v3/registration5-gz-semver2/ippdotnetsdkforquickbooksapiv3/page/2.json" },
          respond: [{ status: 200, body: { json: { items: [leaf("14.7.1.5", true, "2026-07-16T17:16:39.09+00:00"), leaf("14.7.1.6", true, "2026-09-17T05:44:23.017+00:00"), leaf("15.0.0-beta1", true, "2026-10-01T00:00:00+00:00"), leaf("999.9.9.9", false, "1900-01-01T00:00:00+00:00")] } } }],
        },
      ],
    };
    await withRegistry(mergeScripts(depsDev, registration, NOT_FOUND), async (client, live) => {
      const fact = await client.lookupPackage({ system: "nuget", name });
      expect(fact).toMatchObject({ status: "published", defaultVersion: "14.7.1.6", defaultPublishedAt: "2026-09-17T05:44:23.000Z" });
      // 8.1.0, 14.7.1.5, 14.7.1.6 and 15.0.0-beta1: the unlisted 999.9.9.9 leaves the count.
      expect(fact.versions).toBe(4);
      expect(paths(live)).toContain("/v3/registration5-gz-semver2/ippdotnetsdkforquickbooksapiv3/page/2.json");
    });
    // A default with a publish time is never checked again: Stripe.net asks no registration index.
    await withRegistry(mergeScripts(orgScript("depsdev/nuget-stripe.json"), NOT_FOUND), async (client, server2) => {
      await client.lookupPackage({ system: "nuget", name: "Stripe.net" });
      expect(paths(server2).some((path) => path.includes("registration"))).toBe(false);
    });
  });

  it("keeps a Go module's major suffix: github.com/cloudflare/cloudflare-go/v2", async () => {
    const ref = { system: "go" as const, name: "github.com/cloudflare/cloudflare-go/v2" };
    expect(depsDevPackageUrl(DEFAULT_ENDPOINTS, ref)).toBe("https://api.deps.dev/v3/systems/go/packages/github.com%2Fcloudflare%2Fcloudflare-go%2Fv2");
    expect(nativeRegistryUrl(DEFAULT_ENDPOINTS, ref)).toBe("https://proxy.golang.org/github.com/cloudflare/cloudflare-go/v2/@latest");
    await withRegistry(mergeScripts(orgScript("depsdev/go-cloudflare-v2.json"), NOT_FOUND), async (client) => {
      const fact = await client.lookupPackage(ref);
      expect(fact).toMatchObject({ status: "published", defaultVersion: "v2.4.0", defaultPublishedAt: "2024-07-16T23:54:47.000Z" });
      expect(githubRepoOf(fact.sourceRepo?.url)).toEqual({ owner: "cloudflare", name: "cloudflare-go" });
    });
    await withRegistry(mergeScripts(DEPS_DEV_DOWN, orgScript("registry/goproxy-cloudflare-v2.json"), NOT_FOUND), async (client) => {
      const fact = await client.lookupPackage(ref);
      expect(fact).toMatchObject({ status: "published", defaultVersion: "v2.4.0", defaultPublishedAt: "2024-07-16T23:54:47.000Z" });
      expect(fact.sourceRepo?.url).toBe("https://github.com/cloudflare/cloudflare-go");
    });
  });

  it("reads one version's links, the packages of a repository, and serves both again from the store", async () => {
    const store = memoryFactStore(() => NOW);
    await withRegistry(
      mergeScripts(orgScript("depsdev/maven-brevo.json"), orgScript("depsdev/project-jotform-api-nodejs.json"), NOT_FOUND),
      async (client, server) => {
        const version = await client.lookupVersion({ system: "maven", name: "com.brevo:brevo" }, "1.1.11");
        expect(version).toMatchObject({ version: "1.1.11", publishedAt: "2026-10-29T10:03:01.000Z", sourceRepo: { url: "https://github.com/getbrevo/brevo-java" } });
        expect(version?.links).toContainEqual({ label: "registry", url: "https://central.sonatype.com/artifact/com.brevo/brevo/1.1.11" });
        expect(version?.links).toContainEqual({ label: "source_repo", url: "https://github.com/getbrevo/brevo-java" });
        // As recorded: deps.dev ties two npm names to the repository.
        expect(await client.packagesOfRepo({ host: "github.com", owner: "jotform", name: "jotform-api-nodejs" })).toEqual([
          { system: "npm", name: "jotform" },
          { system: "npm", name: "jotform-api-nodejs" },
        ]);
        const sent = server.exchanges().length;
        await client.lookupVersion({ system: "maven", name: "com.brevo:brevo" }, "1.1.11");
        await client.packagesOfRepo({ host: "github.com", owner: "jotform", name: "jotform-api-nodejs" });
        expect(server.exchanges().length).toBe(sent);
      },
      store,
    );
    const offline = factStoreFromSnapshot(store.snapshot(), () => NOW);
    const ctx = loopbackContext(registryEndpoints("http://127.0.0.1:9"), { now: () => NOW });
    try {
      const client = createRegistryClient(ctx, offline);
      expect((await client.lookupVersion({ system: "maven", name: "com.brevo:brevo" }, "1.1.11"))?.version).toBe("1.1.11");
      await expect(client.lookupPackage({ system: "npm", name: "jotform" })).rejects.toBeInstanceOf(OfflineMiss);
    } finally {
      rmSync(ctx.workspace.root, { recursive: true, force: true });
    }
  });

  // npm:postmark@4 (a range floor): npm answered 200 without that version and deps.dev 404, and nothing was kept, so
  // a replay missed it. A lookup whose sources all answered is kept; one whose source failed replays its failure.
  it("keeps a version every source answered without, and replays a failed lookup offline without keeping it live", async () => {
    const store = memoryFactStore(() => NOW);
    const npm: Script = {
      steps: [{ match: { method: "GET", path: "/postmark" }, respond: [{ status: 200, headers: { "content-type": "application/json" }, body: { json: { name: "postmark", "dist-tags": { latest: "4.0.5" }, versions: { "4.0.5": {} }, time: { "4.0.5": "2024-05-01T00:00:00.000Z" } } } }] }],
      fallback: { status: 404, body: { json: { error: "not found" } } },
    };
    await withRegistry(npm, async (client, server) => {
      expect(await client.lookupVersion({ system: "npm", name: "postmark" }, "4")).toBeUndefined();
      const sent = server.exchanges().length;
      expect(await client.lookupVersion({ system: "npm", name: "postmark" }, "4")).toBeUndefined();
      expect(server.exchanges().length).toBe(sent);
    }, store);
    await withRegistry({ steps: [], fallback: { status: 503, body: { text: "unavailable" } } }, async (client, server) => {
      expect(await client.lookupVersion({ system: "npm", name: "acme" }, "1.0.0")).toBeUndefined();
      expect((await client.lookupPackage({ system: "npm", name: "acme" })).status).toBe("unknown");
      expect(await client.packagesOfRepo({ host: "github.com", owner: "acme", name: "acme-node" })).toBeUndefined();
      // Live, a failure is asked again.
      const sent = server.exchanges().length;
      expect(await client.lookupVersion({ system: "npm", name: "acme" }, "1.0.0")).toBeUndefined();
      expect((await client.lookupPackage({ system: "npm", name: "acme" })).status).toBe("unknown");
      expect(server.exchanges().length).toBeGreaterThan(sent);
    }, store);
    const offline = factStoreFromSnapshot(JSON.parse(JSON.stringify(store.snapshot())), () => NOW);
    const ctx = loopbackContext(registryEndpoints("http://127.0.0.1:9"), { now: () => NOW });
    try {
      const client = createRegistryClient(ctx, offline);
      expect(await client.lookupVersion({ system: "npm", name: "postmark" }, "4")).toBeUndefined();
      expect(await client.lookupVersion({ system: "npm", name: "acme" }, "1.0.0")).toBeUndefined();
      expect((await client.lookupPackage({ system: "npm", name: "acme" })).status).toBe("unknown");
      expect(await client.packagesOfRepo({ host: "github.com", owner: "acme", name: "acme-node" })).toBeUndefined();
    } finally {
      rmSync(ctx.workspace.root, { recursive: true, force: true });
    }
  });

  it("counts registry calls on the run meter and builds the human page links", async () => {
    const meter = createRunMeter();
    await withRegistry(mergeScripts(orgScript("depsdev/maven-brevo.json"), NOT_FOUND), async (_client, server) => {
      const ctx = loopbackContext(registryEndpoints(server.url), { now: () => NOW });
      try {
        await createRegistryClient(ctx, memoryFactStore(() => NOW), { meter }).lookupPackage({ system: "maven", name: "com.brevo:brevo" });
      } finally {
        rmSync(ctx.workspace.root, { recursive: true, force: true });
      }
    });
    // deps.dev's package and version answers, and the version's POM on repo1 for its publish time.
    expect(meter.registryCalls).toBe(3);
    expect(registryPageUrl({ system: "npm", name: "@acme/sdk" }, "1.0.0")).toBe("https://www.npmjs.com/package/@acme/sdk/v/1.0.0");
    expect(registryPageUrl({ system: "nuget", name: "Stripe.net" })).toBe("https://www.nuget.org/packages/Stripe.net");
    expect(githubRepoOf("git+ssh://git@github.com/Acme/SDK.git#main")).toEqual({ owner: "acme", name: "sdk" });
    expect(githubRepoOf("git@github.com:getbrevo/brevo-java.git")).toEqual({ owner: "getbrevo", name: "brevo-java" });
    expect(githubRepoOf("https://www.github.com/acme/sdk/tree/main/packages/x")).toEqual({ owner: "acme", name: "sdk" });
    expect(githubRepoOf("acme/sdk")).toEqual({ owner: "acme", name: "sdk" });
    // npm repository fields written with the scope (kinde-oss react-native-sdk-0-5x).
    expect(githubRepoOf("git+https://github.com/@kinde-oss/react-native-sdk-0-5x.git")).toEqual({ owner: "kinde-oss", name: "react-native-sdk-0-5x" });
    expect(githubRepoOf("https://gitlab.com/acme/sdk")).toBeUndefined();
  });
});
