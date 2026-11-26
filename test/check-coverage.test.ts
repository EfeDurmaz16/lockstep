import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkJson, formatCheck, localFlagConflict, runLocalCheck } from "../src/check.js";
import { buildCoverage, parseOmissionThreshold, routeKey, withinOmissionThreshold } from "../src/check-coverage.js";
import { detachedIr, generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import type { ApiIR } from "../src/ir.js";
import { loadRawSpec } from "../src/raw-oracle.js";
import { plantLie } from "./helpers/plant.js";

const NOTES = resolve("test/fixtures/swagger2-notes.yaml");
const HARBOR = resolve("examples/harbor/openapi.yaml");

/**
 * The audit's lossy kit: `login()` takes no credentials and `uploadAttachment(id)`
 * takes no file. Today the parser produces that IR by itself (it does not read
 * Swagger 2 `formData`). Stripping the bodies keeps the fixture lossy after the
 * parser learns to read them, so this test keeps guarding the oracle.
 */
function lossyNotes(): ApiIR {
  // Detached from its graph, so the native kits are generated from the stripped IR and are lossy too.
  const ir = detachedIr(parseOpenApi("notes", readFileSync(NOTES, "utf8")));
  for (const op of ir.resources.flatMap((resource) => resource.operations)) {
    if (op.path === "/login" || op.path.endsWith("/attachments")) {
      delete op.body;
      delete op.bodyEncoding;
      op.bodyRequired = false;
    }
  }
  return ir;
}

describe("check coverage and the raw-spec oracle", () => {
  it("fails the lossy login and upload kit that the IR-built server agrees with", async () => {
    const ir = lossyNotes();

    // Without the document the proof is circular: kit and server share the IR, and it passes.
    const circular = await runLocalCheck(ir, { limit: 6 });
    expect(circular.ok, formatCheck(circular)).toBe(true);
    expect(circular.oracle.status).toBe("unavailable");
    expect(formatCheck(circular)).toContain("a construct the parser dropped is invisible to this run");

    const report = await runLocalCheck(ir, { limit: 6, rawSpec: loadRawSpec(NOTES) });
    const text = formatCheck(report);
    expect(report.ok).toBe(false);
    // Proposed and runnable are different counts; both lines say which is which.
    const [, proposed, runnable] = /✓ (\d+) proposed scenarios, (\d+) runnable,/.exec(text) ?? [];
    expect(Number(runnable)).toBe(report.scenarios);
    expect(Number(proposed)).toBeGreaterThan(report.scenarios);
    expect(report.summary).toContain(`over ${runnable} runnable of ${proposed} proposed scenarios`);
    expect(report.oracle.status).toBe("fail");
    expect(report.oracle.violations.map((row) => `${row.operation} ${row.kind}`).sort()).toEqual([
      "POST /login body-missing",
      "POST /notes/{id}/attachments body-missing",
    ]);
    const claim = report.claims.find((row) => row.id === "1");
    expect(claim?.ok).toBe(false);
    expect(claim?.detail).toContain("POST /login: no request body was sent; the spec requires one (application/x-www-form-urlencoded) with username, password");
    expect(claim?.detail).toContain("POST /notes/{id}/attachments: no request body was sent; the spec requires one (multipart/form-data) with file");
    expect(report.operationCoverage.filter((row) => row.status === "failed").map((row) => row.operation).sort()).toEqual([
      "POST /login",
      "POST /notes/{id}/attachments",
    ]);
    expect(text).toContain("Result: FAIL");
  }, 120_000);

  it("keeps Harbor green with the oracle on and accounts for every declared operation", async () => {
    const ir = parseOpenApi("harbor", readFileSync(HARBOR, "utf8"));
    const report = await runLocalCheck(ir, { limit: 12, rawSpec: loadRawSpec(HARBOR) });
    expect(report.ok, formatCheck(report)).toBe(true);
    expect(report.oracle).toMatchObject({ status: "pass", dialect: "openapi", violations: [] });
    expect(report.oracle.requests).toBeGreaterThan(20);
    const c = report.coverage;
    expect(c.proven + c.swept + c.failed + c.skipped + c.omitted + c.waived).toBe(c.declared);
    expect(c.declared).toBe(ir.source.operationCount);
    expect(c.failed).toBe(0);
    expect(c.proven).toBeGreaterThan(0);
    // Every request the kit made was seen by the oracle on an operation the document declares.
    expect(report.operationCoverage.filter((row) => row.status === "proven" || row.status === "swept").every((row) => row.oracle === "pass")).toBe(true);

    const json = checkJson(ir, report);
    expect(Object.keys(json)).toEqual(["schema", "ok", "result", "summary", "coverage", "claims", "oracle", "operations", "omissions"]);
    expect(json).toMatchObject({ schema: "lockstep.check/v2", ok: true, result: "PASS", omissions: [] });
    expect(json.operations).toHaveLength(c.declared);
    expect(Object.keys(json.operations[0]!).sort()).toEqual(["causes", "languages", "operation", "operationId", "oracle", "resource", "status"]);
    expect(json.summary).toMatch(/^Proven: \d+ operations in 3 languages over \d+ runnable of \d+ proposed scenarios\. Swept: \d+ operations? in TypeScript only\./);
  }, 120_000);

  it("leaves unreached operations skipped, not verified, when the sweep is off", async () => {
    const ir = parseOpenApi("harbor", readFileSync(HARBOR, "utf8"));
    const report = await runLocalCheck(ir, { limit: 1, claims: false, sweep: false });
    expect(report.coverage.swept).toBe(0);
    expect(report.coverage.skipped).toBeGreaterThan(0);
    const causes = report.operationCoverage.filter((row) => row.status === "skipped").map((row) => row.causes.join(" "));
    expect(causes).toContain("no sampled scenario reached it and the sweep is disabled");
    // The one scenario is the unauthorized probe: a 401 on every client is not a success path.
    expect(causes).toContain("only an error path ran: a sampled scenario reached it and got 401, and the sweep is disabled");
    expect(causes.every((cause) => cause.endsWith("the sweep is disabled"))).toBe(true);
    expect(report.coverage.percent).toBeLessThan(100);
  }, 120_000);
});

describe("each of the four claims can go red", () => {
  const ir = parseOpenApi("harbor", readFileSync(HARBOR, "utf8"));
  const rawSpec = loadRawSpec(HARBOR);
  const base = generateSurfaces(ir).files;
  const mutate = (file: string, from: string | RegExp, to: string): Record<string, string> => {
    const before = base[file] ?? "";
    const after = before.replace(from, to);
    expect(after, `mutation target missing in ${file}`).not.toBe(before);
    return { ...base, [file]: after };
  };
  const red = async (files: Record<string, string>) => {
    const report = await runLocalCheck(ir, { limit: 6, files, rawSpec });
    expect(report.ok).toBe(false);
    return { report, ids: report.claims.filter((row) => !row.ok).map((row) => row.id) };
  };

  it("claim 1: a TypeScript SDK that drops every request body", async () => {
    // The vendored runtime's one body encoder (sdk/core/request.ts) sends nothing.
    const files = mutate("sdk/core/request.ts", "  if (body === undefined) return undefined;", "  if (body !== null) return undefined;");
    const { report, ids } = await red(files);
    expect(ids).toContain("1");
    const detail = report.claims.find((row) => row.id === "1")?.detail ?? "";
    // The oracle names the dropped body by itself, and names who sent it.
    expect(detail).toMatch(/raw-spec oracle \/ POST \S+: no request body was sent; the spec requires one \(application\/json\)/);
    expect(detail).toContain("sent by generated client");
    expect(detail).not.toContain("HTTP harness");
  }, 120_000);

  it("claim 1: a wrong route on an operation no scenario may reach (audit mutation M02)", async () => {
    // On main this passed: listOrderItems was outside the sample. The sweep
    // calls every modeled operation once, so the bad route has nowhere to hide.
    // The native kit's methods send through one static descriptor each; the route lives in it.
    const files = mutate("sdk/resources/orders.ts", '"key":"GET /v1/orders/{id}/items","method":"get","path":"/v1/orders/{id}/items"', '"key":"GET /v1/orders/{id}/items","method":"get","path":"/v1/orders/{id}/itemz"');
    const { report, ids } = await red(files);
    expect(ids).toContain("1");
    const row = report.operationCoverage.find((entry) => entry.operation === "GET /v1/orders/{id}/items");
    expect(row?.status).toBe("failed");
    expect(row?.causes.join(" ")).toMatch(/itemz|no route|declares no such path/);
    // The other half of the proof: with the sweep off the same kit passes, so
    // the sweep is what catches it.
    const off = await runLocalCheck(ir, { limit: 6, files, rawSpec, sweep: false });
    expect(off.ok, formatCheck(off)).toBe(true);
    expect(off.operationCoverage.find((entry) => entry.operation === "GET /v1/orders/{id}/items")?.status).toBe("skipped");
  }, 120_000);

  // The sweep used to read the client's error text to decide skip versus fail,
  // and a client that mangles a good answer wrote the same text as a server that
  // sent a bad one. Each of these passed with the operation marked skipped and
  // the stand-in server blamed. The verdict now comes from the HTTP answer.
  // The native list-items method: one runtime call, which takes a .then over its value.
  // The response type name is the planner's (it moves when type naming does); the mutation keys on the call.
  const ITEMS_RETURN = /(return this\.#client\.call<\w+>\(_OP_ORDERS_LIST_ITEMS, \{ path: \[id\] \}, options\));/;
  const swept = async (files: Record<string, string>) => {
    const report = await runLocalCheck(ir, { limit: 6, claims: false, files, rawSpec });
    const row = report.operationCoverage.find((entry) => entry.operation === "GET /v1/orders/{id}/items");
    return { report, row };
  };

  it("sweep: an SDK that strips a required field from each row fails", async () => {
    const files = mutate("sdk/resources/orders.ts", ITEMS_RETURN, "$1.then((value) => (value as any[]).map((row: any) => { const copy = { ...row }; delete copy.sku; return copy; })) as any;");
    const { report, row } = await swept(files);
    expect(report.ok).toBe(false);
    expect(row?.status).toBe("failed");
    expect(row?.causes.join(" ")).toMatch(/^generated TypeScript: .*sku/);
    expect(row?.causes.join(" ")).not.toContain("reference server");
  }, 120_000);

  it("sweep: an SDK that returns another shape than the array it was sent fails", async () => {
    const files = mutate("sdk/resources/orders.ts", ITEMS_RETURN, "$1.then(() => ({})) as any;");
    const { report, row } = await swept(files);
    expect(report.ok).toBe(false);
    expect(row?.status).toBe("failed");
    expect(row?.causes.join(" ")).toMatch(/expected array/);
  }, 120_000);

  it("sweep: an SDK that throws a missing-argument error before sending fails", async () => {
    const files = mutate(
      "sdk/resources/orders.ts",
      // The native method: orders.listItems on OrdersResource.
      /(listItems\(id: string, options\?: RequestOptions\): APIPromise<\w+> \{)/,
      '$1\n    if (id) throw new Error("missing required argument id");',
    );
    const { report, row } = await swept(files);
    expect(report.ok).toBe(false);
    expect(row?.status).toBe("failed");
    expect(row?.causes.join(" ")).toContain("missing required argument id");
  }, 120_000);

  it("claim 2: a CLI whose JSON is not the SDK's", async () => {
    // The #93 CLI's JSON writer.
    const files = mutate(
      "cli.ts",
      'out((shaped === undefined ? "null" : JSON.stringify(shaped)) + "\\n");',
      'out((shaped === undefined ? "null" : JSON.stringify(shaped)) + " \\n");',
    );
    expect((await red(files)).ids).toEqual(["2"]);
  }, 120_000);

  it("claim 3: an MCP execute that wraps the SDK's answer", async () => {
    const files = mutate("mcp.ts", 'return runInWorker("execute", code);', 'return { wrapped: await runInWorker("execute", code) };');
    expect((await red(files)).ids).toEqual(["3"]);
  }, 120_000);

  it("claim 4: a README example that documents another call", async () => {
    // The #95 README documents the read with its output; point it at a record that does not exist.
    const files = mutate("README.md", 'const order = await client.orders.get("order_1");', 'const order = await client.orders.get("order_missing");');
    expect((await red(files)).ids).toEqual(["4"]);
  }, 120_000);
});

describe("a GitLab path with literal parentheses", () => {
  // GitLab writes `/groups/{id}/(-/)epics`. The oracle accepts the request as
  // written. The stand-in server used to have no route for it (its own path
  // compiler read the parentheses as a regex group) and skipped it as a stand-in
  // limit. It now routes through the kernel matcher (src/match/route.ts), which
  // reads `(-` and `)epics` as literal segments, so the operation is checked like
  // any other: changed on purpose with the route matcher swap.
  const doc = {
    openapi: "3.0.3",
    info: { title: "groups", version: "1" },
    paths: {
      "/groups/{id}": { get: { operationId: "getGroup", parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Group" } } } } } } },
      "/groups/{id}/(-/)epics": { get: { operationId: "listEpics", parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { $ref: "#/components/schemas/Group" } } } } } } } },
    },
    components: { schemas: { Group: { type: "object", required: ["id"], properties: { id: { type: "integer" }, name: { type: "string" } } } } },
  };

  it("is routed by the stand-in server and checked, and the run is not failed by it", async () => {
    const ir = parseOpenApi("groups", JSON.stringify(doc));
    const report = await runLocalCheck(ir, { limit: 1, claims: false, rawSpec: doc });
    const row = report.operationCoverage.find((entry) => entry.operation === "GET /groups/{id}/(-/)epics");
    expect(row, formatCheck(report)).toMatchObject({ status: "swept", oracle: "pass" });
    expect(report.coverage.failed).toBe(0);
    expect(report.ok, formatCheck(report)).toBe(true);
  }, 120_000);
});

describe("an operation a scenario reached only on an error path", () => {
  // PayPal Orders: GET /v2/checkout/orders/{id} is reached by the expected-404
  // scenario only. Agreeing on a 404 says nothing about the success decode, so
  // that operation must stay eligible for the sweep instead of counting as proven.
  const PAYPAL = resolve("corpus/raw/paypal-orders.json");
  const ir = parseOpenApi("paypal", readFileSync(PAYPAL, "utf8"));
  const rawSpec = loadRawSpec(PAYPAL);
  const GET_ORDER = "GET /v2/checkout/orders/{id}";

  it("is not counted proven, and the sweep reaches its success path", async () => {
    const report = await runLocalCheck(ir, { limit: 20, claims: false, rawSpec });
    const row = report.operationCoverage.find((entry) => entry.operation === GET_ORDER);
    expect(row?.status, formatCheck(report)).toBe("swept");
    expect(report.ok, formatCheck(report)).toBe(true);
  }, 120_000);

  it("fails a TypeScript SDK whose get-order decode is broken", async () => {
    const files = generateSurfaces(ir, { sanitizeIds: true }).files;
    // The native get-order method: one runtime call whose decoded value is replaced after the response arrived.
    plantLie(
      files,
      "sdk/resources/",
      /(return this\.#client\.call<\w+>\(_OP_CHECKOUT_ORDERS_GET, [^\n]*, options\));/,
      "$1.then(() => ({ mangled: true })) as never;",
    );
    const report = await runLocalCheck(ir, { limit: 20, claims: false, rawSpec, files });
    const row = report.operationCoverage.find((entry) => entry.operation === GET_ORDER);
    expect(row?.status, formatCheck(report)).toBe("failed");
    expect(report.ok).toBe(false);
  }, 120_000);

  it("names the error path when nothing reached a success", async () => {
    const report = await runLocalCheck(ir, { limit: 20, claims: false, rawSpec, sweep: false });
    const row = report.operationCoverage.find((entry) => entry.operation === GET_ORDER);
    expect(row, formatCheck(report)).toMatchObject({ status: "skipped", languages: [] });
    expect(row?.causes).toEqual(["only an error path ran: a sampled scenario reached it and got 404, and the sweep is disabled"]);
    expect(report.coverage.percent).toBeLessThan(100);
  }, 120_000);
});

describe("claims 2 and 3 call what the spec accepts", () => {
  // Cut from the public Notion document. The call picker used to take
  // GET /v1/comments, which requires a block_id query value it never sends, and
  // the oracle turned claims 2 and 3 red over a request check built itself.
  // main passed this spec; it must stay green.
  const NOTION = resolve("test/fixtures/notion-comments.json");
  // Cut from funtranslations: the one read requires a `text` query value, so
  // there is no call the picker can make the way the spec accepts.
  const BRAILLE = resolve("test/fixtures/funtranslations-braille.json");

  it("picks a call with no required query input and stays green", async () => {
    const ir = parseOpenApi("notion", readFileSync(NOTION, "utf8"));
    const report = await runLocalCheck(ir, { limit: 3, rawSpec: loadRawSpec(NOTION) });
    const text = formatCheck(report);
    expect(report.claims.filter((row) => !row.ok).map((row) => row.id), text).toEqual([]);
    expect(report.oracle.violations, text).toEqual([]);
    expect(report.oracle.excused ?? []).toEqual([]);
    expect(report.ok, text).toBe(true);
  }, 120_000);

  it("falls back to the old pick and lists, without counting, the input check left out", async () => {
    const ir = parseOpenApi("braille", readFileSync(BRAILLE, "utf8"));
    const report = await runLocalCheck(ir, { limit: 3, rawSpec: loadRawSpec(BRAILLE) });
    const text = formatCheck(report);
    // Claims 1 and 4 have nothing runnable in this one-operation cut (no value
    // for `text` to synthesize); 2 and 3 are the subject here.
    expect(report.claims.filter((row) => row.id === "2" || row.id === "3").every((row) => row.ok), text).toBe(true);
    expect(report.oracle.violations, text).toEqual([]);
    expect(report.oracle.status).toBe("pass");
    expect(report.oracle.excused?.map((row) => `${row.operation} ${row.kind} ${row.phase}`)).toEqual(["GET /translate/braille parameter cli and mcp"]);
    expect(text).toContain("1 rejection not counted: check built that request itself without an input the kit exposes");
  }, 120_000);

  it("still fails a parameter the kit lost, even on the fallback pick", async () => {
    const ir = parseOpenApi("braille", readFileSync(BRAILLE, "utf8"));
    for (const op of ir.resources.flatMap((resource) => resource.operations)) op.queryParams = [];
    const report = await runLocalCheck(ir, { limit: 3, rawSpec: loadRawSpec(BRAILLE) });
    expect(report.ok).toBe(false);
    expect(report.oracle.violations.map((row) => row.message)).toContain("required query parameter text was not sent");
    expect(report.oracle.excused ?? []).toEqual([]);
  }, 120_000);
});

describe("a body the document leaves optional but whose fields it requires", () => {
  // Adyen Checkout marks 1 of 24 request bodies `required: true`. The oracle
  // read the other 23 as optional, so a kit that sent no body to POST /payments
  // passed as swept with the oracle silent.
  const ADYEN = resolve("corpus/raw/adyen-checkout.json");
  const rawSpec = loadRawSpec(ADYEN);

  it("fails a kit that drops every POST body, and keeps the honest kit green", async () => {
    const honest = await runLocalCheck(parseOpenApi("adyen", readFileSync(ADYEN, "utf8")), { limit: 3, claims: false, rawSpec });
    expect(honest.oracle.violations, formatCheck(honest)).toEqual([]);
    expect(honest.ok, formatCheck(honest)).toBe(true);

    // Detached from its graph, so the native kits are generated from the stripped IR and drop the bodies too.
    const lossy = detachedIr(parseOpenApi("adyen", readFileSync(ADYEN, "utf8")));
    for (const op of lossy.resources.flatMap((resource) => resource.operations)) {
      if (op.method.toUpperCase() === "POST" && op.body) {
        delete op.body;
        delete op.bodyEncoding;
        op.bodyRequired = false;
      }
    }
    const report = await runLocalCheck(lossy, { limit: 3, claims: false, rawSpec });
    expect(report.ok).toBe(false);
    expect(report.oracle.violations.length).toBeGreaterThan(20);
    const payments = report.operationCoverage.find((row) => row.operation === "POST /payments");
    expect(payments).toMatchObject({ status: "failed", oracle: "fail" });
    expect(payments?.causes[0]).toMatch(/^oracle: no request body was sent; the spec leaves the body optional but requires amount, merchantAccount/);
  }, 120_000);
});

describe("flags that only the local check reads", () => {
  it("--require-oracle fails a run whose oracle could not run", async () => {
    const ir = parseOpenApi("harbor", readFileSync(HARBOR, "utf8"));
    const report = await runLocalCheck(ir, { limit: 1, claims: false, requireOracle: true });
    expect(report.oracle).toMatchObject({ status: "unavailable", required: true });
    expect(report.ok).toBe(false);
    expect(formatCheck(report)).toContain("--require-oracle makes an unavailable oracle a failure");
    // Without the flag the same run passes and says the oracle did not run.
    expect((await runLocalCheck(ir, { limit: 1, claims: false })).ok).toBe(true);
  }, 120_000);

  it("refuses --max-omitted, --no-sweep and --require-oracle beside --against or --emulate", () => {
    expect(localFlagConflict(["check", "spec.yaml", "--against", "http://127.0.0.1:1", "--max-omitted", "50%"])).toBe(
      "--max-omitted applies to the local check only; --against still refuses on any unwaived omission and does not sweep",
    );
    expect(localFlagConflict(["check", "spec.yaml", "--emulate", "github", "--no-sweep", "--require-oracle"])).toMatch(/^--no-sweep, --require-oracle apply to the local check only; --emulate/);
    expect(localFlagConflict(["check", "spec.yaml", "--max-omitted", "0"])).toBeUndefined();
    expect(localFlagConflict(["check", "spec.yaml", "--against", "http://127.0.0.1:1"])).toBeUndefined();
  });

  it("exits 2 from the command line instead of ignoring the flag", () => {
    const result = spawnSync(process.execPath, [resolve("dist/src/cli.js"), "check", NOTES, "--against", "http://127.0.0.1:1", "--max-omitted", "50%"], { encoding: "utf8" });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--max-omitted applies to the local check only");
  }, 60_000);
});

describe("coverage accounting", () => {
  it("parses a share or a count and refuses anything else", () => {
    expect(parseOmissionThreshold(undefined)).toEqual({ kind: "percent", value: 10, text: "10%" });
    expect(parseOmissionThreshold("0")).toEqual({ kind: "count", value: 0, text: "0" });
    expect(parseOmissionThreshold("2.5%")).toMatchObject({ kind: "percent", value: 2.5 });
    expect(() => parseOmissionThreshold("some")).toThrow(/--max-omitted/);
    expect(() => parseOmissionThreshold("150%")).toThrow(/above 100%/);
  });

  it("judges omissions against the threshold", () => {
    const ten = parseOmissionThreshold("10%");
    expect(withinOmissionThreshold(ten, 0, 0)).toBe(true);
    expect(withinOmissionThreshold(ten, 1, 186)).toBe(true);
    expect(withinOmissionThreshold(ten, 263, 621)).toBe(false);
    expect(withinOmissionThreshold(parseOmissionThreshold("0"), 1, 1000)).toBe(false);
    expect(withinOmissionThreshold(parseOmissionThreshold("3"), 3, 4)).toBe(true);
  });

  it("joins an IR route to a document route whatever the parameter is called", () => {
    expect(routeKey("get", "/notes/{id}/")).toBe(routeKey("GET", "/notes/{note_id}"));
  });

  it("never counts an omitted or oracle-rejected operation as verified", () => {
    const { operations, summary } = buildCoverage({
      modeled: [
        { method: "get", path: "/a", resource: "a", reached: "scenario", languages: ["typescript", "python", "python-async"], findings: [] },
        { method: "post", path: "/a/{id}", resource: "a", reached: "sweep", languages: ["typescript"], findings: [] },
        { method: "get", path: "/b", resource: "b", languages: ["typescript"], findings: [], skipReason: "needs input" },
      ],
      refused: [{ path: "/c", method: "post", reason: "not modeled" }],
      waived: [{ path: "/d", method: "get", reason: "waived one" }],
      oracleAvailable: true,
      oracleLog: new Map([["GET /a", { requests: 4, phases: ["scenarios"], violations: 0 }]]),
      violations: [{ operation: "POST /a/{item}", kind: "body-missing", message: "no request body was sent", phase: "sweep", agents: ["generated client"], count: 1 }],
      threshold: parseOmissionThreshold("50%"),
    });
    expect(operations.map((row) => `${row.operation} ${row.status} ${row.oracle}`)).toEqual([
      "GET /a proven pass",
      "POST /a/{id} failed fail",
      "GET /b skipped not-observed",
      "POST /c omitted not-observed",
      "GET /d omitted not-observed",
    ]);
    expect(summary).toMatchObject({ declared: 5, modeled: 3, proven: 1, swept: 0, failed: 1, skipped: 1, omitted: 1, waived: 1, percent: 20, omittedPercent: 20, withinThreshold: true });
    expect(operations[4]).toMatchObject({ waived: true, languages: [] });
  });
});

describe("a real spec with one operation the compiler omits", () => {
  // Twelve operations cut from the public Polar document. The old gate refused
  // the whole 186-operation spec over this one OAuth token endpoint.
  const POLAR = resolve("test/fixtures/polar-oauth-token.json");

  it("checks the eleven modeled operations and reports the twelfth as omitted", async () => {
    const ir = parseOpenApi("polar-trimmed", readFileSync(POLAR, "utf8"));
    expect(ir.omitted?.map((row) => `${row.method?.toUpperCase()} ${row.path}`)).toEqual(["POST /v1/oauth2/token"]);

    const report = await runLocalCheck(ir, { limit: 4, rawSpec: loadRawSpec(POLAR) });
    const text = formatCheck(report);
    expect(report.coverage).toMatchObject({ declared: 12, modeled: 11, omitted: 1, omittedPercent: 8.3, withinThreshold: true });
    expect(report.oracle.violations).toEqual([]);
    expect(report.claims.find((row) => row.id === "1")?.detail).not.toMatch(/not run/);
    expect(report.operationCoverage.find((row) => row.operation === "POST /v1/oauth2/token")).toMatchObject({ status: "omitted", oracle: "not-observed" });
    expect(text).toContain("- POST /v1/oauth2/token: form body is not a named-field object");
    expect(text).toContain("8.3% of declared operations are omitted, within --max-omitted 10%");
    expect(report.ok, text).toBe(true);

    const strict = await runLocalCheck(ir, { limit: 4, claims: false, maxOmitted: "0" });
    expect(strict.ok).toBe(false);
    expect(formatCheck(strict)).toContain("above --max-omitted 0");
  }, 240_000);
});

describe("a body that requires at least one of its fields", () => {
  // Resend's inbox update: `anyOf: [{ required: [name] }, { required: [from_name] }]` beside the properties. The
  // proposer synthesized `{}`, which every surface sent and the raw-spec oracle refused (cold start CS-01).
  const doc = {
    openapi: "3.1.0",
    info: { title: "inboxes", version: "1" },
    paths: {
      "/inboxes/{inbox_id}": {
        get: { operationId: "getInbox", parameters: [{ name: "inbox_id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Inbox" } } } } } },
        patch: {
          operationId: "updateInbox",
          parameters: [{ name: "inbox_id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/UpdateInbox" } } } },
          responses: { "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Inbox" } } } } },
        },
      },
    },
    components: {
      schemas: {
        Inbox: { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" }, from_name: { type: "string" } } },
        UpdateInbox: { type: "object", anyOf: [{ required: ["name"] }, { required: ["from_name"] }], properties: { name: { type: "string" }, from_name: { type: "string" } } },
      },
    },
  };

  it("synthesizes a body that satisfies one group, so the oracle has nothing to refuse", async () => {
    const ir = parseOpenApi("inboxes", JSON.stringify(doc));
    const report = await runLocalCheck(ir, { limit: 4, claims: false, rawSpec: doc });
    expect(report.oracle.violations, formatCheck(report)).toEqual([]);
    expect(report.operationCoverage.find((row) => row.operation === "PATCH /inboxes/{inbox_id}")?.status, formatCheck(report)).not.toBe("failed");
    expect(report.ok, formatCheck(report)).toBe(true);
  }, 120_000);
});
