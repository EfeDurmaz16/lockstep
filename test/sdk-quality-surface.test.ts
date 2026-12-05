import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { buildSurfacePlan } from "./helpers/compat.js";
import {
  buildPublicSurfaceManifests,
  comparePublicSurfaceManifest,
  gatePublicSdkSurface,
  inspectPythonPublicSurface,
  inspectTypeScriptPublicSurface,
  pythonImportFromPublicSurfaceManifest,
  renderPublicSurfaceManifest,
} from "../src/sdk-quality-surface.js";

const harborPath = resolve("examples/harbor/openapi.yaml");
const whopPath = resolve("examples/whop/openapi.yaml");
const supermemoryContainerTagsPath = resolve("test/fixtures/supermemory-container-tags.yaml");

/** The kit file with `from` swapped for `to`; fails when the sold text no longer holds `from`. */
function tampered(files: Record<string, string>, path: string, from: string | RegExp, to: string): Record<string, string> {
  const source = files[path];
  if (source === undefined) throw new Error(`the kit has no ${path}`);
  const changed = typeof from === "string" ? source.replace(from, to) : source.replace(from, to);
  if (changed === source) throw new Error(`${path} does not contain ${String(from)}`);
  return { ...files, [path]: changed };
}

/** The sold TypeScript declarations of one resource: dist/sdk/resources/<chain>.d.mts. */
function tsResource(chain: string): string {
  return `dist/sdk/resources/${chain}.d.mts`;
}

/** The package module whose source contains `needle`: the Python SDK is split across modules. */
function pythonModuleWith(files: Record<string, string>, needle: string | RegExp): string {
  const found = Object.keys(files)
    .filter((path) => /^src\/.+\.py$/.test(path))
    .find((path) => typeof needle === "string" ? files[path]!.includes(needle) : needle.test(files[path]!));
  if (!found) throw new Error(`no package module contains ${String(needle)}`);
  return found;
}

function harbor() {
  const api = parseOpenApi(harborPath, readFileSync(harborPath, "utf8"));
  return { api, files: generateSurfaces(api).files };
}

function simpleSpec(responseSchema: object, mediaType = "application/json"): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Surface Probe", version: "1" },
    paths: {
      "/widgets": {
        get: {
          operationId: "listWidgets",
          summary: "List widgets",
          responses: {
            "200": {
              description: "widgets",
              content: { [mediaType]: { schema: responseSchema } },
            },
          },
        },
      },
    },
  });
}

function multipleStreamsSpec(): string {
  const response = {
    "200": {
      description: "events",
      content: { "text/event-stream": { schema: { type: "string" } } },
    },
  };
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Multiple Streams", version: "1" },
    paths: {
      "/widgets/events": {
        get: { operationId: "listWidgetEvents", responses: response },
        post: { operationId: "createWidgetEventStream", responses: response },
      },
    },
  });
}

function ergonomicSpec(): string {
  const response = {
    "200": {
      description: "ok",
      content: {
        "application/json": {
          schema: {
            type: "object",
            additionalProperties: false,
            required: ["id"],
            properties: { id: { type: "string" } },
          },
        },
      },
    },
  };
  const body = {
    required: true,
    content: {
      "application/json": {
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: { name: { type: "string" } },
        },
      },
    },
  };
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Ergonomic Probe", version: "1" },
    paths: {
      "/connections/{connection_id}": {
        post: {
          operationId: "updateConnection",
          summary: "Update a connection",
          parameters: [{ name: "connection_id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: body,
          responses: response,
        },
      },
      "/documents": {
        get: { operationId: "listDocuments", summary: "List documents", responses: response },
      },
      "/documents/batch": {
        post: { operationId: "createDocumentBatch", summary: "Create a document batch", requestBody: body, responses: response },
      },
      "/documents/file": {
        post: { operationId: "createDocumentFile", summary: "Create a document file", requestBody: body, responses: response },
      },
    },
  });
}

function namedRequestSpec(): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Named Request Probe", version: "1" },
    paths: {
      "/widgets": {
        post: {
          operationId: "createWidget",
          summary: "Create a widget",
          parameters: [{ name: "expand", in: "query", required: false, schema: { type: "boolean" } }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["name"],
                  properties: { name: { type: "string" } },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "ok",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    additionalProperties: false,
                    required: ["id"],
                    properties: { id: { type: "string" } },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
}

function bodyPaginationSpec(): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Body Pages", version: "1" },
    paths: {
      "/things/list": {
        post: {
          operationId: "listThings",
          summary: "List things",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["filter"],
                  properties: {
                    filter: { type: "string" },
                    page: { type: "integer" },
                    limit: { type: "integer" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "page",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["things"],
                    properties: {
                      things: {
                        type: "array",
                        items: {
                          type: "object",
                          required: ["id"],
                          properties: { id: { type: "string" } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/singles": {
        get: {
          operationId: "listSingles",
          summary: "List singles once",
          responses: {
            "200": {
              description: "complete list",
              content: { "application/json": { schema: { type: "array", items: { type: "string" } } } },
            },
          },
        },
      },
    },
  });
}

function describedParametersSpec(): string {
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "Described Parameters", version: "1" },
    paths: {
      "/groups/{from}/members": {
        post: {
          operationId: "createGroupMember",
          summary: "Create a group member",
          parameters: [
            {
              name: "from",
              in: "path",
              required: true,
              description: "Source group identifier.",
              schema: { type: "string" },
            },
            {
              name: "match",
              in: "query",
              required: false,
              description: "Optional membership match.",
              schema: { type: "string" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["class"],
                  properties: {
                    class: { type: "string", description: "Membership class." },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Created member",
              content: {
                "application/json": {
                  schema: { type: "object", additionalProperties: true },
                },
              },
            },
          },
        },
      },
    },
  });
}

describe("public SDK quality surface", () => {
  it("emits deterministic manifests from the sold declarations and branded Python artifact", () => {
    const { api, files } = harbor();
    const first = buildPublicSurfaceManifests(api, files);
    const second = buildPublicSurfaceManifests(api, files);

    expect(first.map(renderPublicSurfaceManifest)).toEqual(second.map(renderPublicSurfaceManifest));
    expect(first.map((manifest) => manifest.language)).toEqual(["typescript", "python"]);
    const ts = first[0]!;
    const py = first[1]!;
    expect(ts.artifact).toBe("dist/sdk.d.mts");
    expect(pythonImportFromPublicSurfaceManifest(py)).toBe("harbor");

    const tsGet = ts.operations.find((operation) => operation.operationRef === "getCustomer")!;
    expect(tsGet.primary.coordinate).toBe("client.customers.get");
    // The raw response is the same call's APIPromise, read with asResponse() (design-pr6 4.12).
    expect(tsGet.raw.coordinate).toBe("client.customers.get().asResponse");
    expect(tsGet.raw.present).toBe(true);
    expect(tsGet.primary.completion).toEqual({ client: true, resource: true, operation: true });
    expect(tsGet.primary.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "id", wireNames: ["id"], location: "path", required: true, type: "string" }),
    ]));
    expect(tsGet.primary.returnType).toContain("Customer");
    // The one-line doc carries the route after the summary, as api.md does.
    expect(tsGet.primary.documentation).toMatchObject({ present: true, summary: expect.stringMatching(/^Fetch a customer\b/), returns: true });

    const tsCustomers = ts.operations.find((operation) => operation.operationRef === "listCustomers")!;
    expect(tsCustomers.capabilities.pagination).toEqual({ present: false, coordinates: [] });
    const tsList = ts.operations.find((operation) => operation.operationRef === "listOrders")!;
    expect(tsList.capabilities.pagination).toEqual({
      present: true,
      coordinates: ["client.orders.list", "client.orders.paginate"],
    });
    const tsItems = ts.operations.find((operation) => operation.operationRef === "addOrderItem")!;
    // Coordinates follow the planned chain in the kit's surface contract, nested or not.
    const contract = JSON.parse(files["surface-contract.json"]!) as { operations: Array<{ operationId: string; names: { ts: { path: string[] } } }> };
    const planned = contract.operations.find((operation) => operation.operationId === "addOrderItem")!.names.ts.path;
    expect(tsItems.primary.coordinate).toBe(`client.${planned.join(".")}`);
    expect(tsList.capabilities.auth).toEqual({ clientConfiguration: true, required: true });
    expect(tsList.capabilities.error.apiError).toBe(true);

    const pyGet = py.operations.find((operation) => operation.operationRef === "getCustomer")!;
    expect(pyGet.primary.coordinate).toBe("client.customers.get");
    expect(pyGet.asyncPrimary?.coordinate).toBe("asyncClient.customers.get");
    expect(pyGet.raw.coordinate).toBe("client.customers.with_raw_response.get");
    expect(pyGet.syncAsyncParity).toEqual({ applicable: true, primary: true, raw: true });
    expect(pyGet.primary.parameters[0]).toMatchObject({ name: "id", wireNames: ["id"], required: true, type: "str" });
    // The Python docstring's first line carries the route after the summary (as api.md does).
    expect(pyGet.primary.documentation).toMatchObject({ present: true, summary: expect.stringMatching(/^Fetch a customer\b/) });
    expect(py.typeEscapes).not.toContain("SimpleNamespace");

    const tsComparison = comparePublicSurfaceManifest(api, ts);
    const pyComparison = comparePublicSurfaceManifest(api, py);
    expect([...new Set(tsComparison.mismatches.map((item) => item.code))].sort()).toEqual([]);
    expect([...new Set(pyComparison.mismatches.map((item) => item.code))].sort()).toEqual([]);
    const quality = gatePublicSdkSurface(api, files);
    expect([...new Set(quality.mismatches.map((item) => item.code))].sort()).toEqual([]);
  });

  it("fails closed when a sold TypeScript completion disagrees with SurfacePlan", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    const broken = tampered(files, tsResource("customers"), "    get(id: string, options?: RequestOptions)", "    getBroken(id: string, options?: RequestOptions)");

    const manifest = inspectTypeScriptPublicSurface(api, broken, plan);
    const get = manifest.operations.find((operation) => operation.operationRef === "getCustomer")!;
    expect(get.primary.completion).toEqual({ client: true, resource: false, operation: false });
    expect(manifest.unplannedCoordinates).toContain("client.customers.getBroken");
    expect(comparePublicSurfaceManifest(api, manifest, plan)).toMatchObject({
      ok: false,
      mismatches: expect.arrayContaining([
        expect.objectContaining({ code: "unplanned-coordinates" }),
        expect.objectContaining({ operationRef: "getCustomer", code: "primary.completion" }),
        expect.objectContaining({ operationRef: "getCustomer", code: "primary.present" }),
      ]),
    });
  });

  it("refuses a manifest that silently omits planned operations", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    const manifest = inspectTypeScriptPublicSurface(api, files, plan);
    expect(comparePublicSurfaceManifest(api, manifest, plan)).toEqual({ ok: true, mismatches: [] });

    const truncated = { ...manifest, operations: manifest.operations.slice(1) };
    expect(comparePublicSurfaceManifest(api, truncated, plan).mismatches).toContainEqual(expect.objectContaining({
      code: "manifest.operation-count",
      expected: manifest.operations.length,
      actual: manifest.operations.length - 1,
    }));
  });

  it("reads Python annotations with ast and rejects sync-async drift from the branded artifact", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    // The async twin of customers.get renames its path argument; the sync method keeps `id`.
    const drifted = tampered(files, "src/harbor/resources/customers.py",
      "    async def get(\n        self,\n        id: str,",
      "    async def get(\n        self,\n        customer_id: str,");

    const manifest = inspectPythonPublicSurface(api, drifted, plan);
    const get = manifest.operations.find((operation) => operation.operationRef === "getCustomer")!;
    expect(get.syncAsyncParity.primary).toBe(false);
    expect(comparePublicSurfaceManifest(api, manifest, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "getCustomer", code: "asyncPrimary.parameters" }),
      expect.objectContaining({ operationRef: "getCustomer", code: "sync-async-parity" }),
    ]));
  });

  it("allows explicit free-form values but rejects untyped streaming events", () => {
    const freeForm = parseOpenApi("free-form.json", simpleSpec({ type: "object", additionalProperties: true }));
    const freeFiles = generateSurfaces(freeForm).files;
    const freeGate = gatePublicSdkSurface(freeForm, freeFiles);
    expect(freeGate.ok, JSON.stringify(freeGate.mismatches)).toBe(true);
    expect(freeGate.manifests[0]?.typeEscapes).toContain("unknown");

    const structured = parseOpenApi("structured.json", simpleSpec({
      type: "object",
      additionalProperties: false,
      required: ["id"],
      properties: { id: { type: "string" } },
    }));
    const structuredFiles = generateSurfaces(structured).files;
    const structuredGate = gatePublicSdkSurface(structured, tampered(structuredFiles, tsResource("widgets"),
      /^    list\(options\?: RequestOptions\): [^;]+;/m, "    list(options?: RequestOptions): APIPromise<unknown>;"));
    expect(structuredGate.mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ language: "typescript", operationRef: "listWidgets", code: "primary.type-escapes" }),
    ]));

    const stream = parseOpenApi("stream.json", simpleSpec({}, "text/event-stream"));
    const streamFiles = generateSurfaces(stream).files;
    const streamGate = gatePublicSdkSurface(stream, streamFiles);
    expect(streamGate.ok).toBe(false);
    expect(streamGate.mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ language: "typescript", operationRef: "listWidgets", code: "primary.type-escapes" }),
    ]));
    const streamTs = streamGate.manifests.find((manifest) => manifest.language === "typescript")!;
    expect(streamTs.operations[0]?.capabilities.stream).toMatchObject({ present: true });
  });

  it("flags redundant names while nested path operations stay on their stable parent", () => {
    // The naming engine reads POST /connections/{id} as connections.update, so
    // the stutter the gate exists to catch has to be asked for by name.
    const stutter = JSON.parse(ergonomicSpec()) as { paths: Record<string, Record<string, Record<string, unknown>>> };
    stutter.paths["/connections/{connection_id}"]!.post!["x-lockstep-name"] = "connections";
    const api = parseOpenApi("ergonomic.json", JSON.stringify(stutter));
    const files = generateSurfaces(api).files;
    const gate = gatePublicSdkSurface(api, files);
    const plan = buildSurfacePlan(api);

    expect(gate.mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({
        language: "typescript",
        operationRef: "updateConnection",
        code: "primary.resource-method-redundancy",
        actual: "client.connections.connections",
      }),
      expect.objectContaining({
        language: "python",
        operationRef: "updateConnection",
        code: "primary.resource-method-redundancy",
        actual: "client.connections.connections",
      }),
    ]));
    expect(gate.mismatches.some((item) => item.code === "primary.path-fragment-pseudo-resource")).toBe(false);
    expect(plan.operations.find((item) => item.operationId === "createDocumentBatch")?.semantic.ts).toMatchObject({
      resource: "documents",
      method: "createBatch",
    });
    expect(plan.operations.find((item) => item.operationId === "createDocumentFile")?.semantic.py).toMatchObject({
      resource: "documents",
      method: "create_file",
    });
  });

  it("does not infer a parent from same-resource operations or a child resource", () => {
    const api = parseOpenApi(
      supermemoryContainerTagsPath,
      readFileSync(supermemoryContainerTagsPath, "utf8"),
    );
    const naming = {
      resources: {
        postV3ContainerTagsMerge: "containerTagsMerge",
        getV3ContainerTagsMergeByMergeId: "containerTagsMerge",
      },
    };
    const plan = buildSurfacePlan(api, true, naming);
    const files = generateSurfaces(api, { naming }).files;
    const comparison = gatePublicSdkSurface(api, files, plan);
    const primaryRefs = new Set([
      "getV3ContainerTagsList",
      "getV3ContainerTagsByContainerTag",
      "patchV3ContainerTagsByContainerTag",
      "deleteV3ContainerTagsByContainerTag",
    ]);

    expect(plan.operations.filter((row) => primaryRefs.has(row.operationId)).map((row) => row.semantic.ts.resource))
      .toEqual(["containerTags", "containerTags", "containerTags", "containerTags"]);
    expect(comparison.mismatches.filter((item) =>
      primaryRefs.has(item.operationRef ?? "")
      && item.code === "primary.path-fragment-pseudo-resource",
    )).toEqual([]);
  });

  it("documents described Python parameters by their semantic names and rejects wire-name drift", () => {
    const api = parseOpenApi("described-parameters.json", describedParametersSpec());
    const files = generateSurfaces(api).files;
    const manifest = inspectPythonPublicSurface(api, files);
    const operation = manifest.operations.find((item) => item.operationRef === "createGroupMember")!;

    expect(operation.primary.parameters.map((parameter) => parameter.name)).toEqual([
      "from_",
      "class_",
      "match_",
      // Per-call options arrive as one typed **request_options (RequestOptionsArgs: max_retries, timeout, idempotency_key).
      "**request_options",
    ]);
    expect(operation.primary.documentation.parameters).toEqual(["class_", "from_", "match_"]);
    expect(comparePublicSurfaceManifest(api, manifest).mismatches).not.toContainEqual(expect.objectContaining({
      operationRef: "createGroupMember",
      code: "primary.documentation.parameters",
    }));

    const artifact = pythonModuleWith(files, "            class_: Membership class.");
    const tampered = {
      ...files,
      [artifact]: files[artifact]!.replaceAll("            class_: Membership class.", "            class: Membership class."),
    };
    expect(tampered[artifact]).not.toBe(files[artifact]);
    const drifted = inspectPythonPublicSurface(api, tampered);
    expect(comparePublicSurfaceManifest(api, drifted).mismatches).toContainEqual(expect.objectContaining({
      operationRef: "createGroupMember",
      code: "primary.documentation.parameters",
      expected: ["class_", "from_", "match_"],
      actual: ["class", "from_", "match_"],
    }));
  });

  it("inspects large Python artifacts without a bidirectional pipe deadlock", () => {
    const { api, files } = harbor();
    const artifact = Object.keys(files).find((path) => path.endsWith("/__init__.py"))!;
    const padding = Array.from(
      { length: 5_000 },
      (_, index) => `class SurfacePadding${index}:\n    pass`,
    ).join("\n\n");
    const manifest = inspectPythonPublicSurface(api, {
      ...files,
      [artifact]: `${files[artifact]}\n\n${padding}\n`,
    });

    expect(manifest.operations).toHaveLength(api.resources.flatMap((resource) => resource.operations).length);
  }, 20_000);

  it("accepts one named TypeScript request object for body and query inputs", () => {
    const api = parseOpenApi("named-request.json", namedRequestSpec());
    const files = generateSurfaces(api).files;
    // The native call takes the query and body fields in one params object (design-pr6 4.12).
    const manifest = inspectTypeScriptPublicSurface(api, files);
    expect(manifest.operations[0]?.primary.parameters).toEqual([
      expect.objectContaining({ name: "params", wireNames: ["expand", "name"], required: true, members: ["expand", "name"] }),
      expect.objectContaining({ name: "options", location: "control", required: false }),
    ]);
    expect(comparePublicSurfaceManifest(api, manifest)).toEqual({ ok: true, mismatches: [] });

    // Split back into positional body and query values, the call shape no longer matches the plan.
    const split = inspectTypeScriptPublicSurface(api, tampered(files, tsResource("widgets"),
      "    create(params: WidgetsCreateParams, options?: RequestOptions)",
      "    create(body: { name: string }, query?: { expand?: boolean }, options?: RequestOptions)"));
    expect(comparePublicSurfaceManifest(api, split).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "createWidget", code: "primary.positional-request-parameters" }),
      expect.objectContaining({ operationRef: "createWidget", code: "primary.parameters" }),
    ]));
    // A params object that drops a planned field is caught by name.
    const dropped = inspectTypeScriptPublicSurface(api, tampered(files, tsResource("widgets"), "    expand?: boolean;\n", ""));
    expect(comparePublicSurfaceManifest(api, dropped).mismatches).toContainEqual(expect.objectContaining({
      operationRef: "createWidget",
      code: "primary.request-members",
      expected: ["expand", "name"],
      actual: ["name"],
    }));
  });

  it("accepts sole typed body and query objects but rejects a structured loose bag", () => {
    const { api, files } = harbor();
    const baseline = inspectTypeScriptPublicSurface(api, files);
    const comparison = comparePublicSurfaceManifest(api, baseline);
    for (const operationRef of ["createCustomer", "listOrders"]) {
      expect(comparison.mismatches).not.toContainEqual(expect.objectContaining({
        operationRef,
        code: "primary.positional-request-parameters",
      }));
    }

    const loose = inspectTypeScriptPublicSurface(api, tampered(files, tsResource("orders"),
      "    list(params?: OrdersListParams, options?: RequestOptions)",
      "    list(params?: unknown, options?: RequestOptions)"));
    expect(comparePublicSurfaceManifest(api, loose).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "listOrders", code: "primary.type-escapes" }),
      expect.objectContaining({ operationRef: "listOrders", code: "primary.positional-request-parameters" }),
    ]));
  });

  it("does not reject explicit free-form or no-content response types", () => {
    const cases = [
      {
        name: "no-content",
        status: "204",
        operationId: "deleteWidget",
        method: "delete",
      },
      {
        name: "bodyless-accepted",
        status: "202",
        operationId: "checkWidget",
        method: "get",
      },
    ] as const;
    for (const item of cases) {
      const spec = JSON.stringify({
        openapi: "3.0.3",
        info: { title: `${item.name} probe`, version: "1" },
        paths: {
          "/widgets/{id}": {
            [item.method]: {
              operationId: item.operationId,
              summary: item.name,
              parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
              responses: { [item.status]: { description: item.name } },
            },
          },
        },
      });
      const api = parseOpenApi(`${item.name}.json`, spec);
      const gate = gatePublicSdkSurface(api, generateSurfaces(api).files);
      const typeEscapeFindings = gate.mismatches.filter((finding) =>
        finding.operationRef === item.operationId && finding.code.endsWith("type-escapes"));
      expect(typeEscapeFindings, JSON.stringify(typeEscapeFindings)).toEqual([]);
    }
  });

  it("requires a TypeScript void return when the spec promises no body", () => {
    const cases = [
      { name: "no-content", status: "204", operationId: "deleteWidget", method: "delete" },
      { name: "empty-write", status: "200", operationId: "touchWidget", method: "post" },
    ] as const;
    for (const item of cases) {
      const spec = JSON.stringify({
        openapi: "3.0.3",
        info: { title: `${item.name} probe`, version: "1" },
        paths: {
          "/widgets/{id}": {
            [item.method]: {
              operationId: item.operationId,
              summary: item.name,
              parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
              responses: { [item.status]: { description: item.name } },
            },
          },
        },
      });
      const api = parseOpenApi(`${item.name}.json`, spec);
      const files = generateSurfaces(api).files;
      expect(files[tsResource("widgets")]).toContain("APIPromise<void>;");
      const returnFindings = (gate: ReturnType<typeof gatePublicSdkSurface>) =>
        gate.mismatches.filter((finding) => finding.operationRef === item.operationId && finding.code.endsWith("return-type"));
      const accepted = gatePublicSdkSurface(api, files);
      expect(returnFindings(accepted), JSON.stringify(returnFindings(accepted))).toEqual([]);
      const drifted = gatePublicSdkSurface(api, tampered(files, tsResource("widgets"), "APIPromise<void>;", "APIPromise<Record<string, unknown>>;"));
      expect(returnFindings(drifted)).toContainEqual(expect.objectContaining({ language: "typescript", code: "primary.return-type" }));
    }
  });

  it("rejects concrete type drift in TypeScript and Python annotations", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    const tsManifest = inspectTypeScriptPublicSurface(api, tampered(files, tsResource("customers"),
      "    get(id: string, options?: RequestOptions): APIPromise<Customer>;",
      "    get(id: number, options?: RequestOptions): APIPromise<boolean>;"), plan);
    expect(comparePublicSurfaceManifest(api, tsManifest, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.parameter-types" }),
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.return-type" }),
    ]));

    // The sync customers.get: an int id and a bool result, where the spec has a string and a Customer.
    const pyManifest = inspectPythonPublicSurface(api, tampered(files, "src/harbor/resources/customers.py",
      /(    def get\(\n        self,\n        id: )str(,\n        \*\*request_options: Unpack\[RequestOptionsArgs\],\n    \) -> )CustomerType:/, "$1int$2bool:"), plan);
    expect(comparePublicSurfaceManifest(api, pyManifest, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.parameter-types" }),
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.return-type" }),
    ]));
  });

  it("rejects undeclared union branches and accepts only IR-authorized branches", () => {
    const { api, files } = harbor();
    const tsManifest = inspectTypeScriptPublicSurface(api, tampered(files, tsResource("customers"),
      "    get(id: string, options?: RequestOptions): APIPromise<Customer>;",
      "    get(id: string | number, options?: RequestOptions): APIPromise<Customer | number>;"));
    expect(comparePublicSurfaceManifest(api, tsManifest).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ language: "typescript", operationRef: "getCustomer", code: "primary.parameter-types" }),
      expect.objectContaining({ language: "typescript", operationRef: "getCustomer", code: "primary.return-type" }),
    ]));

    const plan = buildSurfacePlan(api);
    const pyManifest = inspectPythonPublicSurface(api, tampered(files, "src/harbor/resources/customers.py",
      /(    def get\(\n        self,\n        id: )str(,\n        \*\*request_options: Unpack\[RequestOptionsArgs\],\n    \) -> )CustomerType:/, "$1Union[str, int]$2Union[CustomerType, int]:"), plan);
    expect(comparePublicSurfaceManifest(api, pyManifest, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ language: "python", operationRef: "getCustomer", code: "primary.parameter-types" }),
      expect.objectContaining({ language: "python", operationRef: "getCustomer", code: "primary.return-type" }),
    ]));

    const unionApi = parseOpenApi("authorized-union.json", simpleSpec({
      oneOf: [{ type: "string" }, { type: "integer" }],
    }));
    const unionGate = gatePublicSdkSurface(unionApi, generateSurfaces(unionApi).files);
    expect(unionGate.mismatches.filter((item) => item.code.endsWith("return-type"))).toEqual([]);
  });

  it("proves Python client wiring, asyncness, and keyword-only semantics", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    // The sync client loses its customers accessor: the resource class is still declared, the client does not reach it.
    const unwired = inspectPythonPublicSurface(api, tampered(files, "src/harbor/_client.py",
      "    @cached_property\n    def customers(self) -> CustomersResource:",
      "    def customers_helper(self) -> CustomersResource:"), plan);
    const unwiredGet = unwired.operations.find((operation) => operation.operationRef === "getCustomer")!;
    expect(unwiredGet.primary.completion).toMatchObject({ client: false });
    expect(comparePublicSurfaceManifest(api, unwired, plan).mismatches).toContainEqual(expect.objectContaining({
      operationRef: "getCustomer",
      code: "primary.completion",
    }));

    // The async update turns into a plain def whose body fields are positional.
    const drifted = inspectPythonPublicSurface(api, tampered(files, "src/harbor/resources/customers.py",
      "    async def update(\n        self,\n        id: str,\n        *,\n",
      "    def update(\n        self,\n        id: str,\n"), plan);
    expect(comparePublicSurfaceManifest(api, drifted, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "updateCustomer", code: "asyncPrimary.async" }),
      expect.objectContaining({ operationRef: "updateCustomer", code: "asyncPrimary.keyword-only" }),
      expect.objectContaining({ operationRef: "updateCustomer", code: "sync-async-parity" }),
    ]));
  });

  it("requires TypeScript pagination helpers to match parameters and yielded item types", () => {
    const { api, files } = harbor();
    const baseline = inspectTypeScriptPublicSurface(api, files);
    expect(baseline.operations.find((operation) => operation.operationRef === "listOrders")!.capabilities.pagination.present).toBe(true);
    // The list yields the wrong item, or its paginate twin takes other arguments: either way the pager is not the planned one.
    for (const [from, to] of [
      ["    list(params?: OrdersListParams, options?: RequestOptions): PagePromise<Order, OrderPage>;", "    list(params?: OrdersListParams, options?: RequestOptions): PagePromise<string, OrderPage>;"],
      ["    paginate(params?: OrdersListParams, options?: RequestOptions): PagePromise<Order, OrderPage>;", "    paginate(wrong: number): PagePromise<Order, OrderPage>;"],
    ] as const) {
      const manifest = inspectTypeScriptPublicSurface(api, tampered(files, tsResource("orders"), from, to));
      const list = manifest.operations.find((operation) => operation.operationRef === "listOrders")!;
      expect(list.capabilities.pagination.present).toBe(false);
      expect(comparePublicSurfaceManifest(api, manifest).mismatches).toContainEqual(expect.objectContaining({
        operationRef: "listOrders",
        code: "pagination",
      }));
    }
  });

  it("requires Python sync and async pagination helpers to match their full contracts", () => {
    const { api, files } = harbor();
    const artifact = pythonModuleWith(files, ") -> SyncPaginator[OrderType]:");
    const baseline = inspectPythonPublicSurface(api, files);
    expect(baseline.operations.find((operation) => operation.operationRef === "listOrders")?.capabilities.pagination.present).toBe(true);
    for (const [from, to] of [
      [") -> SyncPaginator[OrderType]:", ") -> SyncPaginator[str]:"],
      [") -> AsyncPaginator[OrderType]:", ") -> AsyncPaginator[str]:"],
    ] as const) {
      const manifest = inspectPythonPublicSurface(api, tampered(files, artifact, from, to));
      expect(manifest.operations.find((operation) => operation.operationRef === "listOrders")?.capabilities.pagination.present).toBe(false);
      expect(comparePublicSurfaceManifest(api, manifest).mismatches).toContainEqual(expect.objectContaining({
        language: "python",
        operationRef: "listOrders",
        code: "pagination",
      }));
    }
  });

  it("validates stream helper parameters, sync shape, and event item types", () => {
    const api = parseOpenApi("stream-contract.json", simpleSpec({ type: "string" }, "text/event-stream"));
    const files = generateSurfaces(api).files;
    // A stream is the method itself: it resolves to a Stream of the spec's event type.
    expect(files[tsResource("widgets")]).toMatch(/^    list\([^\n]*\): APIPromise<Stream<string>>;$/m);
    const typedTs = inspectTypeScriptPublicSurface(api, files);
    expect(typedTs.operations[0]?.capabilities.stream).toEqual({ present: true, coordinates: ["client.widgets.list"] });
    const brokenTs = inspectTypeScriptPublicSurface(api, tampered(files, tsResource("widgets"), "APIPromise<Stream<string>>", "APIPromise<Stream<number>>"));
    expect(brokenTs.operations[0]?.capabilities.stream.present).toBe(false);
    expect(comparePublicSurfaceManifest(api, brokenTs).mismatches).toContainEqual(expect.objectContaining({
      language: "typescript",
      operationRef: "listWidgets",
      code: "stream",
    }));

    const artifact = pythonModuleWith(files, ") -> Stream[str]:");
    const typedPy = inspectPythonPublicSurface(api, files);
    expect(typedPy.operations[0]?.capabilities.stream.present).toBe(true);
    for (const [from, to] of [[") -> Stream[str]:", ") -> Stream[int]:"], [") -> AsyncStream[str]:", ") -> AsyncStream[int]:"]] as const) {
      const manifest = inspectPythonPublicSurface(api, tampered(files, artifact, from, to));
      expect(manifest.operations[0]?.capabilities.stream.present).toBe(false);
      expect(comparePublicSurfaceManifest(api, manifest).mismatches).toContainEqual(expect.objectContaining({
        language: "python",
        operationRef: "listWidgets",
        code: "stream",
      }));
    }
  });

  it("expects each stream on its own method when a resource carries multiple streams", () => {
    const api = parseOpenApi("multiple-streams.json", multipleStreamsSpec());
    const files = generateSurfaces(api).files;
    const contract = JSON.parse(files["surface-contract.json"]!) as { operations: Array<{ operationId: string; names: { ts: { path: string[] }; python: { path: string[] } } }> };
    const planned = (operationId: string) => contract.operations.find((operation) => operation.operationId === operationId)!.names;
    const ts = inspectTypeScriptPublicSurface(api, files);
    const py = inspectPythonPublicSurface(api, files);
    expect(py.operations).toHaveLength(2);
    for (const operation of ts.operations) {
      expect(operation.capabilities.stream).toEqual({ present: true, coordinates: [`client.${planned(operation.operationRef).ts.path.join(".")}`] });
    }
    for (const operation of py.operations) {
      const path = planned(operation.operationRef).python.path.join(".");
      expect(operation.capabilities.stream).toEqual({ present: true, coordinates: [`client.${path}`, `asyncClient.${path}`] });
    }
    expect([...comparePublicSurfaceManifest(api, ts).mismatches, ...comparePublicSurfaceManifest(api, py).mismatches]
      .filter((item) => item.code === "stream")).toEqual([]);
  });

  it("follows explicit IR pagination authority for body and complete-list operations", () => {
    const api = parseOpenApi("body-pages.json", bodyPaginationSpec());
    const manifests = buildPublicSurfaceManifests(api, generateSurfaces(api).files);
    for (const manifest of manifests) {
      const paginated = manifest.operations.find((operation) => operation.operationRef === "listThings")!;
      const complete = manifest.operations.find((operation) => operation.operationRef === "listSingles")!;
      expect(paginated.capabilities.pagination.present).toBe(true);
      expect(paginated.capabilities.pagination.coordinates.length).toBeGreaterThan(0);
      expect(complete.capabilities.pagination).toEqual({ present: false, coordinates: [] });
    }
  });

  it("accepts Whop getUser returning a structured User with explicit free-form leaves", () => {
    const api = parseOpenApi(whopPath, readFileSync(whopPath, "utf8"));
    const gate = gatePublicSdkSurface(api, generateSurfaces(api).files);
    const ts = gate.manifests.find((manifest) => manifest.language === "typescript")!;
    const getUser = ts.operations.find((operation) => operation.operationRef === "getUser")!;
    expect(getUser.primary.returnType).toContain("User");
    expect(getUser.primary.returnTypeEscapes).toContain("unknown");
    expect(gate.mismatches.filter((finding) =>
      finding.operationRef === "getUser"
      && (finding.code.endsWith("type-escapes") || finding.code.endsWith("return-type"))),
    ).toEqual([]);
  });
});
