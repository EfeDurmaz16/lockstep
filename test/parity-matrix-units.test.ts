// The parity matrix's pure parts: the normal forms and their named rules, the shard split, the command line, and
// the README fence check of a catalog kit. The run on real hosts is test/parity-matrix.test.ts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseParityArgs } from "../src/commands/parity.js";
import { CATALOG_SCHEMA } from "../src/examples/catalog.js";
import { openContract } from "../src/contract/doc.js";
import { casesFromCatalog, wireContextOf } from "../src/parity/evidence.js";
import { checkFences } from "../src/parity/fences.js";
import { inShard, parityAllowances, parityOk, parityRan, parityTotals } from "../src/parity/matrix.js";
import { parityText } from "../src/parity/report.js";
import { curlAuth, normalResult, normalWire, queryDefaultsDropped, resultDifference, wireDifference, type WireContext } from "../src/parity/normalize.js";
import type { ParityReport } from "../src/parity/types.js";
import type { Exchange, WireRequest } from "../src/wirekit/exchange.js";

const CONTEXT: WireContext = { credential: "tok_1", headers: ["x-trace"], idempotencyHeader: "idempotency-key" };

function sent(request: Partial<WireRequest>, seq = 0): Exchange {
  return {
    seq,
    attempt: 0,
    stepIndex: 0,
    request: { method: "GET", path: "/v1/orders", query: "", headers: [], bodyBase64: "", bodyBytes: 0, httpVersion: "1.1", ...request },
    clientAborted: false,
    startedMs: 0,
    durationMs: 0,
  };
}

const wire = (request: Partial<WireRequest>) => normalWire([sent(request)], CONTEXT)!;
const json = (value: unknown): Pick<WireRequest, "bodyBase64" | "bodyBytes"> => {
  const bytes = Buffer.from(JSON.stringify(value));
  return { bodyBase64: bytes.toString("base64"), bodyBytes: bytes.length };
};

describe("the wire normal form", () => {
  it("drops the user agent and transport headers, orders declared headers and the query, and decodes the query", () => {
    const a = wire({ query: "status=paid&q=a%20b", headers: [["user-agent", "ts/1"], ["x-trace", "t1"], ["accept-encoding", "gzip"], ["authorization", "Bearer tok_1"]] });
    const b = wire({ query: "q=a+b&status=paid", headers: [["authorization", "Bearer tok_1"], ["x-trace", "t1"], ["user-agent", "python/3"]] });
    expect(wireDifference(a, b)).toBeUndefined();
    expect(a.query).toEqual([["q", "a b"], ["status", "paid"]]);
    expect(a.headers).toEqual([["x-trace", "t1"]]);
  });

  it("names the first part that differs: a dropped query parameter, a body field, the credential's place", () => {
    expect(wireDifference(wire({ query: "status=paid" }), wire({}))).toBe('query: [["status","paid"]] against []');
    expect(wireDifference(wire({ method: "POST", ...json({ a: 1, b: 2 }), headers: [["content-type", "application/json"]] }), wire({ method: "POST", ...json({ a: 1 }), headers: [["content-type", "application/json"]] }))).toBe(
      'body: {"json":{"a":1,"b":2}} against {"json":{"a":1}}',
    );
    expect(wireDifference(wire({ headers: [["authorization", "Bearer tok_1"]] }), wire({ headers: [["x-api-key", "tok_1"]] }))).toBe('auth: "bearer" against {"header":"x-api-key"}');
  });

  it("compares an idempotency key as present or absent, and counts a repeated request as an attempt", () => {
    expect(wireDifference(wire({ headers: [["idempotency-key", "k1"]] }), wire({ headers: [["idempotency-key", "k2"]] }))).toBeUndefined();
    expect(wireDifference(wire({ headers: [["idempotency-key", "k1"]] }), wire({}))).toBe("idempotencyKey: true against false");
    const retried = normalWire([sent({}), sent({}, 1)], CONTEXT)!;
    expect(wireDifference(wire({}), retried)).toBe("attempts: 1 against 2");
  });

  it("query-default: a query parameter sent once with the spec's declared default equals it left out, and only then", () => {
    const defaults = [["page", "1"]] as const;
    const none = wire({});
    // Hetzner's SDK pagers send the start page; the spec declares page's default as 1, so the server assumes it.
    expect(wireDifference(none, wire({ query: "page=1" }))).toBe('query: [] against [["page","1"]]');
    expect(queryDefaultsDropped(none, wire({ query: "page=1" }), defaults)).toEqual([["page", "1"]]);
    // Another value, a list, a parameter with no declared default, and no rule at all still differ.
    expect(queryDefaultsDropped(none, wire({ query: "page=2" }), defaults)).toBeUndefined();
    expect(queryDefaultsDropped(none, wire({ query: "page=1&page=1" }), defaults)).toBeUndefined();
    expect(queryDefaultsDropped(none, wire({ query: "per_page=1" }), defaults)).toBeUndefined();
    expect(queryDefaultsDropped(none, wire({ query: "page=1" }), undefined)).toBeUndefined();
    // The rule leaves every other part to the strict comparison, and is not used when the forms are already equal.
    expect(queryDefaultsDropped(none, wire({ query: "page=1", method: "POST" }), defaults)).toBeUndefined();
    expect(queryDefaultsDropped(wire({ query: "page=1" }), wire({ query: "page=1" }), defaults)).toBeUndefined();
  });

  it("query-default: takes only the scalar query defaults the operation's spec declares", () => {
    const dir = mkdtempSync(join(tmpdir(), "parity-defaults-"));
    try {
      const spec = join(dir, "spec.yaml");
      writeFileSync(spec, `openapi: 3.0.3
info: { title: Pages, version: "1" }
paths:
  /items:
    get:
      operationId: listItems
      parameters:
        - { name: page, in: query, schema: { type: integer, default: 1, minimum: 1 } }
        - { name: per_page, in: query, schema: { type: integer, default: 25 } }
        - { name: sort, in: query, schema: { type: string } }
        - { name: tags, in: query, schema: { type: array, items: { type: string }, default: [a] } }
        - { name: x-trace, in: header, schema: { type: string, default: t } }
      responses: { "200": { description: ok, content: { application/json: { schema: { type: array, items: { type: string } } } } } }
`);
      const operation = openContract(spec).operation("GET /items" as never)!;
      expect(wireContextOf(operation, "tok").queryDefaults).toEqual([["page", "1"], ["per_page", "25"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("answers an empty list when no value of a list's schema can be made, and says so on the case", () => {
    // GitHub's event payload: a oneOf whose public-event branch has no required member, so every generated payload
    // also matches public-event and fails the schema. The 17 event lists were refused on every surface.
    const dir = mkdtempSync(join(tmpdir(), "parity-empty-list-"));
    try {
      const spec = join(dir, "spec.yaml");
      const branch = (name: string, field: string) => `    ${name}: { type: object, required: [${field}], properties: { ${field}: { type: string } } }`;
      writeFileSync(spec, [
        "openapi: 3.0.3",
        'info: { title: Events, version: "1" }',
        "paths:",
        "  /events:",
        "    get:",
        "      operationId: listEvents",
        '      responses: { "200": { description: ok, content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/event" } } } } } }',
        "  /events/latest:",
        "    get:",
        "      operationId: getLatestEvent",
        '      responses: { "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/event" } } } } }',
        "components:",
        "  schemas:",
        "    event:",
        "      type: object",
        "      required: [payload]",
        `      properties: { payload: { oneOf: [${["create", "delete", "fork", "public", "watch"].map((name) => `{ $ref: "#/components/schemas/${name}" }`).join(", ")}] } }`,
        branch("create", "ref"),
        branch("delete", "ref_type"),
        branch("fork", "forkee"),
        "    public: { type: object }",
        branch("watch", "action"),
        "",
      ].join("\n"));
      const contract = openContract(spec);
      const entry = (id: string, operation: string) => ({ id, operation, purpose: "minimal" as const, values: { source: "synth" as const, path: {}, query: {}, headers: {} }, mode: "call" as const, files: {}, skip: {} });
      const catalog = { schema: CATALOG_SCHEMA, graph: "sha256:0", entries: [entry("listEvents#minimal", "GET /events"), entry("getLatestEvent#minimal", "GET /events/latest")] };
      const { cases, refused } = casesFromCatalog(catalog as never, contract, "");
      const list = cases.get("listEvents#minimal");
      expect(list?.script.steps.map((step) => step.respond.map((respond) => [respond.status, respond.body]))).toEqual([[[200, { json: [] }]]]);
      expect(list?.answer).toMatch(/^the stand-in answered an empty list, the one value the schema holds that could be made \(the 200 response: no value passes the schema/);
      // An object answer has no empty value the schema holds: still refused, with the reason.
      expect(refused.get("getLatestEvent#minimal")).toMatch(/^no answer can be made for it: the 200 response: no value passes the schema/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the credential's place off a curl example", () => {
    expect(curlAuth(`curl -H "Authorization: Bearer $GITHUB_API_KEY" https://x/y`)).toBe("bearer");
    expect(curlAuth(`curl -u "$KEY:" https://x/y`)).toBe("basic");
    expect(curlAuth(`curl -H 'X-Api-Key: '"$KEY" https://x/y`)).toEqual({ header: "x-api-key" });
    expect(curlAuth(`curl -b 'session='"$KEY" https://x/y`)).toEqual({ cookie: "session" });
    expect(curlAuth(`curl "https://x/y?api_key=$KEY"`)).toEqual({ query: "api_key" });
    expect(curlAuth("curl https://x/y")).toBe("none");
  });
});

describe("the result normal form", () => {
  const value = (v: unknown) => ({ kind: "value", value: v }) as const;

  it("unwraps the CLI page envelope, one page or a walk, and compares a page as its items", () => {
    const items = [{ id: 1 }];
    const http = normalResult(value({ data: items, next: "c2" }), { surface: "http", itemsPath: ["data"] });
    expect(resultDifference(http, normalResult(value({ data: items, next: null }), { surface: "cli", itemsPath: ["data"] }))).toBeUndefined();
    expect(resultDifference(http, normalResult(value({ data: items, complete: true }), { surface: "cli", itemsPath: ["data"] }))).toBeUndefined();
    // Only the CLI prints the envelope: on another surface, or around a value that is not a page, it is the value.
    const plain = normalResult(value(items), { surface: "http" });
    expect(resultDifference(plain, normalResult(value({ data: items, complete: true }), { surface: "cli" }))).toBeUndefined();
    expect(resultDifference(plain, normalResult(value({ data: items, complete: true }), { surface: "ts" }))).toBe('/: [{"id":1}] against {"data":[{"id":1}],"complete":true}');
    // An API answer that is only {data} (Adyen's Apple Pay session) is the value on every surface, the CLI's too.
    const session = normalResult(value({ data: "s_1" }), { surface: "http" });
    expect(resultDifference(session, normalResult(value({ data: "s_1" }), { surface: "cli" }))).toBeUndefined();
  });

  it("compares an example that printed the items it walked on the wire only, and treats no content as one value", () => {
    expect(normalResult(value(undefined), { surface: "ts", itemsPath: ["data"] })).toEqual({ kind: "printed" });
    expect(normalResult(value(undefined), { surface: "cli", itemsPath: ["data"] })).toEqual({ kind: "value", value: null });
    expect(resultDifference(normalResult(value(null), { surface: "http" }), normalResult(value(undefined), { surface: "go" }))).toBeUndefined();
  });

  it("names the first field that differs, and compares errors by status", () => {
    expect(resultDifference(normalResult(value({ id: "c", phone: "1" }), { surface: "http" }), normalResult(value({ id: "c" }), { surface: "mcp" }))).toBe('/phone: "1" against absent');
    const error = (status: number) => ({ kind: "error", error: { className: "ApiError", isSdkError: true, message: "m", status } }) as const;
    expect(resultDifference(normalResult(error(404), { surface: "http" }), normalResult(error(404), { surface: "ts" }))).toBeUndefined();
    expect(resultDifference(normalResult(error(404), { surface: "http" }), normalResult(error(500), { surface: "ts" }))).toBe("outcome: error 404 against error 500");
  });
});

describe("the run's split and verdict", () => {
  it("puts every example in exactly one shard, the same one every time", () => {
    const ids = Array.from({ length: 200 }, (_, at) => `op${at}#minimal`);
    for (const id of ids) expect([1, 2, 3, 4].filter((index) => inShard(id, [index, 4]))).toHaveLength(1);
    expect(ids.filter((id) => inShard(id, [2, 4]))).toEqual(ids.filter((id) => inShard(id, [2, 4])));
  });

  it("passes only when every cell matches or is excluded within the share", () => {
    const cell = (status: ParityReport["cells"][number]["status"]) => ({ example: "a#minimal", operation: "GET /a" as const, surface: "ts" as const, status, findings: [], ms: 1 });
    const report = (statuses: Array<ParityReport["cells"][number]["status"]>): ParityReport => ({
      schema: "lockstep.parity/1",
      graph: "sha256:0",
      surfaces: ["http", "ts"],
      cells: statuses.map(cell),
      ...parityTotals(statuses.map(cell)),
      ran: {},
      excluded: [],
      wallMs: 1,
    });
    expect(parityOk(report(Array(99).fill("match").concat(["excluded"])))).toBe(true);
    expect(parityOk(report(Array(98).fill("match").concat(["excluded", "excluded"])))).toBe(false);
    expect(parityOk(report(["match", "wire-diff"]))).toBe(false);
  });

  it("counts the http control apart from the kit's surfaces, in the totals, the share and the text", () => {
    const cell = (surface: ParityReport["cells"][number]["surface"], status: ParityReport["cells"][number]["status"], example = "a#minimal") => ({ example, operation: "GET /a" as const, surface, status, findings: [], ms: 1 });
    // One excluded ts cell in 100 surface cells is within the 1% share; counted over 200 cells with http it would hide a second.
    const cells = [...Array.from({ length: 100 }, (_, at) => cell("http", "match", `e${at}#minimal`)), ...Array.from({ length: 98 }, (_, at) => cell("ts", "match", `e${at}#minimal`)), cell("ts", "excluded", "e98#minimal"), cell("ts", "excluded", "e99#minimal")];
    const report: ParityReport = { schema: "lockstep.parity/1", graph: "sha256:0", surfaces: ["http", "ts"], cells, ...parityTotals(cells), ran: {}, excluded: [], wallMs: 1000 };
    expect(report.totals).toMatchObject({ match: 98, excluded: 2 });
    expect(report.control).toMatchObject({ match: 100, excluded: 0 });
    expect(parityOk(report)).toBe(false);
    const text = parityText(report, "kit").split("\n");
    expect(text[0]).toBe("lockstep parity kit: 100 examples on ts, 100 cells in 1.0 s");
    expect(text[1]).toBe("  match 98  wire-diff 0  result-diff 0  error 0  refused 0  excluded 2  not-run 0");
    expect(text[2]).toBe("  compared with http, the spec's own request judged against the same contract (it matches by construction): match 100");
  });

  it("counts and names the cells that match only under query-default, in the report and its text", () => {
    const cell = (surface: ParityReport["cells"][number]["surface"], example: string, allowance?: "query-default") => ({ example, operation: "GET /a" as const, surface, status: "match" as const, ...(allowance ? { allowance, detail: "equal under query-default (the spec's declared default): http sent nothing, this surface sent page=1" } : {}), findings: [], ms: 1 });
    const cells = [cell("http", "a#minimal"), cell("ts", "a#minimal", "query-default"), cell("go", "a#minimal", "query-default"), cell("http", "a#page"), cell("ts", "a#page", "query-default"), cell("cli", "a#page")];
    const allowances = parityAllowances(cells);
    expect(allowances.allowances?.["query-default"]).toMatchObject({ cells: 3, examples: [{ example: "a#minimal", surface: "ts" }, { example: "a#minimal", surface: "go" }, { example: "a#page", surface: "ts" }] });
    expect(parityAllowances([cell("ts", "a#minimal")])).toEqual({});
    const report: ParityReport = { schema: "lockstep.parity/1", graph: "sha256:0", surfaces: ["http", "ts", "go", "cli"], cells, ...parityTotals(cells), ran: {}, excluded: [], ...allowances, wallMs: 1 };
    expect(parityText(report, "kit")).toContain("  match only under query-default (a query parameter sent with the default the spec declares equals it left out): 3 cells of 2 examples\n");
    const answered: ParityReport = { ...report, cells: [{ ...cells[0]!, detail: "the stand-in answered an empty list, the one value the schema holds that could be made (x)" }, ...cells.slice(1)] };
    expect(parityText(answered, "kit")).toContain("  the stand-in answered an empty list for 1 example: no other value of the schema could be made, so they compare the request and an empty answer\n");
  });

  it("says which files each column ran: ts, cli and mcp compiled, python and go from source", () => {
    const ran = parityRan({
      ts: { name: "harbor", entry: "dist/sdk/index.mjs", clientExport: "HarborClient" },
      python: { name: "harbor", importRoot: "src", module: "harbor", clientClass: "HarborClient", asyncClientClass: "AsyncHarborClient" },
      go: { module: "example.com/harbor", dir: "go", pkg: "harbor", constructor: "NewClient" },
      cli: { bin: "harbor", entry: "bin/harbor.mjs" },
      mcp: { bin: "harbor-mcp", entry: "bin/harbor-mcp.mjs", mode: "code" },
    });
    const report: ParityReport = { schema: "lockstep.parity/1", graph: "sha256:0", surfaces: ["http", "ts", "python", "python-async", "go", "cli", "mcp"], cells: [], ...parityTotals([]), ran, excluded: [], wallMs: 1 };
    const text = parityText(report, "kit");
    expect(text).toContain("  ran compiled files: ts dist/sdk/index.mjs, cli bin/harbor.mjs, mcp bin/harbor-mcp.mjs; a TypeScript source edited since generation does not reach them (lockstep verify finds it)\n");
    expect(text).toContain("  ran source: python src/harbor, python-async src/harbor, go go\n");
  });
});

describe("lockstep parity's command line", () => {
  it("reads the kit, the surfaces, the shard, the jobs and the switches", () => {
    const parsed = parseParityArgs(["kit", "--surfaces", "http,cli", "--shard", "2/8", "--jobs", "3", "--record", "--json"]);
    expect(parsed).toMatchObject({ options: { surfaces: ["http", "cli"], shard: [2, 8], jobs: 3, record: true }, json: true });
    expect("kit" in parsed && parsed.kit.endsWith("/kit")).toBe(true);
  });

  it("names a wrong value", () => {
    expect(parseParityArgs(["--shard", "2"])).toEqual({ error: "--shard 2: expected i/n, such as 1/4" });
    expect(parseParityArgs(["--jobs", "0"])).toEqual({ error: "--jobs 0: expected a positive integer" });
    expect(parseParityArgs(["--frobnicate"])).toEqual({ error: "unknown flag --frobnicate for parity" });
    expect(parseParityArgs(["a", "b"])).toEqual({ error: "parity takes one kit folder, not 2" });
  });
});

describe("the README fences of a catalog kit", () => {
  const kit = mkdtempSync(join(tmpdir(), "parity-fences-"));
  afterAll(() => rmSync(kit, { recursive: true, force: true }));
  mkdirSync(join(kit, "examples", "ts"), { recursive: true });
  const entry = { id: "getThing#minimal", operation: "GET /things/{id}", purpose: "minimal", values: { source: "synth", path: { id: "t1" }, query: {}, headers: {} }, mode: "call", files: { ts: { path: "examples/ts/things.ts", tag: "getThing#minimal" } }, skip: {} };
  writeFileSync(join(kit, "examples", "catalog.yaml"), `# test\n${JSON.stringify({ schema: CATALOG_SCHEMA, graph: "sha256:0", entries: [entry] })}\n`);
  writeFileSync(join(kit, "examples", "ts", "things.ts"), ['export const examples = {', '  "getThing#minimal": async (client) => {', "    // snippet-start:[getThing#minimal]", '    const result = await client.things.get("t1");', "    // snippet-end:[getThing#minimal]", "    return result;", "  },", "};", ""].join("\n"));
  const readme = (fences: string[]) => writeFileSync(join(kit, "README.md"), `# Things\n\n${fences.join("\n\n")}\n`);

  it("passes includes whose text is the tested example's and static kinds", () => {
    readme(["<!-- example: getThing#minimal ts -->\n```ts\nconst result = await client.things.get(\"t1\");\n```", "<!-- static: output getThing#minimal -->\n```json\n{}\n```", "<!-- static: install -->\n```bash\nnpm install\n```"]);
    expect(checkFences(kit)).toEqual({ fences: 3, included: 1, statics: 2, findings: [] });
  });

  it("finds a fence with no marker and a fence whose text is not the example's", () => {
    readme(["```ts\nconst result = await client.things.get(\"t1\");\n```", "<!-- example: getThing#minimal ts -->\n```ts\nconst result = await client.things.fetch(\"t1\");\n```", "<!-- example: gone#minimal ts -->\n```ts\nx\n```"]);
    const check = checkFences(kit);
    expect(check).toMatchObject({ fences: 3, included: 0, statics: 0 });
    expect(check.findings.map((finding) => [finding.code, finding.blame, finding.claim])).toEqual([
      ["LS-PARITY-FENCE", "docs", "README.md:3 the fence is not an include of a tested example: no <!-- example: <id> <lang> --> marker on the line before it"],
      ["LS-PARITY-FENCE", "docs", "README.md:8 the fence is not the tested text of getThing#minimal ts (examples/ts/things.ts)"],
      ["LS-PARITY-FENCE", "docs", "README.md:13 the marker names gone#minimal, which examples/catalog.yaml does not hold"],
    ]);
  });
});
