// G6-04 row 8 (design-pr6 5.6): the body of an API error is typed with the error schema the spec declares, in
// TypeScript, Python and Go, and decoded from the error response like a success body. Each language runs the
// generated kit against a real local server that answers 404 in the declared shape (plus a field the schema
// does not name), then 502 with an HTML page the schema cannot hold: the typed body reads the declared fields,
// the unknown field is kept, and the undecodable page stays available as received. TypeScript also compiles a
// caller that narrows with ApiError.isInstance and assigns the body to the schema's type without a cast.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { spawnPython } from "../src/python-floor.js";
import { goToolEnv } from "../src/wirekit/env.js";
import { writeGenerated } from "../src/write.js";
import { generateSurfaces, parseOpenApi } from "./helpers/compat.js";
import { runAsync } from "./helpers/run-async.js";

const ERROR_SCHEMA = {
  type: "object",
  required: ["error"],
  properties: { error: { type: "object", required: ["message"], properties: { message: { type: "string" }, code: { type: "string" } } } },
};
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Shelf", version: "1" },
  servers: [{ url: "https://shelf.example" }],
  components: {
    schemas: {
      Widget: { type: "object", required: ["id"], properties: { id: { type: "string" }, name: { type: "string" } } },
      ShelfError: ERROR_SCHEMA,
    },
  },
  paths: {
    "/widgets/{id}": {
      get: {
        operationId: "getWidget",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/Widget" } } } },
          "404": { description: "missing", content: { "application/json": { schema: { $ref: "#/components/schemas/ShelfError" } } } },
        },
      },
    },
  },
});
const NOT_FOUND = { error: { message: "no widget w_1", code: "widget_missing", hint: "list widgets first" } };
const GATEWAY_PAGE = "<html>bad gateway</html>";

async function errorServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if ((req.url ?? "").includes("w_1")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify(NOT_FOUND));
      } else {
        res.writeHead(502, { "content-type": "text/html" });
        res.end(GATEWAY_PAGE);
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((done) => server.close(() => done())) };
}

function kitDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-error-body-"));
  writeGenerated(dir, generateSurfaces(parseOpenApi("shelf.json", SPEC)).files);
  return dir;
}


describe("a declared error body is typed and decoded in every language", () => {
  it("TypeScript: ApiError.isInstance narrows to the declared schema; the body is the decoded response", async () => {
    const dir = kitDir();
    writeFileSync(join(dir, "probe.ts"), [
      'import { ApiError, NotFoundError, type ShelfError } from "./sdk/index.ts";',
      "export function probe(error: unknown): string | undefined {",
      "  if (NotFoundError.isInstance(error)) return error.body.error.message;",
      "  if (!ApiError.isInstance(error)) return undefined;",
      "  const body: ShelfError = error.body;",
      "  return body.error.message;",
      "}",
      "// A status class is still an ApiError class.",
      "export const taxonomy: typeof ApiError = NotFoundError;",
      "",
    ].join("\n"));
    writeFileSync(join(dir, "tsconfig.probe.json"), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", allowImportingTsExtensions: true, lib: ["ES2022", "DOM", "DOM.Iterable"], skipLibCheck: true },
      files: ["probe.ts"],
    }));
    const tsc = await runAsync(process.execPath, [resolve("node_modules/typescript/bin/tsc"), "-p", "tsconfig.probe.json", "--pretty", "false"], { cwd: dir, timeoutMs: 300_000 });
    expect(tsc.stdout, "the probe compiles without a cast").not.toMatch(/probe\.ts\(\d+,\d+\): error/);

    const server = await errorServer();
    try {
      const mod = (await import(pathToFileURL(join(dir, "sdk", "index.ts")).href)) as Record<string, unknown>;
      const Client = Object.entries(mod).find(([name, value]) => name.endsWith("Client") && typeof value === "function")![1] as new (options: Record<string, unknown>) => { widgets: { get: (id: string) => Promise<unknown> } };
      const ApiError = mod.ApiError as { isInstance(value: unknown): value is { body: unknown; status: number } };
      const client = new Client({ baseUrl: server.url, apiKey: "k-1", maxRetries: 0 });
      const missing = await client.widgets.get("w_1").catch((error: unknown) => error);
      expect(ApiError.isInstance(missing)).toBe(true);
      expect(missing).toBeInstanceOf(mod.ApiError as abstract new (...args: never[]) => unknown);
      expect(missing).toBeInstanceOf(mod.NotFoundError as abstract new (...args: never[]) => unknown);
      expect((missing as { body: unknown }).body).toEqual(NOT_FOUND);
      const gateway = await client.widgets.get("w_2").catch((error: unknown) => error);
      expect(ApiError.isInstance(gateway) && gateway.body).toBe(GATEWAY_PAGE);
    } finally {
      await server.close();
    }
  }, 120_000);

  it("Python: error.body is the declared model, decoded leniently; raw_body keeps the response", async () => {
    const dir = kitDir();
    const server = await errorServer();
    try {
      const script = [
        "import sys",
        "sys.path.insert(0, sys.argv[1])",
        "from shelf import ApiError, ShelfClient",
        "from shelf.types import ShelfErrorType as ShelfError",
        "client = ShelfClient(base_url=sys.argv[2], api_key='k-1', max_retries=0)",
        "try:",
        "    client.widgets.get('w_1')",
        "except ApiError as error:",
        "    assert isinstance(error.body, ShelfError), type(error.body)",
        "    assert error.body.error.message == 'no widget w_1', error.body",
        "    assert error.body.error.code == 'widget_missing', error.body",
        "    assert error.body.to_dict() == {'error': {'message': 'no widget w_1', 'code': 'widget_missing', 'hint': 'list widgets first'}}, error.body.to_dict()",
        "    assert error.raw_body == {'error': {'message': 'no widget w_1', 'code': 'widget_missing', 'hint': 'list widgets first'}}, error.raw_body",
        "else:",
        "    raise AssertionError('the 404 returned')",
        "try:",
        "    client.widgets.get('w_2')",
        "except ApiError as error:",
        `    assert error.raw_body == ${JSON.stringify(GATEWAY_PAGE)}, error.raw_body`,
        `    assert error.body == ${JSON.stringify(GATEWAY_PAGE)}, error.body`,
        "else:",
        "    raise AssertionError('the 502 returned')",
      ].join("\n");
      const child = spawnPython(["-c", script, join(dir, "src"), server.url], { env: { ...process.env } });
      let output = "";
      child.stdout?.on("data", (chunk) => (output += String(chunk)));
      child.stderr?.on("data", (chunk) => (output += String(chunk)));
      const status = await new Promise<number | null>((done) => child.on("close", done));
      expect(status, output).toBe(0);
    } finally {
      await server.close();
    }
  }, 120_000);

  const goEnv = goToolEnv({ GOTOOLCHAIN: "local", GOFLAGS: "-mod=mod", GOPROXY: "off", GOSUMDB: "off", GOWORK: "off", CGO_ENABLED: "0", ...(process.env.GOCACHE ? { GOCACHE: process.env.GOCACHE } : {}) });
  it.skipIf(spawnSync("go", ["version"], { env: goEnv }).status !== 0)("Go: errors.As fills the kit's *APIError, whose Body is the declared struct", async () => {
    const dir = kitDir();
    const go = join(dir, "go");
    const module = /^module\s+(\S+)/m.exec(readFileSync(join(go, "go.mod"), "utf8"))![1]!;
    const program = join(go, "cmd", "errorbody");
    mkdirSync(program, { recursive: true });
    writeFileSync(join(program, "main.go"), [
      "package main",
      "",
      "import (",
      '\t"context"',
      '\t"errors"',
      '\t"fmt"',
      '\t"os"',
      "",
      `\tsdk ${JSON.stringify(module)}`,
      ")",
      "",
      "func main() {",
      "\tclient := sdk.NewClient(sdk.WithBaseURL(os.Args[1]), sdk.WithAPIKey(\"k-1\"), sdk.WithMaxRetries(0))",
      "\t_, err := client.Widgets.Get(context.Background(), \"w_1\")",
      "\tvar apiErr *sdk.APIError",
      "\tif !errors.As(err, &apiErr) {",
      '\t\tfmt.Println("not an APIError:", err)',
      "\t\tos.Exit(1)",
      "\t}",
      "\tvar body sdk.ShelfError = apiErr.Body",
      '\tfmt.Printf("status=%d message=%s code=%s hint=%s\\n", apiErr.StatusCode, body.Error.Message, *body.Error.Code, body.Error.ExtraFields["hint"])',
      "\t_, err = client.Widgets.Get(context.Background(), \"w_2\")",
      "\tif !errors.As(err, &apiErr) {",
      '\t\tfmt.Println("not an APIError:", err)',
      "\t\tos.Exit(1)",
      "\t}",
      '\tfmt.Printf("status=%d raw=%s message=%q\\n", apiErr.StatusCode, apiErr.APIError.Body, apiErr.Body.Error.Message)',
      "}",
      "",
    ].join("\n"));
    const server = await errorServer();
    try {
      // Async: the server answers on this process's event loop.
      const result = await runAsync("go", ["run", "./cmd/errorbody", server.url], { cwd: go, env: goEnv, timeoutMs: 300_000 });
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
      expect(result.stdout).toContain('status=404 message=no widget w_1 code=widget_missing hint="list widgets first"');
      expect(result.stdout).toContain(`status=502 raw=${GATEWAY_PAGE} message=""`);
    } finally {
      await server.close();
    }
  }, 300_000);
});
