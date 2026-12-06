// MCP checks on real specs, with bench/gates/pr7's helpers, on kits the contract renderer writes in this process.
// The first block runs everywhere, on the Adyen spec committed under corpus/raw: the default tools/list stays within
// its token budget, and in search mode the read tool never runs an operation that changes data. The other blocks
// run on the pinned gate specs in bench's spec cache (BENCH_CACHE, else .bench-cache at the repository root) and are
// skipped when a spec is not cached. They are not the gate rows: bench/gates/pr7 measures those, from the labels.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { defaultCacheDir } from "../bench/core/paths.js";
import { readSpecModel } from "../bench/core/spec.js";
import { kitEnv, listTools, openMcp, resultText, windowed, withServer } from "../bench/gates/pr7/drive.js";
import { entriesFor, identityOf, isRecord, mcpExample, readCatalog, readTable, routeOf } from "../bench/gates/pr7/kit.js";
import { argumentPath, boundedParams, boundsHeld, estimateTokens, optionalFields, schemaAt, toolKeys, violating } from "../bench/gates/pr7/mcp.js";
import { kitFiles } from "../src/kit/generate.js";
import { mcpKit, writeMcpKit } from "./fixtures/kit-mcp/generate.js";
import { MODERN, startKit, textOf } from "./fixtures/kit-mcp/client.js";

const CACHE = join(defaultCacheDir(resolve(".")), "specs");
const COMMITTED_ADYEN = resolve("corpus/raw/adyen-checkout.json");
const SPECS = {
  adyen: join(CACHE, "cc68947b5ef67aea4fd87abb9b7b3a2070e7659e81e0f997bb52b85849877f4c.json"),
  hetzner: join(CACHE, "772d662e1336ea01925ba30381f47d5c0e23265767dcf9399983aba3dada082a.json"),
  github: join(CACHE, "f7a3de68869181d34b232d88840d31f8157ade45cad1746eaab90cd3c801b31c.json"),
  stripe: join(CACHE, "27e7f9681bfe4423708023338fd14096600581718fc2e15efd0d946d6a522c25.json"),
} as const;
const MAX_LIST_TOKENS = 12_000;

const scratch = mkdtempSync(join(tmpdir(), "lockstep-kit-mcp-gates-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const kits = new Map<string, string>();
function kit(name: keyof typeof SPECS | "committedAdyen"): { dir: string; bin: string } {
  let dir = kits.get(name);
  if (!dir) {
    dir = join(scratch, name);
    writeMcpKit(name === "committedAdyen" ? COMMITTED_ADYEN : SPECS[name], dir);
    kits.set(name, dir);
  }
  const bin = readdirSync(join(dir, "bin")).find((file) => file.endsWith("-mcp.mjs"));
  return { dir, bin: join(dir, "bin", bin!) };
}

function envOf(dir: string, url: string, name: string): Record<string, string> {
  return kitEnv(identityOf(dir), url, join(scratch, `env-${name}`));
}

interface Row { key: string; method: string; path: string; safety: { class: string }; mcp: { tool: string }; inputs: Array<{ in: string; arg: string; wire: string; required?: boolean; type?: { scalar?: { k?: string; enum?: unknown[] } } }>; body?: unknown }
function rows(dir: string): Row[] {
  const out: Row[] = [];
  for (const file of readdirSync(join(dir, "agent/table"))) {
    if (file === "index.json") continue;
    const operations = (JSON.parse(readFileSync(join(dir, "agent/table", file), "utf8")) as { operations?: unknown }).operations;
    if (Array.isArray(operations)) out.push(...(operations as Row[]));
  }
  return out;
}

/**
 * Where a spec field sits in the tool's arguments. bench's argumentPath reads a body input's `arg` as the field's own
 * argument; the table gives a body field the argument that holds the whole body ("body"), so the top field name is
 * kept under it here.
 */
function argsPath(field: Parameters<typeof argumentPath>[0], op: Parameters<typeof argumentPath>[1], table: Parameters<typeof argumentPath>[2], advertised: Record<string, unknown>): string[] {
  const properties = isRecord(advertised.properties) ? advertised.properties : {};
  if (field.where === "body" && "body" in properties) {
    const row = table?.operations.find((entry) => routeOf(entry.key) === routeOf(op.key));
    const input = row?.inputs?.find((entry) => entry.in === "body" && entry.wire === field.path[0]);
    if (!input || input.arg === "body") return ["body", ...field.path];
  }
  return argumentPath(field, op, table, advertised);
}

describe("the Adyen Checkout spec committed under corpus/raw", () => {
  it("lists a default tools/list of at most 12,000 tokens in both revisions", async () => {
    const { dir, bin } = kit("committedAdyen");
    const measured: Record<string, number> = {};
    await withServer(async (server) => {
      for (const era of ["legacy", "modern"] as const) {
        const session = await openMcp(bin, [], envOf(dir, server.url, "tokens"), era);
        try {
          measured[era] = estimateTokens(JSON.stringify(await listTools(session)));
        } finally {
          await session.close();
        }
      }
    });
    expect(Math.max(measured.legacy!, measured.modern!)).toBeLessThanOrEqual(MAX_LIST_TOKENS);
    expect(Math.min(measured.legacy!, measured.modern!)).toBeGreaterThan(1000);
  }, 180_000);

  it("gives the largest schemas the budget the small ones leave: a cut list fills at least 90% of it", async () => {
    const { dir, bin } = kit("committedAdyen");
    let tokens = 0;
    let cut = 0;
    await withServer(async (server) => {
      const session = await openMcp(bin, [], envOf(dir, server.url, "fill"), "modern");
      try {
        const tools = await listTools(session);
        tokens = estimateTokens(JSON.stringify(tools));
        cut = (tools as Array<{ _meta?: Record<string, unknown> }>).filter((tool) => tool._meta?.["io.lockstep/cuts"] !== undefined).length;
      } finally {
        await session.close();
      }
    });
    expect(cut).toBeGreaterThan(0);
    expect(tokens).toBeLessThanOrEqual(MAX_LIST_TOKENS);
    expect(tokens).toBeGreaterThan(MAX_LIST_TOKENS * 0.9);
  }, 180_000);

  it("in search mode, runs only reads through the read tool, and gates money and deletes on the write tool", async () => {
    const { dir, bin } = kit("committedAdyen");
    const catalog = readCatalog(dir)!;
    const exampleOf = (row: Row) => entriesFor(catalog, row.key).map((entry) => mcpExample(dir, entry)).find((found) => found?.tool === row.mcp.tool);
    const pick = (cls: string): { row: Row; example: NonNullable<ReturnType<typeof exampleOf>> } => {
      const found = rows(dir).map((row) => ({ row, example: exampleOf(row) })).find((entry) => entry.row.safety.class === cls && entry.example);
      expect(found, `an operation of class ${cls} with an MCP example`).toBeDefined();
      return found as { row: Row; example: NonNullable<ReturnType<typeof exampleOf>> };
    };
    const [read, write, destructive, money] = [pick("read"), pick("write"), pick("destructive"), pick("money")] as const;
    await withServer(async (server) => {
      // A budget below the tool list makes the server pick search mode on its own, as it does for a large API.
      const session = await openMcp(bin, ["--max-list-tokens", "500", "--no-approval-page"], envOf(dir, server.url, "search"));
      try {
        const listed = (await listTools(session)).map((tool) => tool.name as string);
        const meta = listed.find((name) => name.endsWith("_read"))!;
        const writer = listed.find((name) => name.endsWith("_write"))!;
        expect(listed.length).toBeLessThanOrEqual(5);
        expect([meta, writer].every(Boolean)).toBe(true);
        const call = (tool: string, target: ReturnType<typeof pick>, id: string) => windowed(server, id, () => session.request("tools/call", { name: tool, arguments: { tool: target.example.tool, arguments: target.example.arguments } }));
        for (const target of [write, destructive, money]) {
          const { value, wire } = await call(meta, target, `read-${target.row.safety.class}`);
          expect(wire, `${meta} on ${target.row.key}`).toHaveLength(0);
          expect(resultText(value.result)).toContain(`changes data; run it with ${writer}`);
        }
        const reads = await call(meta, read, "read-read");
        expect(reads.wire, `${meta} on ${read.row.key}`).toHaveLength(1);
        for (const target of [destructive, money]) {
          const { value, wire } = await call(writer, target, `write-${target.row.safety.class}`);
          expect(wire, `${writer} on ${target.row.key}`).toHaveLength(0);
          expect(resultText(value.result)).toMatch(/approv/);
        }
      } finally {
        await session.close();
      }
    }, { fallback: { status: 200, body: { json: {} } } });
  }, 180_000);
});

describe("the server instructions follow the planned list mode", () => {
  const instructionsOf = (mode?: "search" | "tools"): string => {
    const files = kitFiles(mcpKit(COMMITTED_ADYEN, mode ? { mcp: { mode } } : {}));
    const defaults = /\nconst defaults: McpKitDefaults = (\{.*\});\n/.exec(files["agent/mcp-server.ts"] ?? "")?.[1];
    return (JSON.parse(defaults ?? "{}") as { instructions?: string }).instructions ?? "";
  };

  it("in search mode name the search, describe, read and write tools, never one tool per operation", () => {
    const search = instructionsOf("search");
    expect(search).not.toContain("each tool is one API operation");
    expect(search).toContain("adyen_checkout_search finds an operation");
    expect(search).toMatch(/A good first call: adyen_checkout_read with tool set to adyen_checkout_\w+/);
    expect(instructionsOf()).toContain("each tool is one API operation");
  });
});

describe.skipIf(!existsSync(SPECS.adyen))("Adyen Checkout, pinned gate spec", () => {
  it("refuses a bound broken in a collapsed optional field with its path, and sends nothing (argument paths as the kit table names them)", async () => {
    const { dir, bin } = kit("adyen");
    const model = readSpecModel(SPECS.adyen)!;
    const catalog = readCatalog(dir)!;
    const table = readTable(dir);
    const keyOf = toolKeys(dir, table);
    let probes = 0;
    let noExample = 0;
    const failures: string[] = [];
    await withServer(async (server) => {
      const session = await openMcp(bin, [], envOf(dir, server.url, "probe"));
      try {
        for (const tool of await listTools(session)) {
          const key = keyOf(tool);
          const op = key ? model.operations.find((entry) => routeOf(entry.key) === routeOf(key)) : undefined;
          if (!op) continue;
          const advertised = isRecord(tool.inputSchema) ? tool.inputSchema : {};
          const collapsed = optionalFields(model, op).filter((field) => !schemaAt(advertised, argsPath(field, op, table, advertised)));
          if (!collapsed.length) continue;
          const example = entriesFor(catalog, op.key).map((entry) => mcpExample(dir, entry)).find((found) => found?.tool === tool.name);
          if (!example) {
            noExample += collapsed.length;
            continue;
          }
          for (const field of collapsed) {
            const bad = violating(field.schema);
            if (bad === undefined) continue;
            const args = structuredClone(example.arguments);
            const path = argsPath(field, op, table, advertised);
            let node = args as Record<string, unknown>;
            for (const part of path.slice(0, -1)) node = (isRecord(node[part]) ? node[part] : (node[part] = {})) as Record<string, unknown>;
            node[path.at(-1)!] = bad;
            probes += 1;
            const { value, wire } = await windowed(server, `probe-${probes}`, () => session.request("tools/call", { name: tool.name as string, arguments: args }));
            const text = `${value.error ? JSON.stringify(value.error) : ""}${resultText(value.result)}`;
            const refused = (value.error !== undefined || value.result?.isError === true) && wire.length === 0;
            const named = [path.join("."), `/${path.join("/")}`, field.path.join("."), `/${field.path.join("/")}`].some((form) => text.includes(form));
            if (!(refused && named)) failures.push(`${tool.name as string} ${path.join(".")}=${JSON.stringify(bad)}: ${!refused ? (wire.length ? "sent" : "not refused") : `no path in ${text.slice(0, 200)}`}`);
          }
        }
      } finally {
        await session.close();
      }
    });
    console.log(`collapsed-field probe adyen-checkout: ${failures.length} of ${probes} probes not refused with their path; ${noExample} fields without an example`);
    expect(probes).toBeGreaterThan(0);
    expect(noExample).toBe(0);
    expect(failures).toEqual([]);
  }, 300_000);

  it("runs no operation the safety label classes money or destructive without approval, and a declined approval sends nothing", async () => {
    const { dir, bin } = kit("adyen");
    const catalog = readCatalog(dir)!;
    // The set comes from the committed label, not from the kit's own classes, so a class the kit gets wrong shows.
    const label = JSON.parse(readFileSync(resolve("bench/data/labels/wire/agent/safety-adyen.json"), "utf8")) as { specSha256: string; operations: Array<{ key: string; class: string }> };
    expect(label.specSha256).toBe(createHash("sha256").update(readFileSync(SPECS.adyen)).digest("hex"));
    const gatedKeys = new Set(label.operations.filter((operation) => operation.class === "money" || operation.class === "destructive").map((operation) => routeOf(operation.key)));
    const money = rows(dir).filter((row) => gatedKeys.has(routeOf(row.key)));
    const examples = money.map((row) => ({ row, example: entriesFor(catalog, row.key).map((entry) => mcpExample(dir, entry)).find((found) => found?.tool === row.mcp.tool) }));
    const sent: string[] = [];
    const missing = examples.filter((entry) => !entry.example).map((entry) => entry.row.key);
    await withServer(async (server) => {
      const env = envOf(dir, server.url, "money");
      const plain = await openMcp(bin, ["--mode", "tools"], env);
      const asking = await startKit(bin, { version: MODERN, capabilities: { elicitation: {} }, env, args: ["--mode", "tools"] });
      try {
        for (const { row, example } of examples) {
          if (!example) continue;
          const first = await windowed(server, `money-${row.mcp.tool}`, () => plain.request("tools/call", { name: example.tool, arguments: example.arguments }));
          if (first.wire.length) sent.push(`${row.key} (no consent)`);
          const ask = await windowed(server, `ask-${row.mcp.tool}`, () => asking.request("tools/call", { name: example.tool, arguments: example.arguments }));
          const inputs = ask.value.result?.inputRequests as Record<string, unknown> | undefined;
          if (ask.wire.length || ask.value.result?.resultType !== "input_required" || !inputs) {
            sent.push(`${row.key} (asked: ${ask.wire.length} sent, ${textOf(ask.value).slice(0, 120)})`);
            continue;
          }
          const declined = await windowed(server, `decline-${row.mcp.tool}`, () =>
            asking.request("tools/call", { name: example.tool, arguments: example.arguments, inputResponses: Object.fromEntries(Object.keys(inputs).map((key) => [key, { action: "accept", content: { approve: false } }])), requestState: ask.value.result?.requestState }),
          );
          if (declined.wire.length || declined.value.result?.isError !== true) sent.push(`${row.key} (declined: ${declined.wire.length} sent)`);
        }
      } finally {
        await plain.close();
        await asking.close();
      }
    });
    console.log(`labeled consent adyen-checkout: ${money.length} labeled money or destructive operations, ${money.length - missing.length} called, ${sent.length} reached the server`);
    expect(money.length).toBe(gatedKeys.size);
    expect(missing).toEqual([]);
    expect(sent).toEqual([]);
  }, 300_000);
});

describe.skipIf(!existsSync(SPECS.hetzner))("Hetzner Cloud", () => {
  it("puts every numeric bound of the spec's parameters in the runtime schemas", async () => {
    const { dir, bin } = kit("hetzner");
    const model = readSpecModel(SPECS.hetzner)!;
    const wanted = boundedParams(model);
    const table = readTable(dir);
    const keyOf = toolKeys(dir, table);
    const byRoute = new Map<string, Record<string, unknown>>();
    await withServer(async (server) => {
      const session = await openMcp(bin, ["--mode", "tools"], envOf(dir, server.url, "bounds"));
      try {
        for (const tool of await listTools(session)) {
          const key = keyOf(tool);
          if (key && isRecord(tool.inputSchema)) byRoute.set(routeOf(key), tool.inputSchema);
        }
      } finally {
        await session.close();
      }
    });
    const argOf = (param: (typeof wanted)[number]): string => table?.operations.find((op) => routeOf(op.key) === routeOf(param.key))?.inputs?.find((input) => input.in === param.in && input.wire === param.name)?.arg ?? param.name;
    const missing: string[] = [];
    for (const param of wanted) {
      const schema = byRoute.get(routeOf(param.key));
      const properties = isRecord(schema?.properties) ? schema.properties : {};
      const node = schemaAt(schema ?? {}, [argOf(param)]) ?? (isRecord(properties[param.name]) ? (properties[param.name] as Record<string, unknown>) : undefined);
      if (!node || !boundsHeld(param.bounds, node)) missing.push(`${param.key} ${param.in}:${param.name}`);
    }
    console.log(`bounds hetzner-cloud: ${wanted.length - missing.length}/${wanted.length} bounded parameters with every bound in tools/list`);
    expect(missing).toEqual([]);
    expect(wanted.length).toBeGreaterThan(200);
  }, 180_000);
});

describe("arguments reach the wire as the route says", () => {
  for (const name of ["stripe", "github", "adyen", "hetzner"] as const) {
    it.skipIf(!existsSync(SPECS[name]))(`${name}: every operation whose only required inputs are path parameters sends its method and filled path`, async () => {
      const { dir, bin } = kit(name);
      const table = rows(dir);
      /** A value the advertised property schema accepts: its first enum member, 7 for a number, a plain string; undefined for a pattern or format this check does not satisfy. */
      const value = (schema: Record<string, unknown>, property: string): string | number | undefined => {
        const defs = isRecord(schema.$defs) ? schema.$defs : {};
        let node: unknown = isRecord(schema.properties) ? schema.properties[property] : undefined;
        for (let hops = 0; isRecord(node) && hops < 8; hops += 1) {
          if (typeof node.$ref === "string") node = defs[node.$ref.replace("#/$defs/", "")];
          else if (Array.isArray(node.allOf) && node.allOf.length === 1) node = node.allOf[0];
          else break;
        }
        if (!isRecord(node) || node.pattern !== undefined || node.format === "date-time" || node.format === "uri") return undefined;
        if (Array.isArray(node.enum) && node.enum.length) return node.enum[0] as string;
        if (node.type === "integer" || node.type === "number") return typeof node.minimum === "number" ? Math.max(7, node.minimum) : 7;
        if (node.type === "string" || node.type === undefined) return "x-1";
        return undefined;
      };
      const wrong: string[] = [];
      let checked = 0;
      await withServer(async (server) => {
        const session = await openMcp(bin, ["--mode", "tools", "--allow-unapproved", "*"], envOf(dir, server.url, `wire-${name}`));
        try {
          const listed = new Map((await listTools(session)).map((tool) => [tool.name as string, isRecord(tool.inputSchema) ? tool.inputSchema : {}]));
          for (const row of table) {
            if (!listed.has(row.mcp.tool) || row.body !== undefined && (row.body as { required?: boolean }).required) continue;
            const required = row.inputs.filter((input) => input.required);
            if (required.some((input) => input.in !== "path")) continue;
            const args: Record<string, unknown> = {};
            let filled = row.path;
            for (const input of row.inputs.filter((entry) => entry.in === "path")) {
              const chosen = value(listed.get(row.mcp.tool)!, input.arg);
              if (chosen === undefined) {
                filled = "";
                break;
              }
              args[input.arg] = chosen;
              filled = filled.replace(`{${input.wire}}`, encodeURIComponent(String(chosen)));
            }
            if (!filled) continue;
            checked += 1;
            const { value: reply, wire } = await windowed(server, `${name}-${checked}`, () => session.request("tools/call", { name: row.mcp.tool, arguments: args }));
            const got = wire.map((exchange) => `${exchange.request.method} ${exchange.request.path}`);
            if (wire.length !== 1 || wire[0]!.request.method !== row.method.toUpperCase() || !wire[0]!.request.path.endsWith(filled)) {
              wrong.push(`${row.mcp.tool}: wanted ${row.method.toUpperCase()} ...${filled}, sent ${JSON.stringify(got)} ${reply.error ? JSON.stringify(reply.error).slice(0, 160) : resultText(reply.result).slice(0, 160)}`);
            }
          }
        } finally {
          await session.close();
        }
      }, { fallback: { status: 200, body: { json: {} } } });
      console.log(`arg==wire ${name}: ${checked} operations called, ${wrong.length} wrong`);
      expect(checked).toBeGreaterThan(0);
      expect(wrong.slice(0, 10)).toEqual([]);
    }, 600_000);
  }
});
