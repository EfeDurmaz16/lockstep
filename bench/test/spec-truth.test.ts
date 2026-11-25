// F1 blocker 1: bench took the operation set, methods and paths it expects from the subject's own model
// (ir.json, the surface manifest), so a generator that misread the spec was graded against its own
// misreading. These tests read the spec with bench's own reader, check recorded requests against it,
// and replay the review's parser break (every PATCH read as PUT, every DELETE dropped) as a planted
// build: the operation.set fact, W1 and a criterion that needs the delete role must all go red.
// Real hosts on real sockets; run pnpm build first.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createRunContext } from "../core/context.js";
import { runFact } from "../core/fact.js";
import { benchEnv, repoRoot } from "../core/paths.js";
import { allCriteria } from "../core/registry.js";
import { rolesFor } from "../core/roles.js";
import { runCriterionOn } from "../core/runner.js";
import { checkRequest, parseSpecModel, readSpecModel, specOperation } from "../core/spec.js";
import { resolveSubject } from "../core/subject.js";
import { operationSet } from "../facts/surfaces.js";
import { plantCopy, type Plant } from "../criteria/check-engine/support.js";

const root = repoRoot();
const widget = readSpecModel(join(root, "examples/widget/openapi.yaml"))!;

describe("bench's own spec reader", () => {
  it("reads operations, parameters, bodies and server base paths without src/parse", () => {
    expect(widget.operations.map((op) => op.key).sort()).toEqual(["DELETE /users/{id}", "GET /users", "GET /users/{id}", "PATCH /users/{id}", "POST /users"]);
    const harbor = readSpecModel(join(root, "examples/harbor/openapi.yaml"))!;
    expect(harbor.operations).toHaveLength(12);
    const list = specOperation(harbor, "GET /v1/orders")!;
    expect(list.params.filter((param) => param.in === "query").map((param) => param.name).sort()).toEqual(["cursor", "limit", "sort", "status"]);
    expect(specOperation(harbor, "POST /v1/customers")!.body?.contentTypes).toEqual(["application/json"]);
  });

  it("reads Swagger 2.0, resolves parameter refs, counts HEAD apart, and refuses what is not OpenAPI", () => {
    const swagger = parseSpecModel(
      JSON.stringify({
        swagger: "2.0",
        basePath: "/api",
        consumes: ["application/json"],
        parameters: { Limit: { name: "limit", in: "query", type: "integer" } },
        paths: { "/pets": { get: { parameters: [{ $ref: "#/parameters/Limit" }] }, post: { parameters: [{ name: "pet", in: "body", schema: { type: "object" } }] }, head: {} } },
      }),
    )!;
    expect(swagger.operations.map((op) => op.key)).toEqual(["GET /pets", "POST /pets"]);
    expect(swagger.operations[0]!.params[0]).toMatchObject({ name: "limit", in: "query", type: "integer" });
    expect(swagger.operations[1]!.body?.contentTypes).toEqual(["application/json"]);
    expect(swagger.uncounted).toEqual(["HEAD /pets"]);
    expect(swagger.basePaths).toEqual(["/api"]);
    expect(parseSpecModel("type Query { a: Int }")).toBeUndefined();
  });

  it("checks a recorded request against the operation the caller meant", () => {
    const patch = specOperation(widget, "PATCH /users/{id}")!;
    const json: Array<[string, string]> = [["content-type", "application/json"]];
    const request = (method: string, path: string, headers = json, query = "") => ({ method, path, query, headers, bodyBytes: 2 });
    expect(checkRequest(widget, patch, request("PATCH", "/users/u_1"))).toEqual([]);
    expect(checkRequest(widget, patch, request("PUT", "/users/u_1"))[0]).toMatch(/sent PUT .* the spec says PATCH/);
    expect(checkRequest(widget, patch, request("PATCH", "/users/u_1", [["content-type", "text/plain"]]))[0]).toMatch(/text\/plain/);
    expect(checkRequest(widget, patch, request("PATCH", "/people/u_1"))[0]).toMatch(/a path the spec does not have/);
    // A request to another spec operation is not this call's business.
    expect(checkRequest(widget, patch, request("GET", "/users"))).toEqual([]);
    const list = specOperation(widget, "GET /users")!;
    const named = list.params.find((param) => param.in === "query")?.name;
    if (named) expect(checkRequest(widget, list, { ...request("GET", "/users"), bodyBytes: 0 }, { query: { [named]: 0 } })[0]).toMatch(/did not send it/);
  });
});

// The module that turns path items into operations moved when ApiGraph replaced src/parse.ts. Each
// known site plants the same two breaks into the rows the operations are built from; a build with
// none of them fails here, loudly, instead of replaying nothing.
const PARSER_BREAK_SITES: ReadonlyArray<readonly Plant[]> = [
  [
    { file: "parse.js", find: "            method: item.method,\n            path: item.path,\n", replace: '            method: item.method === "patch" ? "put" : item.method,\n            path: item.path,\n', describe: "read every PATCH as PUT" },
    { file: "parse.js", find: "            const op = item[method];\n            if (!isRecord(op))\n                continue;\n            const unsupportedSuccessRange", replace: '            const op = item[method];\n            if (!isRecord(op) || method === "delete")\n                continue;\n            const unsupportedSuccessRange', describe: "drop every DELETE" },
  ],
  [
    { file: "graph/lower.js", find: "        path,\n        wirePath,\n        method,\n        owner,\n", replace: '        path,\n        wirePath,\n        method: method === "patch" ? "put" : method,\n        owner,\n', describe: "read every PATCH as PUT" },
    { file: "graph/lower.js", find: "        const op = item[method];\n        if (!isRecord(op))\n            continue;\n        lowerOperation(", replace: '        const op = item[method];\n        if (!isRecord(op) || method === "delete")\n            continue;\n        lowerOperation(', describe: "drop every DELETE" },
  ],
];

/** The one known site whose every plant point occurs exactly once in this build; throws when none or several do. */
function parserBreakAt(distSrc: string): readonly Plant[] {
  const once = (plant: Plant): boolean => {
    const path = join(distSrc, plant.file);
    return existsSync(path) && readFileSync(path, "utf8").split(plant.find).length === 2;
  };
  const sites = PARSER_BREAK_SITES.filter((site) => site.every(once));
  if (sites.length !== 1) {
    const tried = PARSER_BREAK_SITES.map((site) => site[0]!.file).join(", ");
    throw new Error(`${sites.length} parser-break sites match the build in ${distSrc} (tried ${tried}); the module that turns path items into operations moved: add its site here`);
  }
  return sites[0]!;
}

describe("the review's parser break, replayed", () => {
  const scratch = mkdtempSync(join(tmpdir(), "bench-spec-truth-"));
  const env = { ...benchEnv({ cacheDir: join(scratch, "cache") }) };
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const built = existsSync(join(root, "dist", "src", "cli.js"));

  it("finds the parser-break site in this build, and refuses a build that has none", () => {
    if (built) expect(parserBreakAt(join(root, "dist", "src")).map((plant) => plant.describe)).toEqual(["read every PATCH as PUT", "drop every DELETE"]);
    expect(() => parserBreakAt(join(scratch, "no-build"))).toThrow(/0 parser-break sites match .* add its site here/);
  });

  it.skipIf(!built)("a build that reads PATCH as PUT and drops DELETE fails operation.set, W1 and cli/SAF-1", async () => {
    const planted = plantCopy(join(root, "dist", "src", "cli.js"), scratch, parserBreakAt(join(root, "dist", "src")));
    expect(planted.ok).toBe(true);
    if (!planted.ok) return;
    const subject = await resolveSubject({ kind: "kit", specId: "widget", lockstepCli: planted.cli }, env);
    // The subject's own model agrees with itself: PUT, and no DELETE.
    const keys = subject.manifest!.operations.map((row) => row.key);
    expect(keys).toContain("PUT /users/{id}");
    expect(keys).not.toContain("DELETE /users/{id}");
    // Roles carry the spec's reading: update expects PATCH, and delete exists although the model lost it.
    const roles = rolesFor(subject);
    expect(roles.update?.spec?.key).toBe("PATCH /users/{id}");
    expect(roles.delete?.opKey).toBe("DELETE /users/{id}");

    const ctx = createRunContext({ env, subject, scratch: join(scratch, "fact"), deadline: Date.now() + 120_000, facts: [operationSet], factCache: new Map() });
    try {
      const fact = await runFact(operationSet, ctx);
      expect(fact.ok).toBe(false);
      expect(fact.readings.find((reading) => reading.source === "spec")?.value).toBe("5 of 5");
      expect(fact.readings.find((reading) => reading.source === "manifest")?.value).toBe("3 of 5 +1 not in the spec");
    } finally {
      await ctx.dispose();
    }

    const criterion = (id: string) => allCriteria().find((candidate) => candidate.id === id)!;
    const w1 = await runCriterionOn(criterion("ts-sdk/W1"), subject, { env, timeoutMs: 120_000, scratchRoot: join(scratch, "w1") });
    expect(w1.status).toBe("fail");
    expect(w1.note).toMatch(/DELETE \/users\/\{id\}|PATCH/);
    const saf1 = await runCriterionOn(criterion("cli/SAF-1"), subject, { env, timeoutMs: 120_000, scratchRoot: join(scratch, "saf1") });
    // Before F1 this was not-applicable ("the API has no destructive (DELETE) operation").
    expect(saf1.status).toBe("fail");
    expect(saf1.note).toMatch(/no operation for DELETE \/users\/\{id\}/);
  }, 600_000);

  it.skipIf(!built)("the unplanted build passes the same checks", async () => {
    const subject = await resolveSubject({ kind: "kit", specId: "widget" }, env);
    const ctx = createRunContext({ env, subject, scratch: join(scratch, "fact-ok"), deadline: Date.now() + 120_000, facts: [operationSet], factCache: new Map() });
    try {
      const fact = await runFact(operationSet, ctx);
      expect(fact.readings.find((reading) => reading.source === "manifest")?.value).toBe("5 of 5");
    } finally {
      await ctx.dispose();
    }
    const w1 = await runCriterionOn(allCriteria().find((candidate) => candidate.id === "ts-sdk/W1")!, subject, { env, timeoutMs: 120_000, scratchRoot: join(scratch, "w1-ok") });
    expect(w1.status).toBe("pass");
  }, 600_000);
});
