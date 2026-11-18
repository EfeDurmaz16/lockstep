import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { nameInputs, planNames, type CanonicalPlan, type NamePlan, type PlanOptions } from "../src/client/names/solve.js";
import { camel } from "../src/client/names/words.js";
import { parseV1 } from "./support/parse-v1/index.js";
import { fact, graphFromV1, literalGraph } from "./support/graph-literal.js";

const ROOT = join(import.meta.dirname, "..");

/** Every spec of the name-parity set that is on disk: the fixture documents, Harbor, Widget, and the smoke corpus when LOCKSTEP_CORPUS_SPECS names it. */
function paritySpecs(): { id: string; file: string }[] {
  const index = JSON.parse(readFileSync(join(ROOT, "test/fixtures/name-parity/index.json"), "utf8")) as { specs: Record<string, { spec?: string; corpus?: string }> };
  const corpus = process.env.LOCKSTEP_CORPUS_SPECS && existsSync(process.env.LOCKSTEP_CORPUS_SPECS)
    ? (JSON.parse(readFileSync(process.env.LOCKSTEP_CORPUS_SPECS, "utf8")) as Record<string, string>)
    : {};
  return Object.entries(index.specs).flatMap(([id, row]) => {
    const file = row.spec ? join(ROOT, row.spec) : row.corpus ? corpus[row.corpus] : undefined;
    return file && existsSync(file) ? [{ id, file }] : [];
  });
}

/** The two plans say the same name, rule, reasoning and fallbacks for every operation, in the same order. */
function samePlans(legacy: NamePlan, rows: CanonicalPlan): void {
  const canonical = [...rows.names.values()];
  expect(canonical.map((name) => name.operationId)).toEqual(legacy.names.map((name) => name.operationId));
  canonical.forEach((name, index) => {
    const before = legacy.names[index]!;
    expect({
      resourcePath: name.resourcePath,
      method: name.method,
      full: name.full,
      role: name.role,
      rules: name.rules,
      why: name.why,
      alternatives: name.alternatives,
      fallbacks: name.fallbacks.map((list) => camel(list)),
    }).toEqual({
      resourcePath: before.resourcePath,
      method: before.method,
      full: before.name,
      role: before.role,
      rules: before.rules,
      why: before.why,
      alternatives: before.alternatives,
      fallbacks: before.fallbacks,
    });
    expect(name.flat).toBeUndefined();
  });
  expect([...rows.nodes.entries()]).toEqual([...legacy.nodes.entries()]);
  expect(rows.style.nesting).toBe(legacy.style.nesting);
  expect(rows.style.maxDepth).toBe(legacy.style.maxDepth);
  expect(rows.style.authority).toBe(legacy.style.authority);
  expect(rows.problems).toEqual([]);
}

describe("nameInputs over a literal graph", () => {
  test("one row per operation in graph order, with the grouping resource, v1's synthetic id, and the facts the engine reads", () => {
    const graph = literalGraph({
      operations: [
        { method: "get", path: "/widgets", operationId: "listWidgets", tags: ["Widgets"], summary: "List widgets", paged: true },
        { method: "post", path: "/widgets", tags: ["Widgets"], kind: "create" },
        { method: "get", path: "/widgets/{id}/events", operationId: "streamEvents", tags: ["Widgets"], stream: true, hints: { lockstepName: fact("widgets.events") } },
        { method: "post", path: "/messages", specPath: "/messages?beta=true", operationId: "createMessageBeta", variant: { of: "POST /messages", name: "beta" } },
        { method: "post", path: "/graphql", operationId: "createUser", graphql: { document: "mutation { createUser }", field: "createUser" }, hints: { group: fact(["users"]) } },
      ],
    });
    const rows = nameInputs(graph);
    expect(rows.map((row) => row.key)).toEqual([...graph.operations.keys()]);
    expect(rows[0]).toMatchObject({ operationId: "listWidgets", idAuthored: true, method: "get", path: "/widgets", kind: "list", tags: ["Widgets"], summary: "List widgets", paged: true, stream: false, resource: "widgets" });
    // No operationId: v1's `<resource>_<kind>_<position>`, position counted in graph order.
    expect(rows[1]).toMatchObject({ operationId: "widgets_create_2", idAuthored: false, resource: "widgets", paged: false });
    expect(rows[2]).toMatchObject({ stream: true, nameOverride: "widgets.events" });
    expect(rows[3]).toMatchObject({ variant: { of: "POST /messages", name: "beta" }, path: "/messages" });
    // A GraphQL field keeps the type the schema grouped it under (from-legacy keeps it as a group with no vendor).
    expect(rows[4]).toMatchObject({ graphqlField: "createUser", resource: "users" });
  });

  test("the row of a spec read through the frozen v1 parser carries the v1 resource name of every operation", () => {
    const file = join(ROOT, "examples/harbor/openapi.yaml");
    const text = readFileSync(file, "utf8");
    const ir = parseV1(file, text);
    const rows = nameInputs(graphFromV1(file, text));
    expect(rows.map((row) => row.resource)).toEqual(ir.resources.flatMap((resource) => resource.operations.map(() => resource.name)));
  });
});

describe("planNames on NameInput rows equals planNames on the ApiIR of the same spec", () => {
  const specs = paritySpecs();
  test("the parity set is on disk", () => {
    expect(specs.length).toBeGreaterThanOrEqual(43);
  });
  const variants: [string, PlanOptions, PlanOptions][] = [
    ["flat", {}, { defaultNesting: "flat", readOwnerHints: false }],
    ["nested", { config: { nesting: "nested" } }, { config: { nesting: "nested" }, readOwnerHints: false }],
  ];
  for (const [label, legacyOptions, rowOptions] of variants) {
    test(`${label}: every spec of the parity set`, { timeout: 120_000 }, () => {
      for (const { id, file } of specs) {
        const text = readFileSync(file, "utf8");
        const legacy = planNames(parseV1(file, text), legacyOptions);
        const rows = planNames(nameInputs(graphFromV1(file, text)), rowOptions);
        try {
          samePlans(legacy, rows);
        } catch (error) {
          throw new Error(`${id} (${label}): ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
  }
});

describe("rows give what an ApiIR cannot", () => {
  const graph = literalGraph({
    operations: [
      { method: "get", path: "/inboxes", operationId: "listInboxes" },
      { method: "get", path: "/inboxes/{inbox_id}", operationId: "getInbox" },
      { method: "get", path: "/inboxes/{inbox_id}/threads", operationId: "listThreads" },
      { method: "get", path: "/inboxes/{inbox_id}/threads/{thread_id}", operationId: "getThread" },
      { method: "post", path: "/domains", operationId: "createDomain", hints: { vendor: "fern", group: fact(["zones"]), method: fact("register") } },
      { method: "get", path: "/domains", operationId: "listDomains", hints: { vendor: "speakeasy", method: fact("2fa") } },
      { method: "delete", path: "/domains/{id}", operationId: "deleteDomain", hints: { vendor: "fern", group: fact(["zones"]), method: fact("drop") }, specPath: "/domains/{id}" },
    ],
  });

  test("nested by default, with the flat spelling kept for the names that moved", () => {
    const plan = planNames(nameInputs(graph));
    expect(plan.style.nesting).toBe("nested");
    const byId = new Map([...plan.names.values()].map((name) => [name.operationId, name]));
    expect(byId.get("listThreads")).toMatchObject({ full: "inboxes.threads.list", flat: { resource: "inboxes", method: "listThreads" } });
    expect(byId.get("getThread")).toMatchObject({ full: "inboxes.threads.get", flat: { resource: "inboxes", method: "getThread" } });
    expect(byId.get("listInboxes")?.flat).toBeUndefined();
  });

  test("an owner hint names the operation below x-lockstep-name, and an unusable one is reported, not thrown", () => {
    const plan = planNames(nameInputs(graph));
    const byId = new Map([...plan.names.values()].map((name) => [name.operationId, name]));
    expect(byId.get("createDomain")).toMatchObject({ full: "zones.register", rules: { resource: "owner-hint.fern", method: "owner-hint.fern" }, pinned: false });
    expect(byId.get("createDomain")?.flat).toBeUndefined();
    expect(byId.get("listDomains")?.rules.method).not.toMatch(/^owner-hint/);
    expect(plan.problems).toEqual([expect.objectContaining({ code: "hint.unusable", key: "GET /domains" })]);
    expect(plan.problems[0]!.message).toContain("2fa");
  });

  test("hints off reads no hint; x-lockstep-name outranks a hint", () => {
    const off = planNames(nameInputs(graph), { readOwnerHints: false });
    expect([...off.names.values()].some((name) => name.rules.method.startsWith("owner-hint"))).toBe(false);
    const both = literalGraph({
      operations: [{ method: "post", path: "/emails", operationId: "sendEmail", hints: { vendor: "fern", group: fact(["mail"]), method: fact("dispatch"), lockstepName: fact("send") } }],
    });
    const name = [...planNames(nameInputs(both)).names.values()][0]!;
    // The extension sets the method; the hint fills the resource it left open.
    expect(name).toMatchObject({ full: "mail.send", rules: { resource: "owner-hint.fern", method: "extension" } });
  });

  test("names.operations and the legacy naming: overlay outrank a hint; a Fern method at the client root keeps the inferred resource", () => {
    const configured = planNames(nameInputs(graph), { config: { operations: { createDomain: "domains.add" } }, legacy: { methods: { deleteDomain: "remove" } } });
    const byId = new Map([...configured.names.values()].map((name) => [name.operationId, name]));
    expect(byId.get("createDomain")).toMatchObject({ full: "domains.add", rules: { method: "config" }, pinned: true });
    // The overlay sets the method; the resource the hint named stays.
    expect(byId.get("deleteDomain")).toMatchObject({ full: "zones.remove", rules: { resource: "owner-hint.fern", method: "config.legacy" } });
    const root = literalGraph({ operations: [{ method: "get", path: "/me", operationId: "getMe", hints: { vendor: "fern", group: fact([]), method: fact("whoami") } }] });
    const name = [...planNames(nameInputs(root)).names.values()][0]!;
    expect(name).toMatchObject({ full: "me.whoami", rules: { resource: "path", method: "owner-hint.fern" } });
    expect(name.why.at(-1)).toContain("client root");
  });

  test("the plan says the owner's hints are its authority when they name most operations", () => {
    const hinted = literalGraph({
      operations: ["a", "b", "c"].map((word) => ({ method: "get" as const, path: `/${word}`, operationId: `get${word}`, hints: { vendor: "speakeasy" as const, group: fact(["things"]), method: fact(`list ${word}`) } })),
    });
    const plan = planNames(nameInputs(hinted));
    expect(plan.style.authority).toBe("owner-hint");
    expect([...plan.names.values()].map((name) => name.full)).toEqual(["things.listA", "things.listB", "things.listC"]);
  });

  test("a lock pin outranks everything, keyed by the lock unit key", () => {
    const frozen = new Map([["POST /domains createDomain", { resource: "domains", method: "create" }]]);
    const name = [...planNames(nameInputs(graph), { frozen }).names.values()].find((row) => row.operationId === "createDomain")!;
    expect(name).toMatchObject({ full: "domains.create", rules: { method: "lockfile" }, pinned: true });
  });
});
