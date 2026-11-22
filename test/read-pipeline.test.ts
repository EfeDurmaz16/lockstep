// readSdk with every producer wired (design 4.7): the evaluator and the client graph next to the old
// extractors, generator runtime sink rows gated on a detected generator, and the evaluator's value bound.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { resolveCalls } from "../src/read/eval/callgraph.js";
import { summarize } from "../src/read/eval/summaries.js";
import { listSourceFiles } from "../src/read/files.js";
import { lowerTree } from "../src/read/frontends/treesitter.js";
import { clientGraph } from "../src/read/graph/client-graph.js";
import { declaredSurface, entryOf } from "../src/read/graph/entry.js";
import { readSdk } from "../src/read/index.js";
import { judgedRequests } from "../src/read/model.js";
import { sinkRowsOf } from "../src/read/sinks/index.js";
import { readSnippet, readSnippetModel } from "./helpers/read.js";

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "read-pipeline-"));
  scratch.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe("readSdk runs the evaluator next to the old extractors", () => {
  it("reads a request only the evaluator can follow, and links it to the client graph's method", async () => {
    // The verb is a frozen-object constant and the path is joined in a helper: the old extractors read neither.
    const dir = tree({
      "package.json": JSON.stringify({ name: "acme", main: "client.ts" }),
      "client.ts": [
        "// Synthetic fixture (no third-party code).",
        'const VERBS = Object.freeze({ GET: "GET", POST: "POST" });',
        'function joinPath(...parts: string[]): string { return "/" + parts.join("/"); }',
        "export class Widgets {",
        "  constructor(private readonly client: Acme) {}",
        '  list() { return this.client.send(VERBS.GET, joinPath("widgets")); }',
        "}",
        "export class Acme {",
        "  readonly widgets = new Widgets(this);",
        '  send(method: string, path: string) { return fetch("https://api.acme.test" + path, { method }); }',
        "}",
      ].join("\n"),
    });
    const { model } = await readSdk(dir);
    expect(model.producers).toEqual(["evaluator", "legacy-extractor"]);
    expect(judgedRequests(model).map((fact) => `${fact.verb} ${fact.pathTemplate} ${fact.impl} ${fact.provenance.verb}`)).toEqual(["GET /widgets Widgets.list summary"]);
    const method = model.methods.find((node) => node.callPath === "widgets.list");
    expect(method?.requests).toEqual([judgedRequests(model)[0]!.id]);
    expect(model.abstain).toBeUndefined();
  });

  it("does not count the evaluator's unread sites where the old extractors read the language, and does where they saw nothing", async () => {
    // A URL built from a route table loaded at run time: the old extractors drop the call, the evaluator lists it.
    const opaque = 'class Notes {\n  constructor(o) { this.o = o; }\n  list() { const r = ROUTES.list; return fetch(this.o.host + r.p, { method: r.m }); }\n';
    const seen = tree({
      "package.json": JSON.stringify({ name: "seen", main: "client.js" }),
      "routes.json": JSON.stringify({ list: { m: "GET", p: "/notes" } }),
      "client.js": `// Synthetic.\nconst ROUTES = require("./routes.json");\n${opaque}  tags() { return this.http.get("/tags"); }\n}\nmodule.exports = { Notes };\n`,
    });
    const blind = tree({
      "package.json": JSON.stringify({ name: "blind", main: "client.js" }),
      "routes.json": JSON.stringify({ list: { m: "GET", p: "/notes" } }),
      "client.js": `// Synthetic.\nconst ROUTES = require("./routes.json");\n${opaque}}\nmodule.exports = { Notes };\n`,
    });
    const read = (await readSdk(seen)).model;
    expect(read.unread.filter((site) => site.callee === "fetch")).toEqual([]);
    expect(read.notes.join(" ")).toMatch(/js: \d+ unread site\(s\) of the evaluator not counted while the old extractors read the language/);
    const unread = (await readSdk(blind)).model;
    expect(unread.unread.map((site) => `${site.callee} ${site.reason}`)).toEqual(["fetch verb-unknown"]);
    expect(unread.abstain?.code).toBe("call-style-unread");
  });
});

describe("sink rows of a generator's runtime", () => {
  it("apply only when that generator was detected, so a hand-written self._get never reads as a Stainless call", async () => {
    const python = sinkRowsOf("python", undefined);
    expect(python.some((row) => row.generator !== undefined)).toBe(false);
    expect(sinkRowsOf("python", { name: "stainless", evidence: [] }).some((row) => row.generator === "stainless")).toBe(true);
    expect(sinkRowsOf("ts", { name: "castiron", evidence: [] }).some((row) => row.generator === "stainless")).toBe(true);
    const dir = tree({
      "client.py": "# Synthetic.\nclass Jikan:\n    def anime(self, anime_id):\n        return self._get('anime', anime_id)\n\n    def _get(self, kind, ident):\n        return self.session.get(self.base + '/' + kind + '/' + str(ident))\n",
    });
    const { model } = await readSdk(dir);
    expect(judgedRequests(model).filter((fact) => fact.pathTemplate === "/anime")).toEqual([]);
  });
});

describe("a generator detected by PR 2's fingerprint turns on its runtime sink rows", () => {
  it("reads a Stainless self._get once .stats.yml names the generator, and not without it", async () => {
    const client = "# Synthetic.\nclass Files:\n    def list(self):\n        return self._get('/files', cast_to=object)\n";
    const stainless = await readSnippetModel("python", { ".stats.yml": "configured_endpoints: 1\n", "files.py": client });
    expect(stainless.generator).toMatchObject({ name: "stainless" });
    expect(judgedRequests(stainless).map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["GET /files"]);
    const hand = await readSnippetModel("python", { "files.py": client });
    expect(hand.generator).toBeUndefined();
    expect(judgedRequests(hand).filter((fact) => fact.pathTemplate === "/files")).toEqual([]);
  });
});

describe("readSnippet reads with the old extractors off", () => {
  it("reads a TypeScript fetch literal, a Python requests.get and a Go http.NewRequest", async () => {
    const shapes = (facts: Awaited<ReturnType<typeof readSnippet>>): string[] => facts.map((fact) => `${fact.verb} ${fact.pathTemplate}`).sort();
    expect(shapes(await readSnippet("ts", { "client.ts": '// Synthetic.\nexport async function listNotes() {\n  return fetch("https://api.example.test/v1/notes", { method: "POST" });\n}\n' }))).toEqual(["POST /v1/notes"]);
    expect(shapes(await readSnippet("python", { "client.py": '# Synthetic.\nimport requests\n\ndef list_notes():\n    return requests.get("https://api.example.test/v1/notes")\n' }))).toEqual(["GET /v1/notes"]);
    expect(
      shapes(
        await readSnippet("go", {
          "go.mod": "module example.test/notes\n\ngo 1.22\n",
          "client.go": '// Synthetic.\npackage notes\n\nimport "net/http"\n\nfunc DeleteNote() (*http.Request, error) {\n\treturn http.NewRequest("DELETE", "https://api.example.test/v1/notes/1", nil)\n}\n',
        }),
      ),
    ).toEqual(["DELETE /v1/notes/1"]);
  });

  it("lists no old extractor among the producers with legacy off, and keeps it in dual mode", async () => {
    const files = { "client.ts": '// Synthetic.\nexport async function listNotes() {\n  return fetch("https://api.example.test/v1/notes");\n}\n' };
    expect((await readSnippetModel("ts", files)).producers).not.toContain("legacy-extractor");
    expect((await readSnippetModel("ts", files, { legacy: "dual" })).producers).toContain("legacy-extractor");
  });

  it("keeps a URL's text when a field of it is set (url.search = q), instead of turning it into an object", async () => {
    const client = '// Synthetic.\nexport async function search(q: string) {\n  const url = new URL("https://api.example.test/v1/things");\n  url.search = q;\n  return fetch(url, { method: "POST" });\n}\n';
    expect((await readSnippet("ts", { "client.ts": client })).map((fact) => `${fact.verb} ${fact.pathTemplate}`)).toEqual(["POST /v1/things"]);
  });
});

describe("the evaluator's values stay bounded", () => {
  it("reads a Go client that keeps itself in the field of every service it builds", async () => {
    const services = Array.from({ length: 30 }, (_, index) => `S${index}`);
    const dir = tree({
      "go.mod": "module example.test/acme\n\ngo 1.22\n",
      "client.go": [
        "// Synthetic fixture.",
        "package acme",
        "",
        "import \"net/http\"",
        "",
        "type Client struct {",
        "\thttp *http.Client",
        ...services.map((name) => `\t${name} *${name}Svc`),
        "}",
        "",
        ...services.map((name) => `type ${name}Svc struct {\n\tclient *Client\n}\n`),
        "func New() *Client {",
        "\tc := &Client{http: &http.Client{}}",
        ...services.map((name) => `\tc.${name} = &${name}Svc{client: c}`),
        "\treturn c",
        "}",
      ].join("\n"),
    });
    const files = listSourceFiles(dir).files;
    const { facts } = await lowerTree("go", files);
    const rows = sinkRowsOf("go", undefined);
    const graph = resolveCalls(facts, rows);
    const started = Date.now();
    summarize(facts, graph, rows);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe("the Python client graph", () => {
  it("walks the stripe-python lazy service table from the client the package exports", async () => {
    const root = resolve("test/fixtures/read/python/stripe");
    const { facts } = await lowerTree("python", listSourceFiles(root).files);
    const rows = sinkRowsOf("python", undefined);
    const graph = resolveCalls(facts, rows);
    const summaries = summarize(facts, graph, rows);
    const entry = entryOf(facts, declaredSurface(root, "python"));
    expect(entry).toMatchObject({ kind: "class", exportName: "StripeClient", keywords: { token: "api_key" } });
    const paths = clientGraph(facts, summaries, entry, { graph }).methods.map((method) => method.callPath);
    expect(paths).toContain("v1.customers.retrieve");
  });
});
