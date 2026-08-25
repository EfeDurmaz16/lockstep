import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { clientClassName, generateSurfaces } from "../src/generate.js";
import { parseOpenApi } from "../src/parse.js";
import { writeGenerated } from "../src/write.js";

interface Recorded {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
}

async function recordingServer(
  respond: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ url: string; hits: Recorded[]; close: () => Promise<void> }> {
  const hits: Recorded[] = [];
  const server = createServer((req, res) => {
    hits.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    respond(req, res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    url: `http://127.0.0.1:${address.port}`,
    hits,
    close: () => new Promise((ok) => server.close(() => ok())),
  };
}

// Generate + transpile the TS SDK for a spec and hand back a live client factory.
function buildClient(name: string, spec: object): { make: (baseUrl: string) => any; dir: string } {
  const ir = parseOpenApi(name, JSON.stringify(spec));
  const dir = mkdtempSync(join(tmpdir(), `lockstep-${name}-`));
  writeGenerated(dir, generateSurfaces(ir).files);
  const source = readFileSync(join(dir, "sdk.ts"), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    fileName: "sdk.ts",
  }).outputText;
  const jsFile = join(dir, ".sdk.mjs");
  writeFileSync(jsFile, js);
  const className = clientClassName(ir);
  return {
    dir,
    make: async (baseUrl: string) => {
      const mod = await import(pathToFileURL(jsFile).href);
      return new mod[className]({ baseUrl });
    },
  } as { make: (baseUrl: string) => any; dir: string };
}

const traversalSpec = {
  openapi: "3.0.0",
  info: { title: "Trav API", version: "1" },
  paths: {
    "/things/{id}": {
      get: {
        operationId: "getThing",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
    "/secret": {
      get: {
        operationId: "getSecret",
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
};

describe("faz3 bug 1: path parameters keep encoded slashes (no traversal)", () => {
  it("does not let a slash in a path param escape its segment", async () => {
    const { make } = buildClient("trav", traversalSpec);
    const server = await recordingServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    try {
      const client = await make(server.url);
      // A value that, if the slash is un-escaped, resolves to a different endpoint.
      await client.things.get("x/../../secret");
      const path = server.hits[0]?.url ?? "";
      // The request must stay under /things/, never collapse to /secret.
      expect(path).not.toBe("/secret");
      expect(path.startsWith("/things/")).toBe(true);
      // The slash must survive as an encoded octet, not a literal separator.
      expect(path).toContain("%2F");
    } finally {
      await server.close();
    }
  });
});
