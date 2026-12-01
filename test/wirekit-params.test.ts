import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { strictTypeErrors } from "../src/typecheck.js";
import { nativeCredentials, nativeCredentialsDeclaration, paramsObject, paramsObjectDeclaration } from "../src/wirekit/params.js";
import type { TsBinding } from "../src/emit/ts/calls.js";
import { bodyText } from "../src/wirekit/exchange.js";
import { ran } from "./helpers/judged-call.js";
import { kitRig } from "./helpers/kit-rig.js";

// Review finding F1.5: the params-object rule and the credential rule were written three times and disagreed on a
// clash (the kernel refused a name two locations supply; check's harness and the generated CLI and MCP code let the
// last one win). There is one text now (src/wirekit/params.ts); every path runs it. The harness is gone with the
// engine before PR 5's (DECISIONS 2026-11-25); check calls a kit through the kernel host, which runs the same rule.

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
  it("refuses a name two locations supply, with one message, in the kernel and the generated code", () => {
    expect(() => paramsObject(binding.args[0] as never, clash)).toThrow(refused);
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

  it("sends both values of a wire name the query and the body share, through check's TypeScript subject (Spotify ids)", async () => {
    const rig = await kitRig(JSON.stringify({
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
    }), { name: "params" });
    try {
      const [subject] = await rig.load(["ts"]);
      expect(subject!.loadFailure()).toBeUndefined();
      const result = ran(await subject!.invoke({
        callId: "spotify-ids",
        operationKey: "PUT /albums",
        input: { path: {}, query: { ids: "a1" }, headers: {}, cookies: {}, body: { ids: ["b1"] } },
        mode: "call",
        script: { steps: [{ match: { method: "PUT", path: "/albums" }, respond: [{ status: 200, body: { json: {} } }] }] },
      }));
      expect(result.records.map((row) => [row.exchange.request.query, bodyText(row.exchange.request)])).toEqual([["ids=a1", JSON.stringify({ ids: ["b1"] })]]);
    } finally {
      await rig.close();
    }
  }, 60_000);
});
