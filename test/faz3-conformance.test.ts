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
function buildClient(name: string, spec: object): { make: (baseUrl: string, token?: string) => any; dir: string } {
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
    make: async (baseUrl: string, token?: string) => {
      const mod = await import(pathToFileURL(jsFile).href);
      return new mod[className]({ baseUrl, token });
    },
  } as { make: (baseUrl: string, token?: string) => any; dir: string };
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

const cursorSpec = {
  openapi: "3.0.0",
  info: { title: "Cursor API", version: "1" },
  paths: {
    "/things": {
      get: {
        operationId: "listThings",
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer" } },
          { name: "since", in: "query", schema: { type: "integer" } },
          { name: "until", in: "query", schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    things: { type: "array", items: { type: "object", properties: { id: { type: "integer" } } } },
                    pagination: { type: "object", properties: { next: { type: "integer", nullable: true } } },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

describe("faz3 bug 2: paginator drives the declared continuation param, not a phantom cursor", () => {
  it("walks via the spec's declared param and terminates", async () => {
    const { make } = buildClient("cursor", cursorSpec);
    // Server pages by `until` (a timestamp). `cursor` is not a declared param and is ignored.
    // A response cap guards against the pre-fix infinite loop so the test can never hang.
    const server = await recordingServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const until = u.searchParams.get("until");
      let items: number[];
      let next: number | null;
      if (until === null) {
        items = [5, 4];
        next = 4;
      } else if (until === "4") {
        items = [3, 2];
        next = 2;
      } else if (until === "2") {
        items = [1];
        next = null;
      } else {
        items = [];
        next = null;
      }
      // Hard cap: after 10 requests force termination regardless (pre-fix loop guard).
      if (server.hits.length > 10) {
        items = [];
        next = null;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ things: items.map((id) => ({ id })), pagination: { next } }));
    });
    try {
      const client = await make(server.url);
      const ids: number[] = [];
      for await (const row of client.things.paginate({ limit: 2 })) ids.push(row.id);
      // No request may carry a fictional cursor query param.
      for (const hit of server.hits) expect(hit.url).not.toContain("cursor=");
      // The walk terminates and yields every row exactly once.
      expect(ids).toEqual([5, 4, 3, 2, 1]);
      expect(server.hits.length).toBeLessThanOrEqual(4);
    } finally {
      await server.close();
    }
  });
});

// Typecheck the generated CLI together with its SDK; return TS2345 (argument type) messages.
function enumArgErrors(dir: string): string[] {
  const program = ts.createProgram({
    rootNames: [join(dir, "cli.ts")],
    options: {
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowImportingTsExtensions: true,
      noEmit: true,
      strict: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
    },
  });
  return ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.code === 2345)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

const enumPathSpec = {
  openapi: "3.0.0",
  info: { title: "Policy API", version: "1" },
  paths: {
    "/policies/{kind}": {
      delete: {
        operationId: "deletePolicy",
        parameters: [
          { name: "kind", in: "path", required: true, schema: { type: "string", enum: ["project-grant", "connex-grant"] } },
        ],
        responses: { "200": { description: "ok", content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
};

describe("faz3 bug 8: CLI validates an enum-typed path param instead of passing a raw string", () => {
  it("compiles the generated CLI against the enum-literal SDK param", () => {
    const { dir } = buildClient("policy", enumPathSpec);
    expect(enumArgErrors(dir)).toEqual([]);
  });
});

const querySpec = {
  openapi: "3.0.0",
  info: { title: "Q API", version: "1" },
  paths: {
    "/search": {
      get: {
        operationId: "search",
        parameters: [
          { name: "ids", in: "query", schema: { type: "array", items: { type: "string" } } },
          { name: "redirect", in: "query", schema: { type: "string", nullable: true } },
        ],
        responses: {
          "200": { description: "ok", content: { "application/json": { schema: { type: "array", items: { type: "object" } } } } },
        },
      },
    },
  },
};

describe("faz3 bug 7: array query params explode and null is omitted", () => {
  it("repeats the key per array item and drops a null value", async () => {
    const { make } = buildClient("q", querySpec);
    const server = await recordingServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("[]");
    });
    try {
      const client = await make(server.url);
      await client.search.list({ ids: ["p1", "p2"], redirect: null });
      const url = server.hits[0]?.url ?? "";
      const qs = new URL(url, "http://127.0.0.1").searchParams;
      // Array explodes to repeated keys (OpenAPI form/explode default), not a comma join.
      expect(qs.getAll("ids")).toEqual(["p1", "p2"]);
      expect(url).not.toContain("%2C"); // no comma-joined value
      // A null value is omitted, never serialized as the literal string "null".
      expect(url).not.toContain("redirect=null");
      expect(qs.has("redirect")).toBe(false);
    } finally {
      await server.close();
    }
  });
});

describe("faz3 bug 9: a spec with no declared auth sends no Authorization header", () => {
  it("keeps the README's 'no auth' claim honest on the wire", async () => {
    // traversalSpec declares no securityScheme; README/CLI/MCP already treat it as tokenless.
    const { make, dir } = buildClient("noauth", traversalSpec);
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("does not declare authentication");
    const server = await recordingServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    try {
      const client = await make(server.url, "secret-token");
      await client.things.get("x");
      // The client must not invent a Bearer credential the spec never declared.
      expect(server.hits[0]?.headers.authorization).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});

describe("faz3 bug 6: 401 and 403 are distinct error classes", () => {
  it("maps 403 to a permission error and 401 to an authentication error", async () => {
    const { make } = buildClient("things6", traversalSpec);
    const server = await recordingServer((req, res) => {
      if ((req.url ?? "").endsWith("/forbidden")) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Forbidden" }));
      } else {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Unauthorized" }));
      }
    });
    try {
      const client = await make(server.url);
      let unauth: any;
      try {
        await client.things.get("unauth");
      } catch (e) {
        unauth = e;
      }
      expect(unauth?.status).toBe(401);
      expect(unauth?.type).toBe("authentication_error");

      let forbidden: any;
      try {
        await client.things.get("forbidden");
      } catch (e) {
        forbidden = e;
      }
      expect(forbidden?.status).toBe(403);
      // A 403 is authenticated-but-forbidden; re-authenticating cannot fix it.
      expect(forbidden?.type).toBe("permission_error");
      expect(forbidden?.constructor?.name).toBe("ForbiddenError");
    } finally {
      await server.close();
    }
  });
});

const pageSpec = {
  openapi: "3.0.0",
  info: { title: "Repos API", version: "1" },
  paths: {
    "/repos": {
      get: {
        operationId: "listRepos",
        parameters: [
          { name: "page", in: "query", schema: { type: "integer" } },
          { name: "per_page", in: "query", schema: { type: "integer" } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: { type: "array", items: { type: "object", properties: { id: { type: "integer" } } } },
              },
            },
          },
        },
      },
    },
  },
};

describe("faz3 bug 5: page paginator terminates on an empty page, not a short page", () => {
  it("keeps walking when the server caps per_page below the requested value", async () => {
    const { make } = buildClient("repos", pageSpec);
    const all = [1, 2, 3, 4, 5];
    const CAP = 2; // server caps per_page at 2, whatever the client asks for
    const server = await recordingServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const page = Number(u.searchParams.get("page") ?? "1");
      const size = Math.min(Number(u.searchParams.get("per_page") ?? "30"), CAP);
      const start = (page - 1) * size;
      const slice = server.hits.length > 10 ? [] : all.slice(start, start + size);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(slice.map((id) => ({ id }))));
    });
    try {
      const client = await make(server.url);
      const ids: number[] = [];
      for await (const row of client.repos.paginate({ per_page: 3 })) ids.push(row.id);
      // A page shorter than the requested per_page is not the last page when the server caps.
      expect(ids).toEqual([1, 2, 3, 4, 5]);
    } finally {
      await server.close();
    }
  });
});

const textSpec = {
  openapi: "3.0.0",
  info: { title: "Zen API", version: "1" },
  paths: {
    "/zen": {
      get: {
        operationId: "getZen",
        responses: {
          "200": { description: "ok", content: { "text/plain": { schema: { type: "string" } } } },
        },
      },
    },
  },
};

describe("faz3 bug 4: a non-JSON 2xx response is not force-parsed as JSON", () => {
  it("returns a text/plain body as text instead of throwing", async () => {
    const { make } = buildClient("zen", textSpec);
    const server = await recordingServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain; charset=UTF-8" });
      res.end("Speak like a human.");
    });
    try {
      const client = await make(server.url);
      const body = await client.zen.list();
      expect(body).toBe("Speak like a human.");
    } finally {
      await server.close();
    }
  });
});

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
