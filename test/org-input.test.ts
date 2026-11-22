import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGitHubReader } from "../src/org/github.js";
import { githubLinksIn, onDomain, parseOrgInput, resolveLogins, siteDomainOf, type ResolveDeps } from "../src/org/input.js";
import { createRegistryClient } from "../src/org/registry.js";
import { memoryFactStore } from "../src/org/store.js";
import type { RuntimeContext } from "../src/runtime/index.js";
import type { RecordingServer, Script } from "../src/wirekit/index.js";
import { loopbackContext, mergeScripts, orgScript, registryEndpoints, serve } from "./fixtures/org/scripts.js";

const NOW = new Date("2026-11-18T09:00:00Z");

describe("org input: the four doors", () => {
  it("parses an org name, a domain, a package and a docs URL", () => {
    expect(parseOrgInput("stripe")).toEqual({ kind: "org", login: "stripe" });
    expect(parseOrgInput("https://github.com/jotform")).toEqual({ kind: "org", login: "jotform" });
    expect(parseOrgInput("github.com/getbrevo/")).toEqual({ kind: "org", login: "getbrevo" });
    expect(parseOrgInput("brevo.com")).toEqual({ kind: "domain", domain: "brevo.com" });
    expect(parseOrgInput(" www.Brevo.com ")).toEqual({ kind: "domain", domain: "brevo.com" });
    expect(parseOrgInput("npm:postmark")).toEqual({ kind: "package", system: "npm", name: "postmark" });
    expect(parseOrgInput("npm:@acme/sdk")).toEqual({ kind: "package", system: "npm", name: "@acme/sdk" });
    expect(parseOrgInput("pypi:dwollav2")).toEqual({ kind: "package", system: "pypi", name: "dwollav2" });
    expect(parseOrgInput("maven:com.brevo:brevo")).toEqual({ kind: "package", system: "maven", name: "com.brevo:brevo" });
    expect(parseOrgInput("gem:postmark")).toEqual({ kind: "package", system: "rubygems", name: "postmark" });
    expect(parseOrgInput("nuget:Stripe.net")).toEqual({ kind: "package", system: "nuget", name: "Stripe.net" });
    expect(parseOrgInput("https://api.jotform.com/docs")).toEqual({ kind: "docs", url: "https://api.jotform.com/docs" });
  });

  it("refuses anything else and lists the four forms", () => {
    for (const bad of ["", "not a name!", "-leading-dash", "https://", "cargo:serde"]) expect(() => parseOrgInput(bad)).toThrow(/an org name \(stripe\), a domain \(brevo\.com\), a package .* or a docs URL|not a registry Lockstep reads|is not a URL/);
    expect(() => parseOrgInput("maven:brevo")).toThrow(/maven:<groupId>:<artifactId>/);
  });

  it("reads github.com links and domains the way the doors compare them", () => {
    const links = githubLinksIn('<a href="https://github.com/getbrevo/brevo-node">x</a> https://github.com/getbrevo/brevo-php.git github.com/orgs/getbrevo github.com/features github.com/getbrevo/brevo-node/issues');
    expect([...links.values()].map((entry) => [entry.login, entry.links, [...entry.repos].sort()])).toEqual([["getbrevo", 4, ["brevo-node", "brevo-php"]]]);
    // The github org snapshot of 2026-11-22 took "site-policy" as a company login from the footer links of
    // github.com, which point to docs.github.com/site-policy/...: the host must be github.com itself.
    const footer = githubLinksIn('<a href="https://docs.github.com/site-policy/github-terms/github-terms-of-service">Terms</a> <a href="https://docs.github.com/site-policy/privacy-policies/github-privacy-statement">Privacy</a> https://www.github.com/octokit/octokit.js gist.github.com/someone/abc');
    expect([...footer.values()].map((entry) => entry.login)).toEqual(["octokit"]);
    expect(onDomain("https://www.brevo.com", "brevo.com")).toBe(true);
    expect(onDomain("developers.brevo.com", "brevo.com")).toBe(true);
    expect(onDomain("https://notbrevo.com", "brevo.com")).toBe(false);
    expect(siteDomainOf("docs.jotform.com")).toBe("jotform.com");
    expect(siteDomainOf("www.example.co.uk")).toBe("example.co.uk");
  });
});

describe("org input: resolving logins against loopback fixtures", () => {
  let github: RecordingServer;
  let registry: RecordingServer;
  let brevoHome: RecordingServer;
  let developersBrevo: RecordingServer;
  let fly: RecordingServer;
  let docsSite: RecordingServer;
  let nothing: RecordingServer;
  let ctx: RuntimeContext;
  const sites = new Map<string, string>();

  beforeAll(async () => {
    const docsProfile: Script = { steps: [{ match: { path: "/users/acme-docs-test" }, respond: [{ status: 200, body: { json: { login: "acme-docs-test", type: "Organization", blog: "http://localhost" } } }] }] };
    github = await serve(mergeScripts(docsProfile, orgScript("github/profiles.json")));
    registry = await serve(mergeScripts(orgScript("registry/npm-jotform.json"), orgScript("depsdev/not-found.json")));
    brevoHome = await serve(orgScript("site/brevo-home.json"));
    developersBrevo = await serve(orgScript("site/developers-brevo.json"));
    fly = await serve(orgScript("site/fly.json"));
    nothing = await serve({ steps: [], fallback: { status: 404, body: { text: "Not Found" } } });
    docsSite = await serve({
      steps: [
        { match: { path: "/docs" }, respond: [{ status: 200, body: { text: '<a href="/docs/sdks">SDKs and client libraries</a> <a href="/docs/pricing">Pricing</a> <a href="https://elsewhere.example/sdk">SDK elsewhere</a>' } }] },
        { match: { path: "/docs/sdks" }, respond: [{ status: 200, body: { text: '<a href="https://github.com/acme-docs-test/acme-node">node</a> <a href="https://github.com/acme-docs-test/acme-python">python</a>' } }] },
      ],
      fallback: { status: 404, body: { text: "Not Found" } },
    });
    sites.set("brevo.com", brevoHome.url);
    sites.set("developers.brevo.com", developersBrevo.url);
    sites.set("fly.io", fly.url);
    ctx = loopbackContext({ githubApi: github.url, githubWeb: "https://github.com", ...registryEndpoints(registry.url) }, { now: () => NOW });
  });

  afterAll(async () => {
    for (const server of [github, registry, brevoHome, developersBrevo, fly, docsSite, nothing]) await server?.close();
    rmSync(ctx.workspace.root, { recursive: true, force: true });
  });

  const deps = (): ResolveDeps => {
    const store = memoryFactStore(() => NOW);
    return { store, github: createGitHubReader(ctx, store), registry: createRegistryClient(ctx, store), siteUrl: (domain) => sites.get(domain) ?? nothing.url };
  };

  it("takes a name that is a GitHub organization as the login", async () => {
    const found = await resolveLogins({ kind: "org", login: "jotform" }, ctx, [], deps());
    expect(found).toEqual({ logins: ["jotform"], via: [{ login: "jotform", how: "the name is a GitHub organization", url: "https://github.com/jotform" }] });
  });

  it("goes to the domain when the name is someone's personal account: brevo is getbrevo, found through developers.brevo.com", async () => {
    const found = await resolveLogins({ kind: "org", login: "brevo" }, ctx, [], deps());
    expect(found.logins).toEqual(["getbrevo"]);
    expect(found.via[0]!.how).toBe(
      'the docs at developers.brevo.com links github.com/getbrevo 28 time(s), and its GitHub profile names https://www.brevo.com (the GitHub account "brevo" is a personal account whose profile does not name brevo.com or brevo.io)',
    );
    // brevo.com itself was read first and links no repository.
    expect(brevoHome.exchanges().map((exchange) => exchange.request.path).sort()).toEqual(["/", "/llms.txt"]);
    expect(developersBrevo.exchanges().map((exchange) => exchange.request.path)).toEqual(["/", "/docs/getting-started", "/docs/sdks-libraries/node-client", "/docs/api-clients"]);
  });

  it("tries <name>.com, then <name>.io: fly is superfly", async () => {
    const found = await resolveLogins({ kind: "org", login: "fly" }, ctx, [], deps());
    expect(found.logins).toEqual(["superfly"]);
    expect(found.via[0]!.how).toMatch(/^fly\.io links github\.com\/superfly 5 time\(s\), and its GitHub profile names https:\/\/fly\.io/);
  });

  it("reads a domain directly", async () => {
    expect((await resolveLogins({ kind: "domain", domain: "fly.io" }, ctx, [], deps())).logins).toEqual(["superfly"]);
  });

  it("follows a package to the repository its registry entry names", async () => {
    const found = await resolveLogins({ kind: "package", system: "npm", name: "jotform" }, ctx, [], deps());
    expect(found.via).toEqual([{ login: "jotform", how: "the registry entry of npm:jotform names github.com/jotform/jotform-api-nodejs", url: "https://github.com/jotform/jotform-api-nodejs" }]);
  });

  it("reads a docs page and the same-origin pages it links as SDKs", async () => {
    const url = `http://localhost:${docsSite.port}/docs`;
    const found = await resolveLogins({ kind: "docs", url }, ctx, [], deps());
    expect(found).toMatchObject({ logins: ["acme-docs-test"], docsUrl: url });
    expect(found.via[0]!.how).toBe("the docs at localhost links github.com/acme-docs-test 2 time(s), and its GitHub profile names http://localhost");
    expect(docsSite.exchanges().map((exchange) => exchange.request.path)).toEqual(["/docs", "/docs/sdks"]);
  });

  it("appends --also logins and names --also and the domain form when nothing is found", async () => {
    const withAlso = await resolveLogins({ kind: "org", login: "jotform" }, ctx, ["octokit"], deps());
    expect(withAlso.logins).toEqual(["jotform", "octokit"]);
    expect(withAlso.via[1]).toEqual({ login: "octokit", how: "given with --also", url: "https://github.com/octokit" });
    await expect(resolveLogins({ kind: "org", login: "nosuchorg" }, ctx, [], deps())).rejects.toThrow(/no GitHub login was found for nosuchorg\. Pages read: .*\. Name the login with --also <login>, or give the company's domain \(nosuchorg\.com\)\./);
    expect((await resolveLogins({ kind: "org", login: "nosuchorg" }, ctx, ["acme"], deps())).logins).toEqual(["acme"]);
  });
});
