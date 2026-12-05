// How the contract CLI reads a typed path argument (design-pr7 5.5). The command table types each input in the kit
// table (agent/table/*.json); the runtime parses the argument against that type before any request. The cases run
// the kit's own bin against the reference server (a real socket) or under --dry-run.
//
// Ported at stage x1-switch-cut from the legacy cli.ts cases. Two assertions were deleted with their replacement:
// - the dispatch line `"things get": (client, input) => ...` of the legacy cli.ts: the contract CLI has no dispatch
//   table; "leaves a string path param alone" now sends the text as given.
// - kitCalls(ir) seeds: the kit's examples (examples/catalog.yaml and cli-surface.json `examples`) replaced them.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { startReferenceServer } from "../src/serve.js";
import { writeGenerated } from "../src/write.js";
import { cliSurface, commandAt } from "./helpers/cli-surface.js";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { errorDoc, writeContractKit, type ContractKit } from "./fixtures/kit-cli/kit.js";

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

const unionSpec = JSON.stringify({
  openapi: "3.1.0",
  info: { title: "Union", version: "1.0.0" },
  servers: [{ url: "https://union.example" }],
  paths: {
    "/things/{id}": {
      get: {
        operationId: "getThing",
        parameters: [{ in: "path", name: "id", required: true, schema: { oneOf: [{ type: "integer" }, { type: "number" }] } }],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
});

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

interface TableInput {
  id: string;
  type: { scalar?: { k: string }; ref?: string };
}

/** The type the kit table gives the path input `wire` of its one operation; the runtime parses the argument with it. */
function pathType(text: string, wire = "id"): TableInput["type"] | undefined {
  const files = viewKit(specView("coerce.json", text)).files;
  const table = Object.entries(files).find(([path]) => path.startsWith("agent/table/") && path !== "agent/table/index.json")?.[1];
  const rows = (JSON.parse(table ?? "{}") as { operations?: Array<{ inputs: TableInput[] }> }).operations ?? [];
  return rows[0]?.inputs.find((input) => input.id === `path:${wire}`)?.type;
}

const specDir = mkdtempSync(join(tmpdir(), "lockstep-cli-coercion-specs-"));
const kits = new Map<string, ContractKit>();

/** The contract kit of a spec text, generated once per name as `lockstep generate` writes it. */
function kitOf(name: string, text: string): ContractKit {
  const held = kits.get(name);
  if (held) return held;
  const file = join(specDir, name);
  writeFileSync(file, text);
  const kit = writeContractKit(file);
  kits.set(name, kit);
  return kit;
}

afterAll(() => {
  for (const kit of kits.values()) kit.cleanup();
  rmSync(specDir, { recursive: true, force: true });
});

/** Runs the kit's CLI with pipes (not a terminal) against `baseUrl`. */
function runKit(kit: ContractKit, args: readonly string[], baseUrl = "http://127.0.0.1:9"): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const home = mkdtempSync(join(tmpdir(), "lockstep-cli-coercion-home-"));
    const child = spawn(process.execPath, [kit.bin, ...args], {
      env: { PATH: process.env.PATH ?? "", HOME: home, [kit.identity.baseUrlEnv]: baseUrl, [kit.identity.credentialEnv]: "sk_test_coerce_0001" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("error", fail);
    child.on("close", (status) => {
      rmSync(home, { recursive: true, force: true });
      done({ status, stdout, stderr });
    });
  });
}

/** The words of a shell line the kit documents: plain words and single-quoted words. */
function shellWords(line: string): string[] {
  return [...line.matchAll(/'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? "");
}

/** Runs the kit's first documented CLI example (cli-surface.json `examples`) against the reference server of `text`. */
async function runExample(name: string, text: string) {
  const kit = kitOf(name, text);
  const surface = JSON.parse(readFileSync(join(kit.dir, "cli-surface.json"), "utf8")) as { commands: Array<{ examples?: string[] }> };
  const example = surface.commands[0]?.examples?.[0];
  if (!example) throw new Error(`${name}: the kit documents no CLI example`);
  const server = await startReferenceServer(specView(name, text));
  try {
    return { example, ...(await runKit(kit, [...shellWords(example).slice(1), "--json"], server.url)) };
  } finally {
    await server.close();
  }
}

/** The URL a --dry-run --json plan would send. */
function plannedUrl(stdout: string): string {
  return (JSON.parse(stdout) as { url: string }).url;
}

/** The strict-mode errors of the kit file `root`, with the kit written to a temp directory. */
function strictErrors(files: Record<string, string>, root: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-example-strict-"));
  writeGenerated(dir, files);
  const program = ts.createProgram([join(dir, root)], {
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
  const errors = ts.getPreEmitDiagnostics(program).map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
  rmSync(dir, { recursive: true, force: true });
  return errors;
}

describe("generated CLI argument types", () => {
  it("types a numeric path param, so the runtime parses it before any request", () => {
    expect(pathType(specWith("integer"))).toEqual({ scalar: { k: "integer" } });
    expect(pathType(specWith("number"))).toEqual({ scalar: { k: "number" } });
  });

  it("types a boolean path param", () => {
    expect(pathType(specWith("boolean"))).toEqual({ scalar: { k: "boolean" } });
  });

  it("leaves a string path param alone", async () => {
    expect(pathType(specWith("string"))).toEqual({ scalar: { k: "string" } });
    expect(commandAt(cliSurface(viewKit(specView("string.json", specWith("string"))).files), "things get")?.positionals).toEqual([{ field: "path:id", name: "id" }]);
    const run = await runKit(kitOf("string.json", specWith("string")), ["things", "get", "1.50", "--dry-run", "--json"]);
    expect(run.status, run.stderr).toBe(0);
    expect(plannedUrl(run.stdout)).toMatch(/\/things\/1\.50$/);
  });
});

describe("CLI argument edge cases", () => {
  it("treats a path flag with no value as missing, not as true", async () => {
    const run = await runKit(kitOf("boolean.json", specWith("boolean")), ["things", "get", "--id", "--dry-run"]);
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("--id needs a value");
  });

  it("parses a path param whose type is a union of one scalar kind", async () => {
    expect(pathType(unionSpec)).toEqual({ ref: expect.stringContaining("param.path.id") });
    const run = await runKit(kitOf("union.json", unionSpec), ["things", "get", "1.5", "--dry-run", "--json"]);
    expect(run.status, run.stderr).toBe(0);
    expect(plannedUrl(run.stdout)).toMatch(/\/things\/1\.5$/);
  });

  it("seeds a mixed nested path with a value per parameter type", () => {
    const files = viewKit(specView("nested.json", nestedSpec())).files;
    // The string parent must not receive the numeric identity seed.
    expect(files["examples/ts/orgs.ts"]).toMatch(/client\.orgs\.getItem\("[^"]+", 1\)/);
    expect(commandAt(cliSurface(files), "orgs get-item")?.examples?.[0]).toMatch(/orgs get-item '[^']+' 1$/);
  });

  // The README quickstart is a line of the tested program examples/ts/orgs.ts (its `example:` tag); the program is
  // what compiles.
  it("strict-compiles the documented TypeScript example for a mixed nested path", () => {
    const files = viewKit(specView("nested.json", nestedSpec()), { specText: nestedSpec() }).files;
    expect(files["README.md"]).toContain('client.orgs.getItem("example org slug", 1)');
    expect(strictErrors(files, "examples/ts/orgs.ts")).toEqual([]);
  });
});

describe("kit examples match the declared parameter type", () => {
  it("seeds a boolean path param as a boolean", () => {
    const files = viewKit(specView("flagged.json", booleanSpec)).files;
    expect(files["examples/ts/things.ts"]).toContain("client.things.get(true)");
    expect(commandAt(cliSurface(files), "things get")?.examples).toEqual(["flagged things get true"]);
  });

  // The reference server is the stand-in. It holds no record under the kit's example id, so an example that names
  // one is answered 404; a value of the wrong type would be answered 400 before any lookup.
  // "Resolves" therefore reads: the CLI took the value, and the server read it as the declared type.
  it("resolves a boolean example on the reference server", async () => {
    const run = await runExample("flagged.json", booleanSpec);
    expect(run.status, run.stderr).toBe(1);
    expect(errorDoc(run.stderr)).toMatchObject({ status: 404, reason: "not_found", sent: "yes" });
  });

  it("resolves a homogeneous numeric union example on the reference server", async () => {
    const run = await runExample("union.json", unionSpec);
    // The CLI sends the number. The stand-in then holds the spec to its word: a whole number is both an
    // integer and a number, so it matches two branches of the oneOf and not exactly one.
    expect(run.status, run.stderr).toBe(1);
    expect(errorDoc(run.stderr)).toMatchObject({ status: 400, sent: "yes" });
    expect(errorDoc(run.stderr)?.error).toMatch(/path parameter "id" breaks its schema: oneOf/);
  });

  it("uses the path identity name when parameters are declared out of order", async () => {
    const run = await runExample("nested-reversed.json", nestedSpec(true));
    expect(run.status, run.stderr).toBe(1);
    expect(errorDoc(run.stderr)).toMatchObject({ status: 404, reason: "not_found" });
    // The integer went into {id} and the slug into {orgSlug}, whatever order the spec declares them in.
    const planned = await runKit(kitOf("nested-reversed.json", nestedSpec(true)), [...shellWords(run.example).slice(1), "--dry-run", "--json"]);
    expect(planned.status, planned.stderr).toBe(0);
    expect(plannedUrl(planned.stdout)).toMatch(/\/orgs\/[^/]+\/items\/1$/);
  });
});

describe("integer CLI parsing", () => {
  it("rejects a fractional integer before any request", async () => {
    const run = await runKit(kitOf("integer.json", specWith("integer")), ["things", "get", "--id", "1.5", "--json"]);
    expect(run.status).toBe(2);
    expect(errorDoc(run.stderr)).toMatchObject({ cause: "usage", sent: "none", exit_code: 2 });
    expect(errorDoc(run.stderr)?.error).toBe('<id> should be an integer, got "1.5". Nothing was sent.');
  });

  it("rejects a whitespace integer before any request", async () => {
    const run = await runKit(kitOf("integer.json", specWith("integer")), ["things", "get", "--id", " ", "--json"]);
    expect(run.status).toBe(2);
    expect(errorDoc(run.stderr)).toMatchObject({ cause: "usage", sent: "none" });
    expect(errorDoc(run.stderr)?.error).toMatch(/^<id> should be an integer/);
  });

  it("accepts a fractional number", async () => {
    const run = await runKit(kitOf("number.json", specWith("number")), ["things", "get", "1.5", "--dry-run", "--json"]);
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ method: "GET", url: expect.stringMatching(/\/things\/1\.5$/) });
  });
});
