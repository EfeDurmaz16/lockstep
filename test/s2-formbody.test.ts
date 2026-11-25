import { createServer } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parseOpenApi, generateSurfaces } from "./helpers/compat.js";
import { clientClassName } from "../src/legacy-emit/plan.js";
import { operationsOf } from "../src/ir.js";
import { runHttp, type Step } from "../src/harness.js";
import { writeGenerated } from "../src/write.js";

// One x-www-form-urlencoded POST that exercises all three wire shapes at once:
// a scalar, an exploded array, and a nested object. Before S2 this operation was
// omitted ("form body has nested fields") and dropped from the client entirely.
const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Formy", version: "1" },
  servers: [{ url: "https://f.example" }],
  paths: {
    "/things": {
      post: {
        operationId: "createThing",
        requestBody: {
          required: true,
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                required: ["scalar"],
                properties: {
                  scalar: { type: "string" },
                  arr: { type: "array", items: { type: "string" } },
                  obj: { type: "object", properties: { k: { type: "string" } } },
                },
              },
            },
          },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
});

const MULTIPART_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Uploady", version: "1" },
  servers: [{ url: "https://u.example" }],
  paths: {
    "/files": {
      post: {
        operationId: "createFile",
        requestBody: {
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                properties: {
                  purpose: { type: "string" },
                  tags: { type: "array", items: { type: "string" } },
                  meta: { type: "object", properties: { k: { type: "string" } } },
                },
              },
            },
          },
        },
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
});

/** Strict tsc over the kit's sdk.ts, which re-exports the module tree, so the whole kit is written. */
function strictErrors(files: Record<string, string>): number {
  const dir = mkdtempSync(join(tmpdir(), "lockstep-s2-tsc-"));
  writeGenerated(dir, files);
  const program = ts.createProgram([join(dir, "sdk.ts")], {
    noEmit: true, strict: true, skipLibCheck: true, allowImportingTsExtensions: true,
    target: ts.ScriptTarget.ES2022, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  return ts.getPreEmitDiagnostics(program).length;
}

async function captureBody(
  spec: string,
  call: (client: Record<string, { create?: unknown }>) => Promise<unknown>,
): Promise<{ body: string; contentType: string }> {
  const ir = parseOpenApi("cap.json", spec);
  const dir = mkdtempSync(join(tmpdir(), "lockstep-s2-run-"));
  writeGenerated(dir, generateSurfaces(ir, { sanitizeIds: true }).files);
  const js = ts.transpileModule(readFileSync(join(dir, "sdk.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  writeFileSync(join(dir, "sdk.js"), js);
  let body = "";
  let contentType = "";
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => {
      body = Buffer.concat(chunks).toString("utf8");
      contentType = String(req.headers["content-type"] ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const mod = (await import(pathToFileURL(join(dir, "sdk.js")).href)) as Record<string, unknown>;
    const Client = mod[clientClassName(ir)] as new (o: { baseUrl: string }) => Record<string, { create?: unknown }>;
    await call(new Client({ baseUrl: `http://127.0.0.1:${port}` }));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  return { body, contentType };
}

describe("S2: form-body operations are emitted and marshaled", () => {
  it("emits the nested form operation that used to be omitted", () => {
    const ir = parseOpenApi("form.json", SPEC);
    expect(operationsOf(ir).map((op) => op.id)).toContain("createThing");
    expect(ir.omitted ?? []).toEqual([]);
  });

  it("strict-compiles the generated client for a nested form body", () => {
    // The marshaler is the runtime's (sdk/core/multipart.ts); the next test pins the bytes it sends.
    expect(strictErrors(generateSurfaces(parseOpenApi("form.json", SPEC), { sanitizeIds: true }).files)).toBe(0);
  });

  it("sends scalar, exploded array, and nested object as bracket-encoded form bytes", async () => {
    const { body, contentType } = await captureBody(SPEC, (client) =>
      (client.things as { create: (b: unknown) => Promise<unknown> }).create({ scalar: "hi", arr: ["a", "b"], obj: { k: "v" } }),
    );
    expect(contentType).toBe("application/x-www-form-urlencoded");
    // Brackets arrive percent-encoded on the wire; decode to the shape Stripe expects.
    expect(decodeURIComponent(body)).toBe("scalar=hi&arr=a&arr=b&obj[k]=v");
  }, 60000);

  it("marshals a multipart body's scalar, array, and object parts", async () => {
    const ir = parseOpenApi("mp.json", MULTIPART_SPEC);
    expect(operationsOf(ir).map((op) => op.id)).toContain("createFile");
    const { body, contentType } = await captureBody(MULTIPART_SPEC, (client) =>
      (client.files as { create: (b: unknown) => Promise<unknown> }).create({ purpose: "x", tags: ["a", "b"], meta: { k: "v" } }),
    );
    expect(contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(body).toContain('name="purpose"');
    expect(body.match(/name="tags"/g)?.length).toBe(2);
    expect(body).toContain('name="meta[k]"');
  }, 60000);

  it("makes the oracle send the same form bytes as the generated client (shared marshaler)", async () => {
    const ir = parseOpenApi("form.json", SPEC);
    let oracleBody = "";
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on("end", () => {
        oracleBody = Buffer.concat(chunks).toString("utf8");
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const steps: Step[] = [{ name: "create", operationId: "createThing", args: {}, body: { scalar: "hi", arr: ["a", "b"], obj: { k: "v" } } }];
    try {
      const out = await runHttp(ir, steps, `http://127.0.0.1:${port}`);
      expect(out[0]?.error).toBeUndefined();
      expect(decodeURIComponent(oracleBody)).toBe("scalar=hi&arr=a&arr=b&obj[k]=v");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
