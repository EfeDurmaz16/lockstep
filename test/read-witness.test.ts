import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildWitness, indexWitness, prefixOfSnippet, scanSources, unaccounted, witnessDataOf, witnessFor, type LiteralHit } from "../src/read/claims/witness.js";
import { listSourceFiles } from "../src/read/files.js";
import type { RequestFact, UnreadSite } from "../src/read/model.js";

const DIR = resolve("test/fixtures/read/core/witness");
const files = listSourceFiles(DIR).files;
const index = buildWitness(files);
const texts = (hits: readonly LiteralHit[]): string[] => hits.map((hit) => `${hit.at.file}:${hit.at.line} ${hit.text}`);

describe("buildWitness", () => {
  it("reads every language family's strings and nothing in comments, docstring prose or regular expressions", () => {
    const all = index.search(["v1"]).map((hit) => hit.text);
    for (const ignored of ["comments", "block", "regex", "hash", "go", "ruby", "php", "java", "docstring", "heredoc"]) {
      expect(all.some((text) => text.includes(`/${ignored}/`))).toBe(false);
    }
  });

  it("turns template, f-string, Ruby and PHP interpolations into holes, and joins concatenated runs", () => {
    expect(texts(index.search(["customers"]))).toEqual(["client.ts:9 /v1/customers/{id}", "client.ts:12 /v1/customers/", "client.ts:12 /v1/customers/{}/sources"]);
    expect(texts(index.search(["customers", "sources"]))).toEqual(["client.ts:12 /v1/customers/{}/sources"]);
    expect(texts(index.search(["emails"]))).toEqual(["client.py:7 /emails/{email_id}", "client.py:10 /emails", "client.py:10 /emails/batch"]);
    expect(texts(index.search(["charges"]))).toEqual(["client.rb:8 /v1/charges/{id}", "client.rb:18 /v1/charges", "client.ts:18 https://api.example.com/v1/charges"]);
    expect(texts(index.search(["charges"]))).toContain("client.rb:8 /v1/charges/{id}");
    expect(texts(index.search(["contacts", "lists"]))).toEqual(["Client.php:8 /contacts/{id}/lists"]);
    expect(texts(index.search(["contacts", "notes"]))).toEqual(["Client.php:13 /contacts/{id}/notes"]);
    expect(texts(index.search(["folders", "files"]))).toEqual(["Client.java:6 /v3/folders/{}/files"]);
    expect(texts(index.search(["raw", "strings"]))).toEqual(["client.go:17 /v2/raw/strings"]);
    expect(texts(index.search(["raw", "bytes"]))).toEqual(["client.py:13 /raw/bytes"]);
  });

  it("matches whole segments in order, without case", () => {
    expect(texts(index.search(["INBOXES", "drafts"]))).toEqual(["client.go:13 /v2/inboxes/%s/drafts"]);
    expect(index.search(["drafts", "inboxes"])).toEqual([]);
    expect(index.search(["inbox"])).toEqual([]);
    expect(index.search([])).toEqual([]);
  });

  it("calls path-like only route-shaped literals: no imports, MIME types, dates, files, docs URLs or N/A", () => {
    const pathLike = index.pathLike().map((hit) => hit.text);
    expect(pathLike).toEqual(expect.arrayContaining(["/v1/customers/{id}", "/v1/customers/{}/sources", "https://api.example.com/v1/charges", "terminal/refunds", "/emails/{email_id}", "/v2/inboxes/%s/drafts", "/v1/charges/{id}", "/v3/folders/{}/files"]));
    for (const excluded of ["./base/client", "../pagination/page", "application/json", "text/event-stream", "%Y/%m/%d", "lib/x.js", "N/A", "https://docs.example.com/v1/guide/start", "ledger/resources/charge", "ledger/util", "net/http", "encoding/json", "/v1/customers/", "/sources"]) {
      expect(pathLike).not.toContain(excluded);
    }
  });

  it("calls a URL whose whole host is a hole path-like (PagerDuty/pdjs events.ts:76), and a time zone never", () => {
    const dir = resolve("test/fixtures/read/core/witness-host");
    const hits = buildWitness(listSourceFiles(dir).files).pathLike().map((hit) => hit.text);
    expect(hits).toEqual(expect.arrayContaining(["https://{server}/v2/enqueue", "https://{server}/v2/change/enqueue"]));
    expect(hits).not.toContain("https://{cdn}.cdn.example.com/assets/logo");
    for (const zone of ["Africa/Abidjan", "America/Argentina/Buenos_Aires", "Etc/GMT+1"]) expect(hits).not.toContain(zone);
  });

  it("collects GraphQL and dynamic-dispatch signals in the same pass", () => {
    const signals = scanSources(files).signals;
    expect(signals).toEqual({ graphql: [], dynamicDispatch: [] });
  });
});

describe("witnessFor", () => {
  it("leaves a declared base path and a version segment out of the search", () => {
    expect(texts(witnessFor(index, "/v1/terminal/refunds", ["/v1"]))).toEqual(["client.ts:18 terminal/refunds"]);
    expect(texts(witnessFor(index, "/v2/inboxes/{id}/drafts"))).toEqual(["client.go:13 /v2/inboxes/%s/drafts"]);
    expect(witnessFor(index, "/v1/terminal/readers", ["/v1"])).toEqual([]);
  });
});

describe("unaccounted", () => {
  const fact = (path: string, file: string, line: number): RequestFact => ({
    id: "rq_x", verb: "GET", pathTemplate: path, shape: `GET ${path}`, segments: [], prefixUnknown: false, query: [], body: [], paramsOpen: false,
    impl: "X.y", site: { file, line }, via: [{ at: { file, line }, rule: "test" }], provenance: { verb: "literal", path: "literal" }, alternatives: 1, language: "ts", region: "x",
  });
  const unread = (file: string, line: number, pathPrefix?: string): UnreadSite => ({ site: { file, line }, callee: "c", impl: "X.y", reason: "dynamic-path", snippet: "", language: "ts", region: "x", ...(pathPrefix ? { pathPrefix } : {}) });

  it("drops literals a fact's path, a fact's line or an unread site's prefix accounts for", () => {
    const hits = index.pathLike();
    const left = unaccounted(hits, [fact("/v1/customers/{id}/sources", "client.ts", 11), fact("/emails/{id}", "client.py", 7)], [unread("client.go", 13), unread("other.rb", 1, "/v1/charges")]);
    const shown = left.map((hit) => hit.text);
    expect(shown).not.toContain("/v1/customers/{id}");
    expect(shown).not.toContain("/v1/customers/{}/sources");
    expect(shown).not.toContain("/emails/{email_id}");
    expect(shown).not.toContain("/v2/inboxes/%s/drafts");
    expect(shown).not.toContain("/v1/charges/{id}");
    expect(shown).toContain("terminal/refunds");
    expect(shown).toContain("/v3/folders/{}/files");
  });

  it("reads a static prefix from an unread site's snippet", () => {
    expect(prefixOfSnippet('"/v1/customers/" + id')).toBe("/v1/customers");
    expect(prefixOfSnippet("`/inboxes/${id}/drafts`")).toBe("/inboxes");
    expect(prefixOfSnippet('f"/emails/{email_id}"')).toBe("/emails");
    expect(prefixOfSnippet("pathFromCaller()")).toBeUndefined();
    expect(prefixOfSnippet('"application"')).toBeUndefined();
  });
});

describe("indexWitness", () => {
  it("round-trips through its plain form, the way a worker sends it", () => {
    const again = indexWitness(structuredClone(witnessDataOf(index)));
    expect(again.size).toBe(index.size);
    expect(texts(again.search(["folders"]))).toEqual(texts(index.search(["folders"])));
    expect(again.pathLike().length).toBe(index.pathLike().length);
  });
});
