// Context parameters (design-pr7 4.2, stage T0): a required scalar input most operations take is a context; the
// operation's own identity, paging and idempotency inputs, optional fields, enums and names the CLI or the identity
// already owns never are; lockstep.yaml `cli.context` adds, removes and sets the share; the `cli:` block refuses
// unknown keys. Specs are written inline and planned the way `lockstep generate` plans them.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { contextParams, DEFAULT_CONTEXT_MIN_SHARE } from "../src/client/context.js";
import type { ClientModel } from "../src/client/model.js";
import { planClient, type ClientConfig } from "../src/client/plan.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";
import { loadProjectFile, parseCliConfig } from "../src/project.js";

const ROOT = resolve(".");
const scratch = mkdtempSync(join(tmpdir(), "lockstep-client-context-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;
function plan(spec: string, cli?: ClientConfig["cli"]): ClientModel {
  const path = join(scratch, `spec-${(counter += 1)}.yaml`);
  writeFileSync(path, spec);
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: path, specText: spec });
  const graph = graphOfView(legacyApi(path, { text: spec }));
  return planClient(graph, { ...inputs.client, ...(cli ? { cli } : {}) }, inputs.lock);
}

const ok = { "200": { description: "ok", content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" } } } } } } };
const param = (name: string, location: string, required: boolean, schema: object = { type: "string" }) => ({ name, in: location, required, schema });

/** The operations' x-lockstep-name: resource.verb. */
const NAMES = { repoGet: "repos.get", issuesList: "issues.list", issuesCreate: "issues.create", issuesGet: "issues.get", pullsList: "pulls.list", userGet: "users.me" };

/**
 * Six operations of four resources: five under /repos/{owner}/{repo} (repos, issues, pulls) and one that takes
 * neither. `names` puts them in other resources.
 */
function forge(names: Record<keyof typeof NAMES, string> = NAMES): string {
  const op = (id: keyof typeof NAMES, rest: object) => ({ "x-lockstep-name": names[id], operationId: id, ...rest });
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Forge", version: "1.0.0" },
    servers: [{ url: "https://api.forge.test" }],
    paths: {
      "/repos/{owner}/{repo}": { get: op("repoGet", { parameters: [param("owner", "path", true), param("repo", "path", true)], responses: ok }) },
      "/repos/{owner}/{repo}/issues": {
        get: op("issuesList", { parameters: [param("owner", "path", true), param("repo", "path", true), param("state", "query", true, { type: "string", enum: ["open", "closed"] }), param("profile", "query", true)], responses: ok }),
        post: op("issuesCreate", { parameters: [param("owner", "path", true), param("repo", "path", true), param("profile", "query", true)], requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["title"], properties: { title: { type: "string" } } } } } }, responses: ok }),
      },
      "/repos/{owner}/{repo}/issues/{issue_number}": { get: op("issuesGet", { parameters: [param("owner", "path", true), param("repo", "path", true), param("issue_number", "path", true, { type: "integer" }), param("label", "query", false)], responses: ok }) },
      "/repos/{owner}/{repo}/pulls": { get: op("pullsList", { parameters: [param("owner", "path", true), param("repo", "path", true)], responses: ok }) },
      "/user": { get: op("userGet", { parameters: [param("label", "query", false)], responses: ok }) },
    },
  });
}
const REPOS = forge();

describe("contextParams", () => {
  it("finds the required scalar inputs most operations take, with the CLI's flag and the kit's env name", () => {
    const model = plan(REPOS);
    expect(model.context.map((entry) => entry.name)).toEqual(["owner", "repo"]);
    const owner = model.context[0]!;
    expect(owner.flag).toBe("--owner");
    expect(owner.env).toBe(`${model.identity.envPrefix}_OWNER`);
    expect(owner.share).toBe(5 / 6);
    expect(new Set([...owner.fields.keys()].map((key) => model.operations.get(key)!.resource[0])).size).toBeGreaterThanOrEqual(2);
    expect(owner.source).toBe("inferred");
    expect(owner.scalar.kind).toBe("string");
    expect([...owner.fields.values()]).toEqual(["path:owner", "path:owner", "path:owner", "path:owner", "path:owner"]);
    // repo is the repository get's own identity there, so four operations take it as a context.
    expect(model.context[1]!.share).toBe(4 / 6);
  });

  it("never takes an identity, an enum, an optional field, or a name the CLI or the identity owns", () => {
    const names = plan(REPOS).context.map((entry) => entry.name);
    // issue_number is the get's identity; state is an enum; label is optional; profile is a global CLI flag.
    for (const name of ["issue-number", "state", "label", "profile"]) expect(names).not.toContain(name);
  });

  it("takes no input that only one resource has, and tells inputs apart by the collection word before them", () => {
    // The same five routes with every operation in one resource: owner and repo are that resource's own inputs.
    const single = forge({ repoGet: "repos.get", issuesList: "repos.issues", issuesCreate: "repos.createIssue", issuesGet: "repos.issue", pullsList: "repos.pulls", userGet: "users.me" });
    expect(plan(single).context).toEqual([]);
    // Two collections that each name an {id}: two different inputs, neither shared by a quarter of the operations.
    const ids = JSON.stringify({
      openapi: "3.0.3", info: { title: "Cloud", version: "1" }, servers: [{ url: "https://api.cloud.test" }],
      paths: Object.fromEntries(["servers", "volumes", "networks", "images", "keys"].flatMap((collection) => [
        [`/${collection}/{id}/actions/start`, { post: { operationId: `${collection}Start`, parameters: [param("id", "path", true, { type: "integer" })], responses: ok } }],
      ])),
    });
    expect(plan(ids).context).toEqual([]);
  });

  it("finds nothing on Harbor", () => {
    expect(plan(readHarbor()).context).toEqual([]);
  });

  it("follows lockstep.yaml cli.context: remove, add and the share", () => {
    expect(plan(REPOS, { context: { remove: ["repo"] } }).context.map((entry) => entry.name)).toEqual(["owner"]);
    const added = plan(REPOS, { context: { add: ["label"] } }).context.find((entry) => entry.name === "label")!;
    expect(added.source).toBe("config");
    expect(new Set(added.fields.keys())).toEqual(new Set(["GET /repos/{owner}/{repo}/issues/{issue_number}", "GET /user"]));
    expect(plan(REPOS, { context: { minShare: 0.9 } }).context).toEqual([]);
    expect(DEFAULT_CONTEXT_MIN_SHARE).toBe(0.25);
  });

  it("is the same function the planner calls", () => {
    const model = plan(REPOS);
    const again = contextParams(model.operations, model.identity, {}, undefined);
    // Without the index only inline scalars count; every field here is inline.
    expect(again.map((entry) => [entry.name, entry.share])).toEqual(model.context.map((entry) => [entry.name, entry.share]));
  });
});

describe("lockstep.yaml cli block", () => {
  it("parses context, flags and verbs", () => {
    expect(parseCliConfig({ context: { add: ["merchant-account"], remove: ["org"], minShare: 0.3 }, flags: { "createPayment#body:merchantAccount": "--merchant" }, verbs: "standard" })).toEqual({
      context: { add: ["merchant-account"], remove: ["org"], minShare: 0.3 },
      flags: { "createPayment#body:merchantAccount": "merchant" },
      verbs: "standard",
    });
    expect(parseCliConfig(undefined)).toBeUndefined();
  });

  it("refuses unknown keys and bad values", () => {
    expect(() => parseCliConfig({ contexts: {} })).toThrow(/cli has unknown key: contexts/);
    expect(() => parseCliConfig({ context: { share: 1 } })).toThrow(/cli.context has unknown key: share/);
    expect(() => parseCliConfig({ context: { minShare: 0 } })).toThrow(/minShare/);
    expect(() => parseCliConfig({ flags: { createPayment: "x" } })).toThrow(/cli.flags key/);
    expect(() => parseCliConfig({ flags: { "createPayment#body:a": "Not A Flag" } })).toThrow(/kebab-case/);
    expect(() => parseCliConfig({ verbs: "flat" })).toThrow(/cli.verbs/);
  });

  it("reaches the planner from a project file", () => {
    const dir = mkdtempSync(join(scratch, "project-"));
    writeFileSync(join(dir, "spec.json"), REPOS);
    writeFileSync(join(dir, "lockstep.yaml"), "api:\n  spec: ./spec.json\ncli:\n  context:\n    remove: [owner]\n");
    const project = loadProjectFile(join(dir, "lockstep.yaml"));
    expect(project.cli).toEqual({ context: { remove: ["owner"] } });
    const inputs = inputsOf({}, { cwd: dir, project, specText: REPOS });
    expect(inputs.client.cli).toEqual({ context: { remove: ["owner"] } });
    const graph = graphOfView(legacyApi(join(dir, "spec.json"), { text: REPOS }));
    expect(planClient(graph, inputs.client, inputs.lock).context.map((entry) => entry.name)).toEqual(["repo"]);
  });
});

function readHarbor(): string {
  return readFileSync(join(ROOT, "examples/harbor/openapi.yaml"), "utf8");
}
