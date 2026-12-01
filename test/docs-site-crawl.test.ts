// The site reader against recorded probes served from the wirekit recording server: real sockets on
// loopback, never mocked HTTP. A guard in the runtime refuses any host but loopback.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { probeSite, streamPages } from "../src/docs/manifest.js";
import { createPageFetcher, crawlBudget, isFetchFailure, type CrawlFetcher } from "../src/docs/site/fetcher.js";
import { memoryFactStore, type FactStore } from "../src/org/store.js";
import type { CrawlBudget } from "../src/docs/types.js";
import type { RecordingServer } from "../src/wirekit/server.js";
import { header } from "../src/wirekit/exchange.js";
import { fixtureText, loopbackRuntime, peakOverlap, RECORDED_SITES, serveRoutes, serveSite, siteRecord, type Route } from "./fixtures/docs/site/serve.js";

const scratch = mkdtempSync(join(tmpdir(), "docs-site-crawl-"));
const runtime = loopbackRuntime(scratch);
const servers: RecordingServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  expect(runtime.refused).toEqual([]);
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const now = (): Date => new Date();
function fetcherFor(store: FactStore = memoryFactStore(now), budget: Partial<CrawlBudget> = {}): CrawlFetcher {
  return createPageFetcher(runtime, store, crawlBudget(budget));
}
async function track(server: Promise<RecordingServer>): Promise<RecordingServer> {
  const started = await server;
  servers.push(started);
  return started;
}
const page = (body: string, delayMs = 0, contentType = "text/markdown; charset=utf-8"): Route => ({ status: 200, contentType, body, ...(delayMs ? { delayMs } : {}) });

describe("probeSite on the 14 recorded sites of exemplar-docs-gold.md 3.1", () => {
  for (const site of RECORDED_SITES) {
    it(site, async () => {
      const record = siteRecord(site);
      const server = await track(serveSite(site));
      const basePath = new URL(record.base).pathname.replace(/\/$/, "");
      const probe = await probeSite(`${server.url}${basePath}/`, fetcherFor());
      const manifest = probe.manifest;
      const llms = record.files[`${basePath}/llms.txt`]!;
      const full = record.files[`${basePath}/llms-full.txt`]!;
      expect(manifest.robots.fetched).toBe(true);
      expect(manifest.llms.index !== undefined).toBe(llms.status === 200);
      // A real llms-full.txt is kept; the index served again (Fern) and a 404 are not.
      expect(manifest.llms.full !== undefined).toBe(full.status === 200 && !full.sameAsIndex);
      expect(manifest.sitemaps.length > 0).toBe(record.files["/sitemap.xml"]!.status === 200);
      // Redocly's recorded sitemap excerpt lists only marketing pages outside /docs, so it plans none.
      if (llms.status === 200) expect(manifest.pages.length).toBeGreaterThan(0);
      expect(manifest.pages.every((ref) => ref.url.startsWith(server.url))).toBe(true);
      expect(new Set(manifest.pages.map((ref) => ref.url)).size).toBe(manifest.pages.length);
      expect(manifest.complete).toBe(true);
    });
  }
});

describe("probeSite", () => {
  it("follows Cohere's nested indexes and reads their pages", async () => {
    const server = await track(serveSite("cohere"));
    const { manifest } = await probeSite(`${server.url}/`, fetcherFor());
    expect(manifest.llms.index).toBe(`${server.url}/llms.txt`);
    expect(manifest.llms.nested).toEqual([`${server.url}/v2/llms.txt`, `${server.url}/v1/llms.txt`]);
    expect(manifest.llms.full).toBeUndefined();
    const fromLlms = manifest.pages.filter((ref) => ref.foundBy.includes("llms"));
    expect(fromLlms.length).toBe(fixtureText("cohere", "v1-llms.txt").split("\n").filter((line) => /^\s*- \[/.test(line)).length);
    expect(fromLlms.every((ref) => ref.mdTwin?.endsWith(".md"))).toBe(true);
  });

  it("sniffs Brevo's openapi.json as an HTML index and fetches each spec it lists once", async () => {
    const spec = (name: string): string => JSON.stringify({ openapi: "3.1.0", info: { title: name, version: "3.0.0" }, paths: { "/a": { get: {}, post: {} } } });
    const server = await track(
      serveSite("brevo", () => {
        const routes: Record<string, Route> = {};
        for (const href of fixtureText("brevo", "openapi.json.html").matchAll(/href="(openapi\/[^"]+)"/g)) routes[`/${href[1]!}`] = page(spec(href[1]!), 0, "application/json");
        return routes;
      }),
    );
    const { manifest } = await probeSite(`${server.url}/`, fetcherFor());
    const index = manifest.specs.find((link) => link.url === `${server.url}/openapi.json`);
    expect(index).toMatchObject({ foundBy: "llms", sniffed: "html-index" });
    const children = manifest.specs.filter((link) => link.foundBy === "html-index");
    expect(children).toHaveLength(14);
    expect(children.every((link) => link.sniffed === "openapi" && link.dialect === "openapi3.1" && link.operations === 2 && link.sha256?.startsWith("sha256:"))).toBe(true);
    // The YAML twin of the index is a spec candidate too; on the recording it is absent, so it is skipped with its reason.
    expect(manifest.skipped).toContainEqual({ url: `${server.url}/openapi.yaml`, reason: "fetch-failed", detail: "spec candidate: HTTP 404" });
    const fetched = server.exchanges().filter((exchange) => exchange.request.path.startsWith("/openapi"));
    expect(new Set(fetched.map((exchange) => exchange.request.path)).size).toBe(fetched.length);
  });

  it("reads Twilio's relative '*' links into pages with their .md twins", async () => {
    const server = await track(serveSite("twilio"));
    const { manifest } = await probeSite(`${server.url}/docs/`, fetcherFor());
    const fromLlms = manifest.pages.filter((ref) => ref.foundBy.includes("llms"));
    expect(fromLlms).toHaveLength(39);
    expect(fromLlms[0]).toMatchObject({ url: `${server.url}/docs/authy`, mdTwin: `${server.url}/docs/authy.md`, kind: "guide" });
  });

  it("records robots disallows in skipped and never requests them", async () => {
    const server = await track(
      serveRoutes((s) => ({
        "/robots.txt": page("User-agent: *\nDisallow: /docs/private/\n", 0, "text/plain"),
        "/docs/llms.txt": page(`# Site\n\n- [Open](${s.url}/docs/open.md)\n- [Private](${s.url}/docs/private/secret.md)\n- [Elsewhere](https://elsewhere.example/x.md)\n- [Image](/docs/logo.png)\n`, 0, "text/plain"),
      })),
    );
    const { manifest } = await probeSite(`${server.url}/docs/`, fetcherFor());
    expect(manifest.pages.map((ref) => ref.url)).toEqual([`${server.url}/docs/open`]);
    expect(manifest.skipped).toEqual(
      expect.arrayContaining([
        { url: `${server.url}/docs/private/secret.md`, reason: "robots" },
        { url: "https://elsewhere.example/x.md", reason: "out-of-scope" },
        { url: `${server.url}/docs/logo.png`, reason: "not-html-or-markdown" },
      ]),
    );
    expect(manifest.robots).toEqual({ fetched: true, disallowed: 1 });
    expect(server.exchanges().some((exchange) => exchange.request.path.startsWith("/docs/private"))).toBe(false);
  });

  it("stops when robots.txt answers 5xx", async () => {
    const server = await track(serveRoutes(() => ({ "/robots.txt": { status: 503, body: "down" } })));
    const { manifest } = await probeSite(`${server.url}/docs/`, fetcherFor());
    expect(manifest).toMatchObject({ complete: false, stoppedBy: "network", pages: [] });
    expect(manifest.skipped[0]).toMatchObject({ url: `${server.url}/robots.txt`, reason: "fetch-failed" });
    expect(server.exchanges()).toHaveLength(1);
  });

  it("cuts to maxPages keeping reference pages, then guides, then changelog, then other", async () => {
    const links = ["legal/terms", "changelog/2026", "quickstart", "api-reference/send", "concepts", "api-reference/list"];
    const server = await track(serveRoutes(() => ({ "/docs/llms.txt": page(`# S\n\n${links.map((link) => `- [${link}](/docs/${link}.md)`).join("\n")}\n`, 0, "text/plain") })));
    const { manifest } = await probeSite(`${server.url}/docs/`, fetcherFor(undefined, { maxPages: 3 }));
    expect(manifest.pages.map((ref) => [ref.url.replace(server.url, ""), ref.kind])).toEqual([
      ["/docs/quickstart", "guide"],
      ["/docs/api-reference/send", "reference-hand"],
      ["/docs/api-reference/list", "reference-hand"],
    ]);
    expect(manifest.skipped.filter((entry) => entry.reason === "budget").map((entry) => entry.url.replace(server.url, ""))).toEqual(["/docs/concepts", "/docs/changelog/2026", "/docs/legal/terms"]);
    expect(manifest).toMatchObject({ complete: false, stoppedBy: "pages" });
  });

  it("splits a real llms-full.txt into pages that streamPages serves without another request", async () => {
    const server = await track(
      serveRoutes((s) => ({
        "/docs/llms.txt": page(`# S\n\n- [One](${s.url}/docs/one.md)\n`, 0, "text/plain"),
        "/docs/llms-full.txt": page(`# S\n\n# One\nSource: ${s.url}/docs/one\n\nbody one\n\n# Two\nSource: ${s.url}/docs/two\n\nbody two\n`, 0, "text/plain"),
      })),
    );
    const fetcher = fetcherFor();
    const probe = await probeSite(`${server.url}/docs/`, fetcher);
    expect(probe.manifest.llms.full).toEqual({ url: `${server.url}/docs/llms-full.txt`, pages: 2 });
    expect(probe.manifest.pages.map((ref) => ref.foundBy)).toEqual([["llms-full", "llms"], ["llms-full"]]);
    const before = server.exchanges().length;
    const pages = [];
    for await (const fetched of streamPages(probe, fetcher)) pages.push(fetched);
    expect(server.exchanges().length).toBe(before);
    expect(pages.map((fetched) => fetched.renditions.map((r) => r.rendition))).toEqual([["llms-full"], ["llms-full"]]);
    expect(pages[1]?.renditions[0]?.text).toContain("body two");
  });
});

/** A site whose llms.txt lists `count` pages, each served as a markdown twin after `delayMs`. */
function pagedSite(count: number, delayMs: number, robots = ""): Promise<RecordingServer> {
  return serveRoutes(() => {
    const routes: Record<string, Route> = {
      "/robots.txt": page(`User-agent: *\n${robots}`, 0, "text/plain"),
      "/docs/llms.txt": page(`# S\n\n${Array.from({ length: count }, (_, i) => `- [P${i}](/docs/p${i}.md)`).join("\n")}\n`, 0, "text/plain"),
    };
    for (let i = 0; i < count; i += 1) routes[`/docs/p${i}.md`] = page(`# P${i}\n\nbody ${i}\n`, delayMs);
    return routes;
  });
}

async function readAll(start: string, fetcher: CrawlFetcher): Promise<number> {
  const probe = await probeSite(start, fetcher);
  let read = 0;
  for await (const fetched of streamPages(probe, fetcher)) if (fetched.renditions.length) read += 1;
  return read;
}

describe("createPageFetcher", () => {
  it("never has more than 4 requests open on one host, and uses all 4", async () => {
    const server = await track(pagedSite(20, 80));
    const fetcher = fetcherFor(undefined, { perHostConcurrency: 16 });
    expect(await readAll(`${server.url}/docs/`, fetcher)).toBe(20);
    const pages = server.exchanges().filter((exchange) => /^\/docs\/p\d+\.md$/.test(exchange.request.path));
    expect(pages).toHaveLength(20);
    expect(peakOverlap(server.exchanges())).toBe(4);
    expect(fetcher.stats().perHostPeak).toBe(4);
    expect(header(pages[0]!.request, "user-agent")).toBe(`lockstep-docs/${runtime.version}`);
    // Twelve gets at once on a fresh fetcher: the host queue, not the page stream's window, holds it at 4.
    server.reset();
    const direct = fetcherFor(undefined, { perHostConcurrency: 16 });
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => direct.get(`${server.url}/docs/p${i}.md`)));
    expect(answers.filter((answer) => !isFetchFailure(answer))).toHaveLength(12);
    expect(peakOverlap(server.exchanges())).toBe(4);
  });

  it("honors Crawl-delay as one request start per delay on the host, across all slots", async () => {
    const server = await track(pagedSite(6, 0, "Crawl-delay: 0.15\n"));
    const fetcher = fetcherFor();
    const probe = await probeSite(`${server.url}/docs/`, fetcher);
    expect(probe.manifest.robots.crawlDelayMs).toBe(150);
    for await (const fetched of streamPages(probe, fetcher)) expect(fetched.renditions).toHaveLength(1);
    const starts = server.exchanges().slice(1).map((exchange) => exchange.startedMs).sort((a, b) => a - b);
    expect(starts.length).toBeGreaterThanOrEqual(8);
    for (let i = 1; i < starts.length; i += 1) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(140);
    expect(peakOverlap(server.exchanges())).toBeLessThanOrEqual(4);
  });

  it("answers a second run with the same store from 304s", async () => {
    const server = await track(pagedSite(5, 0));
    const store = memoryFactStore(now);
    const first = fetcherFor(store);
    expect(await readAll(`${server.url}/docs/`, first)).toBe(5);
    const firstOk = server.exchanges().filter((exchange) => exchange.response?.status === 200).map((exchange) => exchange.request.path);
    server.reset();
    const second = fetcherFor(store);
    const probe = await probeSite(`${server.url}/docs/`, second);
    const texts = [];
    for await (const fetched of streamPages(probe, second)) texts.push(fetched.renditions[0]?.text);
    expect(texts).toEqual([0, 1, 2, 3, 4].map((i) => `# P${i}\n\nbody ${i}\n`));
    const again = server.exchanges().filter((exchange) => firstOk.includes(exchange.request.path));
    expect(again.length).toBe(firstOk.length);
    expect(again.every((exchange) => exchange.response?.status === 304 && header(exchange.request, "if-none-match") !== undefined)).toBe(true);
    expect(second.stats().notModified).toBe(firstOk.length);
    const cached = await second.get(`${server.url}/docs/p0.md`);
    expect(!isFetchFailure(cached) && cached.fromCache).toBe(true);
  });

  it("with reuseFreshMs, a warm run reads recently stored pages with no request", async () => {
    const server = await track(pagedSite(5, 0));
    const store = memoryFactStore(now);
    expect(await readAll(`${server.url}/docs/`, fetcherFor(store))).toBe(5);
    const stored = server.exchanges().filter((exchange) => exchange.response?.status === 200).map((exchange) => exchange.request.path);
    server.reset();
    const warm = fetcherFor(store, { reuseFreshMs: 60_000 });
    expect(await readAll(`${server.url}/docs/`, warm)).toBe(5);
    expect(server.exchanges().filter((exchange) => stored.includes(exchange.request.path))).toEqual([]);
    expect(warm.stats()).toMatchObject({ reused: stored.length, notModified: 0 });
  });

  it("waits once on Retry-After and retries once", async () => {
    let calls = 0;
    const server = await track(
      serveRoutes(() => ({
        "/slow": () => (calls++ === 0 ? { status: 429, headers: { "retry-after": "1" }, body: "later" } : page("ok", 0, "text/plain")),
        "/busy": { status: 503, body: "busy" },
      })),
    );
    const fetcher = fetcherFor();
    const answer = await fetcher.get(`${server.url}/slow`);
    expect(!isFetchFailure(answer) && answer.text).toBe("ok");
    const [first, second] = server.exchanges();
    expect(second!.startedMs - first!.startedMs).toBeGreaterThanOrEqual(950);
    expect(await fetcher.get(`${server.url}/busy`)).toEqual({ url: `${server.url}/busy`, failed: "HTTP 503", status: 503 });
    expect(server.exchanges()).toHaveLength(3);
  });

  it("stops the crawl after 5 failures in a row on a host", async () => {
    const server = await track(serveRoutes(() => ({ "/ok": page("ok", 0, "text/plain"), "/missing": { status: 404, body: "no" } })));
    const fetcher = fetcherFor();
    // A 404 is the page's answer, not a sick host: it does not count.
    for (let i = 0; i < 6; i += 1) expect(isFetchFailure(await fetcher.get(`${server.url}/missing`))).toBe(true);
    expect(fetcher.stoppedBy()).toBeUndefined();
    server.load({ steps: [{ match: { path: "/err" }, respond: [{ status: 500 }] }] });
    for (let i = 0; i < 5; i += 1) await fetcher.get(`${server.url}/err`);
    expect(fetcher.stoppedBy()).toBe("network");
    expect(await fetcher.get(`${server.url}/ok`)).toEqual({ url: `${server.url}/ok`, failed: "crawl stopped: network" });
    expect(server.exchanges().filter((exchange) => exchange.request.path === "/ok")).toHaveLength(0);
  });

  it("stops at the byte budget", async () => {
    const server = await track(serveRoutes(() => ({ "/a": page("x".repeat(600), 0, "text/plain"), "/b": page("y".repeat(600), 0, "text/plain") })));
    const fetcher = fetcherFor(undefined, { maxBytes: 1_000 });
    expect(isFetchFailure(await fetcher.get(`${server.url}/a`))).toBe(false);
    expect(isFetchFailure(await fetcher.get(`${server.url}/b`))).toBe(true);
    expect(fetcher.stoppedBy()).toBe("bytes");
  });

  it("refuses a redirect to another origin", async () => {
    const server = await track(serveRoutes(() => ({ "/moved": { status: 302, headers: { location: "https://elsewhere.example/x" }, body: "" } })));
    const answer = await fetcherFor().get(`${server.url}/moved`);
    expect(isFetchFailure(answer) && answer.failed.startsWith("redirect:")).toBe(true);
  });
});
