import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { callTsBinding, tsBindingSource } from "../src/harness.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { nativeCredentials, nativeCredentialsDeclaration, paramsObject, paramsObjectDeclaration } from "../src/wirekit/params.js";
import type { TsBinding } from "../src/emit/ts/calls.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { manifestOps, recorder, tsKit } from "./helpers/kit-wire.js";

// Review finding F1.5: the params-object rule and the credential rule were written three times and disagreed on a
// clash (the kernel refused a name two locations supply; check's harness and the generated CLI and MCP code let the
// last one win). There is one text now (src/wirekit/params.ts); every path runs it.

const binding: TsBinding = { kind: "ts", path: ["items", "save"], args: [{ slot: "params", fields: [], body: { mode: "fields" } }] };
const clash = { query: { ids: "a" }, body: { ids: ["b"] } };
const refused = "params field ids is given by both query and body";

/** The generated declaration, strict-compiled and then run, as a kit's CLI or MCP file runs it. */
function generatedRule<T>(declaration: string, name: string): T {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-params-"));
  writeFileSync(join(dir, "rule.ts"), `${declaration}\nexport { ${name} };\n`);
  expect(strictTypeErrors(dir, ["rule.ts"])).toEqual([]);
  const js = ts.transpileModule(`${declaration}\nreturn ${name};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(js)() as T;
}

describe("one params rule on every path", () => {
  it("refuses a name two locations supply, with one message, in the kernel, the harness and the generated code", () => {
    expect(() => paramsObject(binding.args[0] as never, clash)).toThrow(refused);
    expect(() => tsBindingSource(binding, { args: {}, ...clash })).toThrow(refused);
    const generated = generatedRule<typeof paramsObject>(paramsObjectDeclaration(), "paramsObject");
    let caught: unknown;
    try {
      generated(binding.args[0] as never, clash);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "ArgShapeError", message: refused });
  });

  it("renames a wire name per location when the binding says where, so both values travel", () => {
    const slot = { fields: [{ wire: "ids", name: "ids_2", in: "query" as const }], body: { mode: "fields" as const } };
    expect(paramsObject(slot, clash)).toEqual({ ids_2: "a", ids: ["b"] });
    expect(generatedRule<typeof paramsObject>(paramsObjectDeclaration(), "paramsObject")(slot, clash)).toEqual({ ids_2: "a", ids: ["b"] });
  });

  it("maps one credential the same way in the kernel and the generated code", () => {
    const input = { token: "t", schemes: { partner: "p" }, basic: { username: "u", password: "" }, headers: { "x-a": "1" } };
    const expected = { apiKey: "t", credentials: { partner: "p" }, username: "u", password: "", defaultHeaders: { "x-a": "1" } };
    expect(nativeCredentials(input)).toEqual(expected);
    expect(generatedRule<typeof nativeCredentials>(nativeCredentialsDeclaration(), "nativeCredentials")(input)).toEqual(expected);
  });

  it("sends both values of a wire name the query and the body share, through check's harness (Spotify ids)", async () => {
    const files = generateSurfaces(parseOpenApi("albums", JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Albums", version: "1" },
      paths: {
        "/albums": {
          put: {
            operationId: "saveAlbums",
            parameters: [{ name: "ids", in: "query", required: true, schema: { type: "string" } }],
            requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "string" } } } } } } },
            responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
          },
        },
      },
    }))).files;
    const save = manifestOps(files).find((op) => op.key === "PUT /albums")!;
    const server = await recorder(() => ({ type: "application/json", body: "{}" }));
    try {
      const Client = await tsKit(files);
      const client = new Client({ baseUrl: server.url, maxRetries: 0 });
      await callTsBinding(client as unknown as Record<string, unknown>, save.ts as TsBinding, { args: {}, query: { ids: "a1" }, body: { ids: ["b1"] } });
      expect(server.seen.map((row) => [row.query, row.body])).toEqual([["ids=a1", JSON.stringify({ ids: ["b1"] })]]);
    } finally {
      await server.close();
    }
  }, 60_000);
});
