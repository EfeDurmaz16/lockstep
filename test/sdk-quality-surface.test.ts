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
    expect(tsGet.raw.coordinate).toBe("client.raw.getCustomer");
    expect(tsGet.primary.completion).toEqual({ client: true, resource: true, operation: true });
    expect(tsGet.primary.parameters).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "id", wireNames: ["id"], location: "path", required: true, type: "string" }),
    ]));
    expect(tsGet.primary.returnType).toContain("Customer");
    expect(tsGet.primary.documentation).toMatchObject({ present: true, summary: "Fetch a customer" });

    const tsCustomers = ts.operations.find((operation) => operation.operationRef === "listCustomers")!;
    expect(tsCustomers.capabilities.pagination).toEqual({ present: false, coordinates: [] });
    const tsList = ts.operations.find((operation) => operation.operationRef === "listOrders")!;
    expect(tsList.capabilities.pagination).toEqual({
      present: true,
      coordinates: ["client.orders.paginate", "client.orders.listAll"],
    });
    expect(tsList.capabilities.auth).toEqual({ clientConfiguration: true, required: true });
    expect(tsList.capabilities.error.apiError).toBe(true);

    const pyGet = py.operations.find((operation) => operation.operationRef === "getCustomer")!;
    expect(pyGet.primary.coordinate).toBe("client.customers.get");
    expect(pyGet.asyncPrimary?.coordinate).toBe("asyncClient.customers.get");
    expect(pyGet.syncAsyncParity).toEqual({ applicable: true, primary: true, raw: true });
    expect(pyGet.primary.parameters[0]).toMatchObject({ name: "id", wireNames: ["id"], required: true, type: "str" });
    expect(pyGet.primary.documentation).toMatchObject({ present: true, summary: "Fetch a customer" });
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
    const target = plan.operations.find((operation) => operation.operationId === "getCustomer")!;
    const declaration = files["dist/sdk.d.mts"]!;
    const classStart = declaration.indexOf(`export declare class ${target.semantic.ts.resourceClass}`);
    const classEnd = declaration.indexOf("\n}", classStart);
    expect(classStart).toBeGreaterThanOrEqual(0);
    const block = declaration.slice(classStart, classEnd);
    const changed = block.replace(
      `    ${target.semantic.ts.method}(id: string, opts?: RequestOptions)`,
      `    ${target.semantic.ts.method}Broken(id: string, opts?: RequestOptions)`,
    );
    expect(changed).not.toBe(block);
    const tampered = {
      ...files,
      "dist/sdk.d.mts": declaration.slice(0, classStart) + changed + declaration.slice(classEnd),
    };

    const manifest = inspectTypeScriptPublicSurface(api, tampered, plan);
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
    const target = plan.operations.find((operation) => operation.operationId === "getCustomer")!;
    const artifact = pythonModuleWith(files, `class ${target.semantic.py.asyncResourceClass}:`);
    const source = files[artifact]!;
    const classStart = source.indexOf(`class ${target.semantic.py.asyncResourceClass}:`);
    const classEnd = source.indexOf("\nclass ", classStart + 1);
    const block = source.slice(classStart, classEnd);
    const changed = block.replace(
      `async def ${target.semantic.py.method}(self, id: str, *,`,
      `async def ${target.semantic.py.method}(self, customer_id: str, *,`,
    );
    expect(changed).not.toBe(block);
    const tampered = {
      ...files,
      [artifact]: source.slice(0, classStart) + changed + source.slice(classEnd),
    };

    const manifest = inspectPythonPublicSurface(api, tampered, plan);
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
    const declaration = structuredFiles["dist/sdk.d.mts"]!;
    const method = declaration.match(/^    list\(opts\?: RequestOptions\): [^;]+;/m)?.[0];
    expect(method).toBeTruthy();
    const structuredGate = gatePublicSdkSurface(structured, {
      ...structuredFiles,
      "dist/sdk.d.mts": declaration.replace(method!, "    list(opts?: RequestOptions): unknown;"),
    });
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
      "max_retries",
      "timeout",
      "idempotency_key",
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
    const declaration = files["dist/sdk.d.mts"]!;
    const splitManifest = inspectTypeScriptPublicSurface(api, files);
    expect(comparePublicSurfaceManifest(api, splitManifest).mismatches).toContainEqual(expect.objectContaining({
      operationRef: "createWidget",
      code: "primary.positional-request-parameters",
    }));
    const current = "    create(body: WidgetsCreateBody, query?: WidgetsCreateParams, opts?: RequestOptions): APIPromise<WidgetsCreateResponse>;";
    const replacement = "    create(request: { body: WidgetsCreateBody; query?: WidgetsCreateParams }, opts?: RequestOptions): APIPromise<WidgetsCreateResponse>;";
    expect(declaration).toContain(current);
    // The raw surface is typed by reference to the resource method, so pin it to its
    // wire signature first: this case changes the primary call only.
    const rawCurrent = "    createWidget: WidgetsResource[\"create\"];";
    const rawPinned = "    createWidget: (body: WidgetsCreateBody, query?: WidgetsCreateParams, opts?: RequestOptions) => APIPromise<WidgetsCreateResponse>;";
    expect(declaration).toContain(rawCurrent);
    const manifest = inspectTypeScriptPublicSurface(api, {
      ...files,
      "dist/sdk.d.mts": declaration.replace(rawCurrent, rawPinned).replace(current, replacement),
    });

    expect(manifest.operations[0]?.primary.parameters).toEqual([
      expect.objectContaining({ name: "request", wireNames: ["body", "expand"], required: true }),
      expect.objectContaining({ name: "opts", location: "control", required: false }),
    ]);
    expect(comparePublicSurfaceManifest(api, manifest)).toEqual({ ok: true, mismatches: [] });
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

    const declaration = files["dist/sdk.d.mts"]!;
    const current = "    list(query?: OrdersListParams, opts?: RequestOptions): PagePromise<OrderPage, Order>;";
    const changed = "    list(query?: unknown, opts?: RequestOptions): PagePromise<OrderPage, Order>;";
    expect(declaration).toContain(current);
    const loose = inspectTypeScriptPublicSurface(api, {
      ...files,
      "dist/sdk.d.mts": declaration.replace(current, changed),
    });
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
      const declaration = files["dist/sdk.d.mts"]!;
      expect(declaration).toContain("APIPromise<void>;");
      const returnFindings = (gate: ReturnType<typeof gatePublicSdkSurface>) =>
        gate.mismatches.filter((finding) => finding.operationRef === item.operationId && finding.code.endsWith("return-type"));
      const accepted = gatePublicSdkSurface(api, files);
      expect(returnFindings(accepted), JSON.stringify(returnFindings(accepted))).toEqual([]);
      const drifted = gatePublicSdkSurface(api, {
        ...files,
        "dist/sdk.d.mts": declaration.replaceAll("APIPromise<void>;", "APIPromise<Record<string, unknown>>;"),
      });
      expect(returnFindings(drifted)).toContainEqual(expect.objectContaining({ language: "typescript", code: "primary.return-type" }));
    }
  });

  it("rejects concrete type drift in TypeScript and Python annotations", () => {
    const { api, files } = harbor();
    const plan = buildSurfacePlan(api);
    const target = plan.operations.find((operation) => operation.operationId === "getCustomer")!;
    const declaration = files["dist/sdk.d.mts"]!;
    const tsCurrent = "    get(id: string, opts?: RequestOptions): APIPromise<Customer>;";
    const tsChanged = "    get(id: number, opts?: RequestOptions): APIPromise<boolean>;";
    expect(declaration).toContain(tsCurrent);
    const tsManifest = inspectTypeScriptPublicSurface(api, {
      ...files,
      "dist/sdk.d.mts": declaration.replace(tsCurrent, tsChanged),
    }, plan);
    expect(comparePublicSurfaceManifest(api, tsManifest, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.parameter-types" }),
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.return-type" }),
    ]));

    const artifact = pythonModuleWith(files, `class ${target.semantic.py.resourceClass}:`);
    const source = files[artifact]!;
    const classStart = source.indexOf(`class ${target.semantic.py.resourceClass}:`);
    const classEnd = source.indexOf("\nclass ", classStart + 1);
    const block = source.slice(classStart, classEnd);
    const pyChanged = block.replace(
      `def ${target.semantic.py.method}(self, id: str, *,`,
      `def ${target.semantic.py.method}(self, id: int, *,`,
    ).replace(" -> Union[CustomerType, CustomersGetResponseModel]:", " -> bool:");
    expect(pyChanged).not.toBe(block);
    const pyManifest = inspectPythonPublicSurface(api, {
      ...files,
      [artifact]: source.slice(0, classStart) + pyChanged + source.slice(classEnd),
    }, plan);
    expect(comparePublicSurfaceManifest(api, pyManifest, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.parameter-types" }),
      expect.objectContaining({ operationRef: "getCustomer", code: "primary.return-type" }),
    ]));
  });

  it("rejects undeclared union branches and accepts only IR-authorized branches", () => {
    const { api, files } = harbor();
    const declaration = files["dist/sdk.d.mts"]!;
    const tsCurrent = "    get(id: string, opts?: RequestOptions): APIPromise<Customer>;";
    const tsWidened = "    get(id: string | number, opts?: RequestOptions): APIPromise<Customer | number>;";
    expect(declaration).toContain(tsCurrent);
    const tsManifest = inspectTypeScriptPublicSurface(api, {
      ...files,
      "dist/sdk.d.mts": declaration.replace(tsCurrent, tsWidened),
    });
    expect(comparePublicSurfaceManifest(api, tsManifest).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ language: "typescript", operationRef: "getCustomer", code: "primary.parameter-types" }),
      expect.objectContaining({ language: "typescript", operationRef: "getCustomer", code: "primary.return-type" }),
    ]));

    const plan = buildSurfacePlan(api);
    const target = plan.operations.find((operation) => operation.operationId === "getCustomer")!;
    const artifact = pythonModuleWith(files, `class ${target.semantic.py.resourceClass}:`);
    const source = files[artifact]!;
    const classStart = source.indexOf(`class ${target.semantic.py.resourceClass}:`);
    const classEnd = source.indexOf("\nclass ", classStart + 1);
    const block = source.slice(classStart, classEnd);
    const pyWidened = block.replace(
      `def ${target.semantic.py.method}(self, id: str, *,`,
      `def ${target.semantic.py.method}(self, id: Union[str, int], *,`,
    ).replace(" -> Union[CustomerType, CustomersGetResponseModel]:", " -> Union[Customer, CustomersGetResponseModel, int]:");
    expect(pyWidened).not.toBe(block);
    const pyManifest = inspectPythonPublicSurface(api, {
      ...files,
      [artifact]: source.slice(0, classStart) + pyWidened + source.slice(classEnd),
    }, plan);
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
    const target = plan.operations.find((operation) => operation.operationId === "getCustomer")!;
    const clientModule = pythonModuleWith(files, `self.${target.semantic.py.resource}: ${target.semantic.py.resourceClass} = `);
    const clientSource = files[clientModule]!;
    const assignment = [
      `        self.${target.semantic.py.resource}: ${target.semantic.py.resourceClass} = ${target.semantic.py.resourceClass}(self)\n`,
      `        self.${target.semantic.py.resource} = ${target.semantic.py.resourceClass}(self)\n`,
    ].find((candidate) => clientSource.includes(candidate));
    expect(assignment).toBeTruthy();
    const unwired = inspectPythonPublicSurface(api, { ...files, [clientModule]: clientSource.replace(assignment!, "") }, plan);
    const unwiredGet = unwired.operations.find((operation) => operation.operationRef === "getCustomer")!;
    expect(unwiredGet.primary.completion).toMatchObject({ client: false, resource: true, operation: true });

    const artifact = pythonModuleWith(files, `class ${target.semantic.py.asyncResourceClass}:`);
    const source = files[artifact]!;
    const classStart = source.indexOf(`class ${target.semantic.py.asyncResourceClass}:`);
    const classEnd = source.indexOf("\nclass ", classStart + 1);
    const block = source.slice(classStart, classEnd);
    const changed = block.replace(
      `async def ${target.semantic.py.method}(self, id: str, *,`,
      `def ${target.semantic.py.method}(self, id: str,`,
    );
    expect(changed).not.toBe(block);
    const drifted = inspectPythonPublicSurface(api, {
      ...files,
      [artifact]: source.slice(0, classStart) + changed + source.slice(classEnd),
    }, plan);
    expect(comparePublicSurfaceManifest(api, drifted, plan).mismatches).toEqual(expect.arrayContaining([
      expect.objectContaining({ operationRef: "getCustomer", code: "asyncPrimary.async" }),
      expect.objectContaining({ operationRef: "getCustomer", code: "asyncPrimary.keyword-only" }),
      expect.objectContaining({ operationRef: "getCustomer", code: "sync-async-parity" }),
    ]));
  });

  it("requires TypeScript pagination helpers to match parameters and yielded item types", () => {
    const { api, files } = harbor();
    const declaration = files["dist/sdk.d.mts"]!;
    const helper = declaration.match(/^    paginate\(.*;$/m)?.[0];
    expect(helper).toBeTruthy();
    const manifest = inspectTypeScriptPublicSurface(api, {
      ...files,
      "dist/sdk.d.mts": declaration.replace(helper!, "    paginate(wrong: number): AsyncGenerator<string>;"),
    });
    const list = manifest.operations.find((operation) => operation.operationRef === "listOrders")!;
    expect(list.capabilities.pagination.present).toBe(false);
    expect(comparePublicSurfaceManifest(api, manifest).mismatches).toContainEqual(expect.objectContaining({
      operationRef: "listOrders",
      code: "pagination",
    }));
  });

  it("requires Python sync and async pagination helpers to match their full contracts", () => {
    const { api, files } = harbor();
    const artifact = pythonModuleWith(files, /^    (?:async )?def paginate\(self, /m);
    const source = files[artifact]!;
    const signatures = [...source.matchAll(/^    (?:async )?def paginate\(self, [^\n]+\) -> (?:Async)?Iterator\[[^\]]+\]:$/gm)]
      .map((match) => match[0]);
    expect(signatures).toHaveLength(2);
    for (const signature of signatures) {
      const tampered = source.replace(signature, signature.includes("AsyncIterator")
        ? "    def paginate(self, wrong: int) -> AsyncIterator[str]:"
        : "    def paginate(self, wrong: int) -> Iterator[str]:");
      const manifest = inspectPythonPublicSurface(api, { ...files, [artifact]: tampered });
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
    const declaration = files["dist/sdk.d.mts"]!;
    // The emitter types the events from the spec's SSE schema; nothing is hand-typed here.
    const typedDeclaration = declaration;
    expect(typedDeclaration).toMatch(/^    stream\([^\n]+\): Promise<SSEStream<string>>;$/m);
    expect(typedDeclaration).toMatch(/^    iterate\([^\n]+\): AsyncIterable<string>;$/m);
    const typedTs = inspectTypeScriptPublicSurface(api, { ...files, "dist/sdk.d.mts": typedDeclaration });
    expect(typedTs.operations[0]?.capabilities.stream.present).toBe(true);
    const brokenTs = inspectTypeScriptPublicSurface(api, {
      ...files,
      "dist/sdk.d.mts": typedDeclaration.replace(
        /^    iterate\(.*;$/m,
        "    iterate(wrong: number): AsyncGenerator<number>;",
      ),
    });
    expect(brokenTs.operations[0]?.capabilities.stream.present).toBe(false);
    expect(comparePublicSurfaceManifest(api, brokenTs).mismatches).toContainEqual(expect.objectContaining({
      language: "typescript",
      operationRef: "listWidgets",
      code: "stream",
    }));

    const artifact = pythonModuleWith(files, /def iterate\(/);
    const source = files[artifact]!;
    const typedPython = source
      .replace(/(def iterate\([^\n]+\) -> Iterator)\[object\]/g, "$1[str]")
      .replace(/(def iterate\([^\n]+\) -> AsyncIterator)\[object\]/g, "$1[str]");
    expect(typedPython).not.toBe(source);
    const typedPy = inspectPythonPublicSurface(api, { ...files, [artifact]: typedPython });
    expect(typedPy.operations[0]?.capabilities.stream.present).toBe(true);
    for (const returnType of ["Iterator", "AsyncIterator"] as const) {
      const broken = typedPython.replace(
        new RegExp(`^    def iterate\\(self, [^\\n]+\\) -> ${returnType}\\[str\\]:$`, "m"),
        `    def iterate(self, wrong: int) -> ${returnType}[int]:`,
      );
      expect(broken).not.toBe(typedPython);
      const manifest = inspectPythonPublicSurface(api, { ...files, [artifact]: broken });
      expect(manifest.operations[0]?.capabilities.stream.present).toBe(false);
      expect(comparePublicSurfaceManifest(api, manifest).mismatches).toContainEqual(expect.objectContaining({
        language: "python",
        operationRef: "listWidgets",
        code: "stream",
      }));
    }
  });

  it("expects per-operation Python stream helpers when a resource carries multiple streams", () => {
    const api = parseOpenApi("multiple-streams.json", multipleStreamsSpec());
    const files = generateSurfaces(api).files;
    const manifest = inspectPythonPublicSurface(api, files);
    const mismatches = comparePublicSurfaceManifest(api, manifest).mismatches;

    expect(manifest.operations).toHaveLength(2);
    expect(inspectTypeScriptPublicSurface(api, files).operations.map((operation) => operation.capabilities.stream.coordinates))
      .toEqual([
        ["client.widgetsEvents.createStream", "client.widgetsEvents.createIterate"],
        ["client.widgetsEvents.listStream", "client.widgetsEvents.listIterate"],
      ]);
    for (const operation of manifest.operations) {
      const method = operation.operationRef === "listWidgetEvents" ? "list" : "create";
      expect(operation.capabilities.stream).toEqual({
        present: false,
        coordinates: [
          `client.widgets_events.${method}_stream`,
          `client.widgets_events.${method}_iterate`,
          `asyncClient.widgets_events.${method}_stream`,
          `asyncClient.widgets_events.${method}_iterate`,
        ],
      });
      expect(mismatches).toContainEqual(expect.objectContaining({
        language: "python",
        operationRef: operation.operationRef,
        code: "stream",
      }));
    }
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
