/**
 * Review fixes: every pack declares the planner's names as they are (decision 0.3), so the planner must spell
 * identifiers and keep clear of the native runtimes' own client members. These specs crashed generate with exit 2
 * (InvalidTsName on `X-ChannelParam`, a CodegenCollision on a resource named `constants`).
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { planClient } from "../src/client/plan.js";
import { PY_RUNTIME_OWN_MEMBERS, TS_RUNTIME_CLIENT_MEMBERS } from "../src/client/targets/registry.js";
import { indexGraph } from "../src/graph/index.js";
import { graphOfView, legacyApi } from "../src/graph/legacy.js";
import { InvalidModelName } from "../src/emit/pack.js";
import { emitContextOf, packOf } from "../src/emit/registry.js";
import { inputsOf } from "../src/kit/inputs.js";

const ROOT = join(import.meta.dirname, "..");
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

const ODD = `openapi: 3.1.0
info: { title: Odd Names, version: "1" }
paths:
  /constants:
    get:
      operationId: listConstants
      tags: [constants]
      parameters:
        - { name: X-Channel, in: header, schema: { type: string, enum: [a, b] } }
        - { name: "service_ids[]", in: query, schema: { type: array, items: { type: string, enum: [x, y] } } }
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  "api-overview": { type: object, properties: { "ssh_key.fingerprints": { type: object, properties: { a: { type: string } } } } }
  /albums:
    put:
      operationId: saveAlbums
      tags: [albums]
      parameters: [{ name: ids, in: query, required: true, schema: { type: string } }]
      requestBody:
        content: { application/json: { schema: { type: object, properties: { ids: { type: array, items: { type: string } } } } } }
      responses: { "200": { description: OK } }
  /credentials:
    get:
      operationId: listCredentials
      tags: [credentials]
      responses: { "200": { description: OK, content: { application/json: { schema: { type: object } } } } }
`;

function load(spec: string) {
  const text = readFileSync(spec, "utf8");
  const inputs = inputsOf({}, { cwd: ROOT, project: null, specOverride: spec, specText: text });
  const graph = graphOfView(legacyApi(spec, { text }));
  return { inputs, graph, model: planClient(graph, inputs.client, inputs.lock) };
}

const specs = (): string[] => {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-names-"));
  const odd = join(dir, "odd.yaml");
  writeFileSync(odd, ODD);
  return [odd, join(ROOT, "runtime/vectors/specs/request.yaml"), join(ROOT, "runtime/vectors/specs/options.yaml")];
};

describe("planner names every pack can declare", () => {
  for (const spec of specs()) {
    test(`${spec.split("/").at(-1)}: type names are identifiers, root resources avoid runtime members, and all three packs emit`, () => {
      const { inputs, graph, model } = load(spec);
      for (const symbol of model.types.values()) {
        for (const target of ["ts", "python", "go"] as const) {
          const name = symbol.names[target]?.name;
          if (name) expect(name, `${target} ${symbol.id}`).toMatch(IDENTIFIER);
        }
      }
      // The accessor chain a client exposes is the operations' planned path (what bind checks).
      for (const contract of model.operations.values()) {
        const ts = contract.names.ts?.path[0];
        const py = contract.names.python?.path[0];
        if (ts && (contract.names.ts?.path.length ?? 0) > 1) expect(TS_RUNTIME_CLIENT_MEMBERS, `ts resource ${ts}`).not.toContain(ts);
        if (py && (contract.names.python?.path.length ?? 0) > 1) expect(PY_RUNTIME_OWN_MEMBERS, `python resource ${py}`).not.toContain(py);
      }
      const index = indexGraph(graph);
      for (const target of ["ts", "python", "go"] as const) {
        const ctx = emitContextOf(model, graph, index, inputs, target);
        expect(() => packOf(target)!.emit(ctx), target).not.toThrow();
      }
    });
  }

  test("a wire name in the query and the body takes two TypeScript names in the one params object (Spotify `ids`)", () => {
    const [odd] = specs();
    const { model } = load(odd!);
    const save = [...model.operations.values()].find((contract) => contract.route.path === "/albums")!;
    const names = save.fields.filter((field) => field.wire === "ids").map((field) => field.symbols.ts?.name);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  test("a flat deprecated alias whose parent resource has no node is left out by every pack (Spotify, review F2.9)", () => {
    // Spotify's /browse/categories/{id}/playlists plans browse.categories.playlists.list with the flat alias
    // browseCategories.listPlaylists, and no resource node is named browseCategories. generate used to fail with
    // "alias browseCategories.listPlaylists has no resource node" before any kit was written.
    const dir = mkdtempSync(join(tmpdir(), "lockstep-browse-"));
    const spec = join(dir, "browse.yaml");
    const ok = '{ "200": { description: OK, content: { application/json: { schema: { type: object, properties: { id: { type: string } } } } } } }';
    writeFileSync(spec, `openapi: 3.0.3
info: { title: Browse, version: "1" }
paths:
  /browse/categories:
    get: { operationId: get-categories, tags: [Categories], responses: ${ok} }
  /browse/categories/{category_id}:
    get: { operationId: get-a-category, tags: [Categories], parameters: [{ name: category_id, in: path, required: true, schema: { type: string } }], responses: ${ok} }
  /browse/categories/{category_id}/playlists:
    get: { operationId: get-a-categories-playlists, tags: [Playlists, Categories], parameters: [{ name: category_id, in: path, required: true, schema: { type: string } }], responses: ${ok} }
  /browse/featured-playlists:
    get: { operationId: get-featured-playlists, tags: [Playlists], responses: ${ok} }
  /browse/new-releases:
    get: { operationId: get-new-releases, tags: [Albums], responses: ${ok} }
`);
    const { inputs, graph, model } = load(spec);
    const nodes = new Set<string>();
    const visit = (node: typeof model.resources): void => {
      nodes.add(node.path.join("."));
      node.children.forEach(visit);
    };
    visit(model.resources);
    const orphans = [...model.operations.values()].flatMap((contract) => contract.names.ts?.aliases ?? []).filter((alias) => !nodes.has(alias.slice(0, -1).join(".")));
    expect(orphans.map((alias) => alias.join("."))).toContain("browseCategories.listPlaylists");
    const index = indexGraph(graph);
    for (const target of ["ts", "python", "go"] as const) {
      expect(() => packOf(target)!.emit(emitContextOf(model, graph, index, inputs, target)), target).not.toThrow();
    }
  });

  test("a pack refuses a name it cannot declare with the one diagnosed error, never a repair", () => {
    const error = new InvalidModelName("go", "X-Bad", "type t");
    expect(error.message).toBe('go pack: the model names type t "X-Bad", which is not a Go identifier');
  });
});
