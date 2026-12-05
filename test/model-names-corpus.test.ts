/**
 * G6-05 corpus shapes that failed generate (campaign 2, PR 6). Each spec below is the smallest shape of a pinned
 * corpus spec that crashed a pack or wrote a kit that does not compile:
 *
 *   Version     polar, jira, lex-models: a schema named Version took the Go name the client's SDK version owns
 *   forbidden   box: an error code `forbidden` was spelled ForbiddenError, the runtime's own error class
 *   1-clicks    digitalocean: a resource segment that starts with a digit gave the class `1ClicksResource`
 *   zoomrooms   zoom: one route segment spelled two ways (zoomrooms, zoomRooms) gave two sibling resources whose
 *               TypeScript files differ only in case
 *   sentry      a model module that imports its parent module wrote `from "./.ts"`
 *   sentry      a client class named ApiClient met the MCP server's own `type ApiClient` alias
 *
 * The planner owns every name (decision 0.3): the name fixes are in src/client, and each pack declares the names
 * as given.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { planClient } from "../src/client/plan.js";
import { resourceNodes } from "../src/client/resources.js";
import { GENERATED_ERROR_TYPES, GENERATED_TS_RUNTIME_TYPES } from "../src/client/targets/registry.js";
import { code, SourceFile } from "../src/codegen/file.js";
import { sym } from "../src/codegen/sym.js";
import { tsWriterFor } from "../src/codegen/writers/ts.js";
import { emitContextOf, packOf } from "../src/emit/registry.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { inputsOf } from "../src/kit/inputs.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { specView, viewKit } from "./helpers/kit-gen.js";

const ROOT = join(import.meta.dirname, "..");
const OK = '{ "200": { description: OK, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }';

const VERSION = `openapi: 3.1.0
info: { title: Versioned, version: "1" }
components:
  schemas:
    Version: { type: object, properties: { name: { type: string } } }
paths:
  /versions:
    get:
      operationId: listVersions
      responses: { "200": { description: OK, content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/Version" } } } } } }
`;

const FORBIDDEN = `openapi: 3.1.0
info: { title: Boxed, version: "1" }
components:
  schemas:
    ClientError: { type: object, properties: { code: { type: string, enum: [forbidden, not_found, item_name_invalid] }, message: { type: string } } }
paths:
  /files/{file_id}:
    get:
      operationId: getFile
      parameters: [{ name: file_id, in: path, required: true, schema: { type: string } }]
      responses:
        "200": { description: OK, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } }
        "403": { description: no, content: { application/json: { schema: { $ref: "#/components/schemas/ClientError" } } } }
`;

const DIGIT = `openapi: 3.1.0
info: { title: Ocean, version: "1" }
paths:
  /v2/1-clicks:
    get: { operationId: oneClicks_list, responses: ${OK} }
  /v2/1-clicks/kubernetes:
    post: { operationId: oneClicks_install_kubernetes, responses: ${OK} }
  /v2/droplets:
    get: { operationId: droplets_list, responses: ${OK} }
`;

const CASED = `openapi: 3.1.0
info: { title: Rooms, version: "1" }
paths:
  /metrics/zoomrooms:
    get: { operationId: dashboardZoomRooms, responses: ${OK} }
  /metrics/zoomrooms/{zoomroomId}:
    get: { operationId: dashboardZoomRoom, parameters: [{ name: zoomroomId, in: path, required: true, schema: { type: string } }], responses: ${OK} }
  /metrics/zoomrooms/issues:
    get: { operationId: dashboardZoomRoomIssue, responses: ${OK} }
  /metrics/meetings:
    get: { operationId: dashboardMeetings, responses: ${OK} }
`;

function load(name: string, text: string) {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-corpus-names-"));
  const spec = join(dir, name);
  writeFileSync(spec, text);
  const read = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: read });
  const graph = graphOfView(legacyApi(spec, { text: read }));
  const model = planClient(graph, inputs.client, inputs.lock);
  const emit = (target: "ts" | "python" | "go") => packOf(target)!.emit(emitContextOf(model, graph, indexGraph(graph), inputs, target));
  return { model, emit };
}

describe("corpus shapes every pack can declare", () => {
  test("a schema named Version keeps clear of the Go client's Version constant (polar, jira, lex-models)", () => {
    const { model, emit } = load("version.yaml", VERSION);
    const version = [...model.types.values()].find((symbol) => symbol.names.ts?.name === "Version")!;
    expect(version.names.go?.name).not.toBe("Version");
    expect(version.names.go?.name).not.toBe("NewClient");
    for (const target of ["ts", "python", "go"] as const) expect(() => emit(target), target).not.toThrow();
  });

  test("an error code the runtime has a class for takes a name of its own (box `forbidden`)", () => {
    const { model, emit } = load("box.yaml", FORBIDDEN);
    const names = model.transport.errorCodes.map((plan) => plan.names.ts?.name);
    expect(names).toHaveLength(3);
    for (const name of names) expect([...GENERATED_ERROR_TYPES, ...GENERATED_TS_RUNTIME_TYPES]).not.toContain(name);
    expect(new Set(names).size).toBe(3);
    const typeNames = new Set([...model.types.values()].map((symbol) => symbol.names.ts?.name));
    for (const name of names) expect(typeNames.has(name)).toBe(false);
    for (const target of ["ts", "python", "go"] as const) expect(() => emit(target), target).not.toThrow();
  });

  test("a resource segment that starts with a digit is one identifier spelled the same way in every pack (digitalocean `1-clicks`)", () => {
    const { model, emit } = load("ocean.yaml", DIGIT);
    const node = resourceNodes(model.resources).find((row) => row.path.length === 1 && /clicks/i.test(row.path[0]!))!;
    expect(node.classes.ts).toMatch(/^[A-Za-z_]/);
    expect(node.classes.python).toMatch(/^[A-Za-z_]/);
    // One spelling of the leading digit in every pack: the class stems agree.
    const stem = node.classes.ts.replace(/Resource$/, "");
    expect(node.classes.python).toBe(`${stem}Resource`);
    expect(node.classes.pythonAsync).toBe(`Async${stem}Resource`);
    expect(node.classes.go).toBe(`${stem}Service`);
    for (const target of ["ts", "python", "go"] as const) expect(() => emit(target), target).not.toThrow();
  });

  test("one route segment is one resource, so no two kit files differ only in case (zoom `zoomrooms`)", () => {
    const { model, emit } = load("rooms.yaml", CASED);
    for (const node of resourceNodes(model.resources)) {
      const lowered = node.children.map((child) => child.path.at(-1)!.toLowerCase());
      expect(new Set(lowered).size, `children of ${node.path.join(".") || "root"}`).toBe(lowered.length);
    }
    for (const target of ["ts", "python", "go"] as const) {
      const paths = emit(target).files.map((file) => file.path);
      const lowered = paths.map((path) => path.toLowerCase());
      expect(new Set(lowered).size, target).toBe(lowered.length);
    }
  });

  test("a model module imports its parent module by the parent's file name, not `./.ts` (sentry organizations)", () => {
    const file = new SourceFile({ path: "sdk/models/organizations/projects.ts", module: "sdk/models/organizations/projects", writer: tsWriterFor({ extension: ".ts" }) });
    file.add(code`export type Project = { org: ${sym("sdk/models/organizations", "Organization", "type")} };`);
    const text = file.render();
    expect(text).toContain('import type { Organization } from "../organizations.ts";');
    expect(text).not.toContain('"./.ts"');
  });

  // Ported at stage x1-switch-cut: the legacy server declared `type ApiClient = ...` beside the SDK's own class. The
  // contract entry files declare no alias: the MCP entry imports the class by name and the CLI entry reaches it
  // through the SDK namespace, so the check is now that both strict-compile when the client class is called ApiClient.
  test("the MCP server and the CLI reach the client class whatever it is called (sentry `ApiClient`)", () => {
    const text = VERSION.replace("title: Versioned", "title: Api");
    const files = viewKit(specView("api.yaml", text)).files;
    expect(files["agent/mcp-server.ts"]).toContain("new ApiClient(");
    expect(files["agent/cli.ts"]).toContain("sdk.ApiClient(");
    const dir = mkdtempSync(join(tmpdir(), "lockstep-corpus-mcp-"));
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["agent/mcp-server.ts", "agent/cli.ts"])).toEqual([]);
  });
});
