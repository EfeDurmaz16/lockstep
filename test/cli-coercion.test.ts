import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { kitCalls } from "../src/legacy-emit/docs.js";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";
import { readCliSpec } from "../src/cli-kit/emit.js";
import { cliProcessEnv } from "../src/cli-kit/model.js";

function specWith(kind: string): string {
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Coerce", version: "1.0.0" },
    servers: [{ url: "https://coerce.example" }],
    paths: {
      "/things/{id}": {
        get: {
          operationId: "getThing",
          parameters: [{ in: "path", name: "id", required: true, schema: { type: kind } }],
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { type: "object", properties: { id: { type: kind } } } } },
            },
          },
        },
      },
    },
  });
}

function cli(kind: string): string {
  return generateSurfaces(parseOpenApi(`${kind}.json`, specWith(kind))).files["cli.ts"] ?? "";
}

/** The type the command table gives the `id` path argument; the runtime parses it before any SDK call. */
function idType(source: string): string | undefined {
  return readCliSpec(source)?.commands[0]?.options.find((option) => option.wire === "id" && option.in === "path")?.type;
}

function writeCli(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-cli-coercion-"));
  writeGenerated(dir, files);
  for (const name of ["sdk.ts", "cli.ts"] as const) {
    const js = ts.transpileModule(readFileSync(join(dir, name), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      fileName: name,
    }).outputText;
    writeFileSync(join(dir, name.replace(".ts", ".js")), js);
  }
  return dir;
}

function runCli(
  dir: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(dir, "cli.js"), ...args], {
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", fail);
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

async function runKitCli(specName: string, spec: string, value?: string, argv?: string[]) {
  const ir = parseOpenApi(specName, spec);
  const files = generateSurfaces(ir).files;
  const call = kitCalls(ir)[0];
  if (!call) throw new Error("expected a generated kit call");
  const dir = writeCli(files);
  const server = await startReferenceServer(ir);
  try {
    const args = argv ?? (value === undefined
      ? call.cliArgs
      : [call.cliArgs[0] ?? "", call.cliArgs[1] ?? "", `--${ir.resources[0]?.operations[0]?.pathParams.at(-1)?.name ?? "id"}`, value, "--json"]);
    return await runCli(dir, args, cliProcessEnv(files, server.url));
  } finally {
    await server.close();
  }
}

function nestedSpec(reverseParameters = false): string {
  const parameters = [
    { in: "path", name: "orgSlug", required: true, schema: { type: "string" } },
    { in: "path", name: "id", required: true, schema: { type: "integer" } },
  ];
  return JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Nested", version: "1.0.0" },
    servers: [{ url: "https://nested.example" }],
    paths: {
      "/orgs/{orgSlug}/items/{id}": {
        get: {
          operationId: "getItem",
          parameters: reverseParameters ? [...parameters].reverse() : parameters,
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } },
            },
          },
        },
      },
    },
  });
}

function strictErrors(files: Record<string, string>, source: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-readme-strict-"));
  writeGenerated(dir, files);
  const example = join(dir, "example.ts");
  writeFileSync(example, source);
  const program = ts.createProgram([join(dir, "sdk.ts"), example], {
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    typeRoots: [resolve("node_modules/@types")],
    types: ["node"],
  });
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
}

describe("generated CLI argument types", () => {
  it("parses a numeric path param before calling the SDK", () => {
    expect(idType(cli("integer"))).toBe("integer");
    expect(idType(cli("number"))).toBe("number");
  });

  it("parses a boolean path param before calling the SDK", () => {
    expect(idType(cli("boolean"))).toBe("boolean");
  });

  it("leaves a string path param alone", () => {
    const source = cli("string");
    expect(idType(source)).toBe("string");
    expect(source).toContain('"things get": (client, input) => client["things"]["get"](input.path[0] as never, input.opts)');
  });
});

describe("CLI argument edge cases", () => {
  it("treats a boolean flag with no value as missing, not as true", async () => {
    const result = await runKitCli("boolean.json", specWith("boolean"), undefined, ["things", "get", "--id", "--dry-run"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--id needs a value");
  });

  it("parses a path param whose type is a union of one scalar kind", () => {
    const spec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Union", version: "1.0.0" },
      servers: [{ url: "https://union.example" }],
      paths: {
        "/things/{id}": {
          get: {
            operationId: "getThing",
            parameters: [
              { in: "path", name: "id", required: true, schema: { oneOf: [{ type: "integer" }, { type: "number" }] } },
            ],
            responses: {
              "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } },
            },
          },
        },
      },
    });
    const files = generateSurfaces(parseOpenApi("union.json", spec)).files;
    expect(idType(files["cli.ts"] ?? "")).toBe("number");
  });

  it("seeds a mixed nested path with a value per parameter type", () => {
    const calls = kitCalls(parseOpenApi("nested.json", nestedSpec()));
    const call = calls.find((row) => row.pathCount === 2);
    // The string parent must not receive the numeric identity seed.
    expect(call?.tsExpr).toMatch(/\("[^"]+", 1\)$/);
  });

  it("strict-compiles the generated README call for a mixed nested path", () => {
    const files = generateSurfaces(parseOpenApi("nested.json", nestedSpec())).files;
    const readme = files["README.md"] ?? "";
    const source = /```ts\n([\s\S]*?)```/.exec(readme)?.[1];
    expect(source).toBeTruthy();
    expect(strictErrors(files, source ?? "")).toEqual([]);
  });
});

describe("kit seeds match the declared parameter type", () => {
  const booleanSpec = JSON.stringify({
    openapi: "3.1.0",
    info: { title: "Flagged", version: "1.0.0" },
    servers: [{ url: "https://flagged.example" }],
    paths: {
      "/things/{draft}": {
        get: {
          operationId: "getThing",
          parameters: [{ in: "path", name: "draft", required: true, schema: { type: "boolean" } }],
          responses: {
            "200": {
              description: "ok",
              content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" } } } } },
            },
          },
        },
      },
    },
  });

  it("seeds a boolean path param as a boolean", () => {
    const call = kitCalls(parseOpenApi("flagged.json", booleanSpec))[0];
    expect(call?.tsExpr).toContain("(true)");
    expect(call?.cliArgs).toContain("true");
  });

  // The reference server is the stand-in. It holds no record under the kit's example id, so a kit call
  // that names one is answered 404; a value of the wrong type would be answered 400 before any lookup.
  // "Resolves" therefore reads: the CLI took the value, and the server read it as the declared type.
  const answer = (result: { stderr: string }) => JSON.parse(result.stderr) as { status: number; reason: string; error: string };

  it("resolves a boolean kit call on the reference server", async () => {
    const result = await runKitCli("flagged.json", booleanSpec);
    expect(result.status, result.stderr).toBe(1);
    expect(answer(result)).toMatchObject({ status: 404, reason: "not_found" });
    expect(answer(result).error).toContain("GET /things/{draft}");
  });

  it("resolves a homogeneous numeric union kit call on the reference server", async () => {
    const unionSpec = JSON.stringify({
      openapi: "3.1.0",
      info: { title: "Union", version: "1.0.0" },
      servers: [{ url: "https://union.example" }],
      paths: {
        "/things/{id}": {
          get: {
            operationId: "getThing",
            parameters: [
              { in: "path", name: "id", required: true, schema: { oneOf: [{ type: "integer" }, { type: "number" }] } },
            ],
            responses: {
              "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } },
            },
          },
        },
      },
    });
    const result = await runKitCli("union.json", unionSpec);
    // The CLI sends the number. The stand-in then holds the spec to its word: a whole number is both an
    // integer and a number, so it matches two branches of the oneOf and not exactly one.
    expect(result.status, result.stderr).toBe(1);
    expect(answer(result)).toMatchObject({ status: 400, reason: "bad_request" });
    expect(answer(result).error).toMatch(/path parameter "id" breaks its schema: oneOf/);
  });

  it("uses the path identity name when parameters are declared out of order", async () => {
    const result = await runKitCli("nested-reversed.json", nestedSpec(true));
    expect(result.status, result.stderr).toBe(1);
    expect(answer(result)).toMatchObject({ status: 404, reason: "not_found" });
    // The integer went into {id} and the slug into {orgSlug}, whatever order the spec declares them in.
    expect(answer(result).error).toContain("no items with id 1");
  });
});

describe("integer CLI parsing", () => {
  it("rejects a fractional integer", async () => {
    const result = await runKitCli("integer.json", specWith("integer"), "1.5");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--id must be an integer");
  });

  it("rejects a whitespace integer", async () => {
    const result = await runKitCli("integer.json", specWith("integer"), " ");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--id must be an integer");
  });

  it("accepts a fractional number", async () => {
    const result = await runKitCli("number.json", specWith("number"), undefined, ["things", "get", "1.5", "--dry-run", "--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ method: "GET", url: expect.stringMatching(/\/things\/1\.5$/) });
    expect(idType(cli("number"))).toBe("number");
  });
});
