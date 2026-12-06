// Ported at stage x1-switch-cut: the CLI and MCP legs run the contract kit's bins (bin/<cli>.mjs, bin/<cli>-mcp.mjs)
// instead of the legacy dist/cli.mjs and the classic dist/mcp.mjs module. The AGENTS.md call pin moved to the tested
// TypeScript example the README quickstart includes (examples/ts/widgets.ts).
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { specView, viewKit } from "./helpers/kit-gen.js";
import { tableRows } from "./helpers/cli-surface.js";
import type { IdentityRow } from "../src/kit-runtime/core/row.js";
import { strictTypeErrors } from "../src/typecheck.js";
import { writeGenerated } from "../src/write.js";
import { MODERN, startKit, textOf } from "./fixtures/kit-mcp/client.js";
import { manifestOps, pyKit, tsKit } from "./helpers/kit-wire.js";

const SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Optional Body", version: "1" },
  paths: {
    "/widgets/list": {
      post: {
        operationId: "listWidgets",
        parameters: [
          { name: "cursor", in: "query", schema: { type: "string" } },
        ],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["filter"],
                properties: { filter: { type: "string" } },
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
                  required: ["data", "next_cursor"],
                  properties: {
                    data: { type: "array", items: { type: "object", required: ["id"], properties: { id: { type: "string" } } } },
                    next_cursor: { type: "string", nullable: true },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

interface ChildResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function collect(child: ChildProcess): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

describe("optional request bodies across generated surfaces", () => {
  // The native kits (design-pr6 4.12) take a body's fields in the method's params, and a field the body schema
  // requires is a required param, even when the document leaves the body itself optional (Adyen marks 1 of 24
  // bodies required). So the old "omit the body" call is gone; what stays is that every surface sends the same
  // body and query, and none offers a pager over a POST that carries a body.
  it("sends the same body in TS, Python, CLI, and MCP and refuses an unsafe pager", async () => {
    const ir = specView("optional-body.json", SPEC);
    const operation = ir.resources.flatMap((resource) => resource.operations).find((op) => op.id === "listWidgets")!;
    expect(operation.bodyRequired).toBe(false);

    const files = viewKit(ir, { sanitizeIds: true }).files;
    const row = tableRows(files).find((candidate) => candidate.key === "POST /widgets/list")!;
    const { identity } = JSON.parse(files["agent/table/index.json"] ?? "{}") as { identity: IdentityRow };
    const dir = mkdtempSync(join(tmpdir(), "lockstep-optional-body-"));
    writeGenerated(dir, files);
    expect(strictTypeErrors(dir, ["sdk.ts", "agent/cli.ts", "agent/mcp-server.ts"])).toEqual([]);
    const binding = manifestOps(files).find((op) => op.key === "POST /widgets/list")!;
    expect(binding.pageable).toBe(false);
    expect(files["examples/ts/widgets.ts"]).toContain('client.widgets.list({ filter: "example filter" })');

    const seen: Array<{ url: string; body: string }> = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        seen.push({ url: request.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [], next_cursor: null }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("server did not bind");
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const previousUrl = process.env.OPTIONAL_BODY_BASE_URL;
    process.env.OPTIONAL_BODY_BASE_URL = baseUrl;
    try {
      const Client = await tsKit(files);
      const client = new Client({ baseUrl, maxRetries: 0 });
      const resource = client[binding.ts.path[0]!]!;
      expect(resource.paginate).toBeUndefined();
      await resource[binding.ts.path[1]!]!({ cursor: "ts", filter: "f" });

      const home = mkdtempSync(join(tmpdir(), "lockstep-optional-body-home-"));
      const env = { HOME: home, [identity.baseUrlEnv]: baseUrl };
      const cli = await collect(spawn(process.execPath, [
        join(dir, "bin", `${identity.bins.cli}.mjs`),
        ...row.cli.path,
        "--cursor",
        "cli",
        "--filter",
        "f",
        "--json",
      ], { env: { PATH: process.env.PATH ?? "", ...env } }));
      expect(cli.status, cli.stderr).toBe(0);

      const mcp = await startKit(join(dir, "bin", `${identity.bins.mcp}.mjs`), { version: MODERN, env });
      try {
        const listed = await mcp.request("tools/list");
        const tool = (listed.result?.tools as Array<{ name: string; inputSchema: { required?: readonly string[] } }>).find((candidate) => candidate.name === row.mcp.tool)!;
        expect(tool.inputSchema.required ?? []).not.toContain("body");
        const result = await mcp.request("tools/call", { name: tool.name, arguments: { cursor: "mcp", body: { filter: "f" } } });
        expect(result.result?.isError, textOf(result)).not.toBe(true);
      } finally {
        await mcp.close();
        rmSync(home, { recursive: true, force: true });
      }

      const python = await pyKit(files, baseUrl, [
        `resource = client.${binding.python.path[0]}`,
        "assert not hasattr(resource, 'paginate') and not hasattr(resource, 'list_all')",
        `value = resource.${binding.python.path[1]}(cursor='py', filter='f')`,
        "assert value.to_dict() == {'data': [], 'next_cursor': None}, value",
      ]);
      expect(python.status, python.output).toBe(0);

      const body = JSON.stringify({ filter: "f" });
      expect(seen).toEqual([
        { url: "/widgets/list?cursor=ts", body },
        { url: "/widgets/list?cursor=cli", body },
        { url: "/widgets/list?cursor=mcp", body },
        { url: "/widgets/list?cursor=py", body },
      ]);
    } finally {
      if (previousUrl === undefined) delete process.env.OPTIONAL_BODY_BASE_URL;
      else process.env.OPTIONAL_BODY_BASE_URL = previousUrl;
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }, 60_000);
});
