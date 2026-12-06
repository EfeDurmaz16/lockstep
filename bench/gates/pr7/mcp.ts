// Gate rows that drive a kit's MCP server (design-pr7.md 5.7, 9.3): G7-01 the official conformance
// suite at a pinned commit, G7-12 the default tools/list cost on Adyen and a bound probe per collapsed
// optional field, G7-13 the Hetzner numeric bounds in the runtime schemas. The server runs from the
// kit's own launcher; the client is the kernel's (src/mcp-client.ts), the oracle is the recording server.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { deref, readSpecModel, type SpecModel, type SpecOperation } from "../../core/spec.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count, lastLines, proportion } from "../pr6/context.js";
import { failedKitLine, type KitHandle, type Pr7Context } from "./context.js";
import { freePort, kitEnv, listTools, openMcp, resultText, windowed, withServer } from "./drive.js";
import { binOf, entriesFor, identityOf, isRecord, mcpExample, readCatalog, readCliSurface, readTable, requireKitFile, routeOf, type TableView } from "./kit.js";


/** The operation key of a listed tool: its _meta, the table, or the surface contract's MCP names. */
export function toolKeys(dir: string, table?: TableView): (tool: Record<string, unknown>) => string | undefined {
  const contractPath = join(dir, "surface-contract.json");
  const byName = new Map<string, string>();
  if (existsSync(contractPath)) {
    const contract = JSON.parse(readFileSync(contractPath, "utf8")) as { operations?: Array<{ key?: string; names?: { mcp?: { name?: string } } }> };
    for (const op of contract.operations ?? []) if (op.key && op.names?.mcp?.name) byName.set(op.names.mcp.name, op.key);
  }
  for (const op of table?.operations ?? []) if (op.mcp?.tool) byName.set(op.mcp.tool, op.key);
  return (tool) => {
    const meta = isRecord(tool._meta) ? tool._meta["io.lockstep/operation"] : undefined;
    if (typeof meta === "string") return meta;
    return typeof tool.name === "string" ? byName.get(tool.name) : undefined;
  };
}

function mcpLauncher(kit: KitHandle): { name: string; path: string } {
  const bin = binOf(kit.dir, "mcp");
  if (!bin) throw new CannotScore(`not measured: the ${kit.specId} kit has no MCP launcher (bin/<mcp bin>.mjs)`);
  return bin;
}

// ------------------------------------------------------------------------------------------------
// G7-12.tokens: characters of the default tools/list over 4, rounded up; the larger of the two eras.

export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export async function toolListTokens(ctx: Pr7Context): Promise<OrgMeasure> {
  const kit = await ctx.kit(ctx.oneKit("adyen-checkout"));
  if (!kit.ok) return count(Number.NaN, [failedKitLine(kit)], ["the adyen-checkout kit did not generate: not met"]);
  const bin = mcpLauncher(kit);
  const lines: MeasureLine[] = [];
  let worst = 0;
  await withServer(async (server) => {
    const env = kitEnv(identityOf(kit.dir), server.url, ctx.scratch("tokens"));
    for (const era of ["legacy", "modern"] as const) {
      let tools: Array<Record<string, unknown>>;
      const session = await openMcp(bin.path, [], env, era).catch((error: unknown) => {
        throw new Error(`the adyen-checkout MCP server did not start in the ${era} era: ${error instanceof Error ? error.message : String(error)}`);
      });
      try {
        tools = await listTools(session);
      } finally {
        await session.close();
      }
      const chars = JSON.stringify(tools).length;
      worst = Math.max(worst, estimateTokens(JSON.stringify(tools)));
      lines.push({ key: era === "legacy" ? "2025-11-25" : "2026-07-28", n: tools.length, value: estimateTokens(JSON.stringify(tools)), detail: `${tools.length} tools, ${chars} characters` });
    }
  }).catch((error: unknown) => {
    lines.push({ key: "server", n: 0, detail: `${error instanceof Error ? error.message : String(error)}: not met` });
    worst = Number.NaN;
  });
  return count(worst, lines, ["tokens are characters of the tools array as JSON over 4, rounded up", ...ctx.subsetNotes()]);
}

// ------------------------------------------------------------------------------------------------
// G7-12.probe: every optional input the spec declares with a checkable type, enum or bound that the
// advertised inputSchema leaves out is broken in one call, which must be refused with its JSON path.

export interface SpecField {
  /** Where the value sits: a parameter name, or the body path. */
  path: string[];
  where: "param" | "body";
  schema: Record<string, unknown>;
}

/** Optional inputs of a spec operation that carry something a validator can check, body fields to depth 4. */
export function optionalFields(model: SpecModel, op: SpecOperation): SpecField[] {
  const out: SpecField[] = [];
  const checkable = (schema: Record<string, unknown>): boolean => ["type", "enum", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "maxLength", "minLength", "pattern"].some((key) => key in schema);
  for (const param of op.params) {
    const schema = deref(model.root, param.schema);
    if (!param.required && isRecord(schema) && checkable(schema)) out.push({ path: [param.name], where: "param", schema });
  }
  const walk = (schema: unknown, path: string[], depth: number): void => {
    const node = deref(model.root, schema);
    if (!isRecord(node) || depth > 4) return;
    const required = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
    for (const part of Array.isArray(node.allOf) ? node.allOf : []) walk(part, path, depth + 1);
    if (!isRecord(node.properties)) return;
    for (const [name, raw] of Object.entries(node.properties)) {
      const child = deref(model.root, raw);
      if (!isRecord(child)) continue;
      if (!required.has(name) && checkable(child)) out.push({ path: [...path, name], where: "body", schema: child });
      walk(child, [...path, name], depth + 1);
    }
  };
  if (op.body?.schema) walk(op.body.schema, [], 0);
  return out;
}

/** The node of a path in a JSON Schema, following $ref into $defs and the branches of allOf, anyOf and oneOf. */
export function schemaAt(root: Record<string, unknown>, path: readonly string[]): Record<string, unknown> | undefined {
  const resolve = (node: unknown, hops = 0): Record<string, unknown> | undefined => {
    if (!isRecord(node)) return undefined;
    if (typeof node.$ref === "string" && hops < 16) {
      const match = /^#\/(\$defs|definitions)\/(.+)$/.exec(node.$ref);
      const defs = match ? (root[match[1]!] as Record<string, unknown> | undefined) : undefined;
      return resolve(defs?.[decodeURIComponent(match![2]!).replace(/~1/g, "/").replace(/~0/g, "~")], hops + 1);
    }
    return node;
  };
  let nodes: Array<Record<string, unknown>> = [resolve(root)].filter((node): node is Record<string, unknown> => Boolean(node));
  for (const part of path) {
    const next: Array<Record<string, unknown>> = [];
    const visit = (node: Record<string, unknown>, depth: number): void => {
      if (isRecord(node.properties) && part in node.properties) {
        const child = resolve(node.properties[part]);
        if (child) next.push(child);
      }
      if (depth > 3) return;
      for (const key of ["allOf", "anyOf", "oneOf"]) for (const branch of Array.isArray(node[key]) ? (node[key] as unknown[]) : []) {
        const resolved = resolve(branch);
        if (resolved) visit(resolved, depth + 1);
      }
    };
    nodes.forEach((node) => visit(node, 0));
    nodes = next;
    if (!nodes.length) return undefined;
  }
  return nodes[0];
}

/** A value that breaks the field: past a bound, outside the enum, or of the wrong type. */
export function violating(schema: Record<string, unknown>): unknown {
  const type = Array.isArray(schema.type) ? schema.type.find((entry) => entry !== "null") : schema.type;
  if (typeof schema.maximum === "number") return schema.maximum + 1000;
  if (typeof schema.exclusiveMaximum === "number") return schema.exclusiveMaximum + 1000;
  if (typeof schema.minimum === "number") return schema.minimum - 1000;
  if (Array.isArray(schema.enum)) return "bench-not-in-enum";
  if (typeof schema.maxLength === "number") return "x".repeat(schema.maxLength + 1);
  if (type === "integer" || type === "number") return "not-a-number";
  if (type === "boolean") return "not-a-boolean";
  if (type === "array") return "not-an-array";
  if (type === "object") return "not-an-object";
  if (type === "string") return { bench: "not-a-string" };
  return undefined;
}

function setAt(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let node = target;
  for (const part of path.slice(0, -1)) {
    if (!isRecord(node[part])) node[part] = {};
    node = node[part] as Record<string, unknown>;
  }
  node[path.at(-1)!] = value;
}

/** Where a spec field sits in the tool's arguments: the table's argument name, under "body" when the tool takes the body whole. */
export function argumentPath(field: SpecField, op: SpecOperation, table: TableView | undefined, advertised: Record<string, unknown>): string[] {
  const row = table?.operations.find((entry) => routeOf(entry.key) === routeOf(op.key));
  const first = field.path[0]!;
  const input = row?.inputs?.find((entry) => (field.where === "param" ? entry.in !== "body" : entry.in === "body") && entry.wire === first);
  const top = input?.arg ?? first;
  // A table input whose argument is the whole body carries the field under body at its full path.
  if (field.where === "body" && top === "body") return ["body", ...field.path];
  const props = isRecord(advertised.properties) ? advertised.properties : {};
  if (field.where === "body" && !(top in props) && "body" in props) return ["body", ...field.path];
  return [top, ...field.path.slice(1)];
}

export async function boundProbe(ctx: Pr7Context): Promise<OrgMeasure> {
  const specId = ctx.oneKit("adyen-checkout");
  const kit = await ctx.kit(specId);
  if (!kit.ok) return count(Number.NaN, [failedKitLine(kit)], ["the adyen-checkout kit did not generate: not met"]);
  requireKitFile(kit, "examples/catalog.yaml", "the examples the probe calls start from");
  const model = readSpecModel(await ctx.spec(specId));
  if (!model) throw new CannotScore(`the pinned ${specId} spec could not be read`);
  const catalog = readCatalog(kit.dir)!;
  const table = readTable(kit.dir);
  const keyOf = toolKeys(kit.dir, table);
  const bin = mcpLauncher(kit);
  let probes = 0;
  let failures = 0;
  const notes = ctx.subsetNotes();
  const examples: string[] = [];
  let noExample = 0;
  await withServer(async (server) => {
    const session = await openMcp(bin.path, [], kitEnv(identityOf(kit.dir), server.url, ctx.scratch("probe")));
    try {
      const tools = await listTools(session);
      for (const tool of tools) {
        const key = keyOf(tool);
        const op = key ? model.operations.find((entry) => routeOf(entry.key) === routeOf(key)) : undefined;
        if (!op) continue;
        const advertised = isRecord(tool.inputSchema) ? tool.inputSchema : {};
        const collapsed = optionalFields(model, op).filter((field) => !schemaAt(advertised, argumentPath(field, op, table, advertised)));
        if (!collapsed.length) continue;
        const example = entriesFor(catalog, op.key).map((entry) => mcpExample(kit.dir, entry)).find((found) => found?.tool === tool.name);
        if (!example) {
          noExample += collapsed.length;
          continue;
        }
        for (const field of collapsed) {
          const bad = violating(field.schema);
          if (bad === undefined) continue;
          const args = structuredClone(example.arguments);
          const path = argumentPath(field, op, table, advertised);
          setAt(args, path, bad);
          probes += 1;
          const { value, wire } = await windowed(server, `probe-${probes}`, () => session.request("tools/call", { name: tool.name as string, arguments: args }));
          const text = `${value.error ? JSON.stringify(value.error) : ""}${resultText(value.result)}`;
          const refused = (value.error !== undefined || value.result?.isError === true) && wire.length === 0;
          const named = [path.join("."), `/${path.join("/")}`, field.path.join("."), `/${field.path.join("/")}`].some((form) => text.includes(form));
          if (refused && named) continue;
          failures += 1;
          if (examples.length < 3) examples.push(`${tool.name as string} ${path.join(".")}=${JSON.stringify(bad)}: ${!refused ? (wire.length ? "sent a request" : "not refused") : "refused without the field's path"}`);
        }
      }
    } finally {
      await session.close();
    }
  });
  if (noExample) notes.push(`${noExample} collapsed fields belong to tools with no MCP example to start from: not met`);
  return count(noExample ? Number.NaN : failures, [{ key: specId, n: probes, value: failures, detail: `${failures} of ${probes} collapsed-field probes not refused with their path${examples.length ? `; ${examples.join("; ")}` : ""}` }], notes);
}

// ------------------------------------------------------------------------------------------------
// G7-13: Hetzner parameters with numeric bounds whose every bound appears in the runtime schema.

interface Bounds {
  min?: number;
  max?: number;
  xmin?: number;
  xmax?: number;
}

/** Bounds of a schema in one form: 2020-12 numeric exclusives, or OpenAPI 3.0 boolean ones. */
export function boundsOf(schema: unknown): Bounds | undefined {
  if (!isRecord(schema)) return undefined;
  const out: Bounds = {};
  if (typeof schema.minimum === "number") (schema.exclusiveMinimum === true ? (out.xmin = schema.minimum) : (out.min = schema.minimum));
  if (typeof schema.maximum === "number") (schema.exclusiveMaximum === true ? (out.xmax = schema.maximum) : (out.max = schema.maximum));
  if (typeof schema.exclusiveMinimum === "number") out.xmin = schema.exclusiveMinimum;
  if (typeof schema.exclusiveMaximum === "number") out.xmax = schema.exclusiveMaximum;
  return Object.keys(out).length ? out : undefined;
}

export const boundsHeld = (spec: Bounds, schema: unknown): boolean => {
  const got = boundsOf(schema) ?? {};
  return (Object.keys(spec) as Array<keyof Bounds>).every((key) => got[key] === spec[key]);
};

export interface BoundedParam {
  key: string;
  name: string;
  in: string;
  bounds: Bounds;
}

/** Parameters the spec declares with at least one numeric bound, once per operation and (in, name). */
export function boundedParams(model: SpecModel): BoundedParam[] {
  const out: BoundedParam[] = [];
  for (const op of model.operations) {
    const seen = new Set<string>();
    for (const param of op.params) {
      const id = `${param.in}\0${param.name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const bounds = boundsOf(deref(model.root, param.schema));
      if (bounds) out.push({ key: op.key, name: param.name, in: param.in, bounds });
    }
  }
  return out;
}

/** A property schema with its $ref followed into the root's $defs. */
const resolvedIn = (root: Record<string, unknown>, node: unknown): unknown => (isRecord(node) && typeof node.$ref === "string" ? schemaAt({ ...root, properties: { ref: node } }, ["ref"]) : node);

/** Every node of a JSON value that is a schema for a property of this name. */
function propertySchemas(value: unknown, names: ReadonlySet<string>, out: unknown[] = []): unknown[] {
  if (Array.isArray(value)) value.forEach((item) => propertySchemas(item, names, out));
  else if (isRecord(value)) {
    if (isRecord(value.properties)) for (const [name, schema] of Object.entries(value.properties)) if (names.has(name)) out.push(schema);
    for (const item of Object.values(value)) propertySchemas(item, names, out);
  }
  return out;
}

export async function bounds(ctx: Pr7Context): Promise<OrgMeasure> {
  const specId = ctx.oneKit("hetzner-cloud");
  const kit = await ctx.kit(specId);
  if (!kit.ok) return proportion(0, 0, [failedKitLine(kit)], ["the hetzner-cloud kit did not generate: not met"]);
  const model = readSpecModel(await ctx.spec(specId));
  if (!model) throw new CannotScore(`the pinned ${specId} spec could not be read`);
  const wanted = boundedParams(model);
  const table = readTable(kit.dir);
  const keyOf = toolKeys(kit.dir, table);
  const bin = mcpLauncher(kit);
  const byRoute = new Map<string, Record<string, unknown>>();
  await withServer(async (server) => {
    const env = kitEnv(identityOf(kit.dir), server.url, ctx.scratch("bounds"));
    const session = await openMcp(bin.path, ["--mode", "tools"], env).catch(() => openMcp(bin.path, [], env));
    try {
      for (const tool of await listTools(session)) {
        const key = keyOf(tool);
        if (key && isRecord(tool.inputSchema)) byRoute.set(routeOf(key), tool.inputSchema);
      }
    } finally {
      await session.close();
    }
  });
  if (!byRoute.size) throw new CannotScore(`not measured: no tool of the ${specId} MCP server maps to an operation (no _meta, table or surface contract names)`);
  const argOf = (param: BoundedParam): string => table?.operations.find((op) => routeOf(op.key) === routeOf(param.key))?.inputs?.find((input) => input.in === param.in && input.wire === param.name)?.arg ?? param.name;
  let held = 0;
  const missing: BoundedParam[] = [];
  for (const param of wanted) {
    const schema = byRoute.get(routeOf(param.key));
    const found = schema ? propertySchemas(schema, new Set([argOf(param), param.name])) : [];
    if (found.some((node) => boundsHeld(param.bounds, resolvedIn(schema!, node)))) held += 1;
    else missing.push(param);
  }
  const fromCli = await cliSchemaBounds(ctx, kit, missing);
  held += fromCli.held;
  const lines: MeasureLine[] = [
    { key: "in tools/list", n: wanted.length, successes: held - fromCli.held },
    { key: "in the CLI schema command", n: missing.length, successes: fromCli.held, detail: fromCli.detail },
  ];
  const left = missing.filter((param) => !fromCli.heldKeys.has(`${param.key}\0${param.in}\0${param.name}`)).slice(0, 4).map((param) => `${param.key} ${param.name}`);
  if (left.length) lines.push({ key: "missing, for example", n: missing.length - fromCli.held, detail: left.join("; ") });
  return proportion(held, wanted.length, lines, [`${wanted.length} parameters of the pinned spec carry a numeric bound`, ...ctx.subsetNotes()]);
}

/** Bounds the CLI's `schema <command>` prints for parameters the tool list left without them. */
async function cliSchemaBounds(ctx: Pr7Context, kit: KitHandle, missing: readonly BoundedParam[]): Promise<{ held: number; heldKeys: Set<string>; detail: string }> {
  const heldKeys = new Set<string>();
  const commands = readCliSurface(kit.dir);
  const bin = binOf(kit.dir, "cli");
  if (!missing.length || !commands || !bin) return { held: 0, heldKeys, detail: !missing.length ? "none needed" : "no cli-surface.json or CLI launcher: not read" };
  const byRoute = new Map(commands.map((command) => [routeOf(command.key), command]));
  const outputs = new Map<string, unknown>();
  const scratch = ctx.scratch("cli-schema");
  const env = kitEnv(identityOf(kit.dir), "http://127.0.0.1:9", scratch);
  for (const param of missing) {
    const command = byRoute.get(routeOf(param.key));
    if (!command) continue;
    if (!outputs.has(param.key)) {
      const result = await runProcess(process.execPath, [bin.path, "schema", ...command.path, "--json"], { env, cwd: scratch, timeoutMs: 30_000 });
      let json: unknown;
      try {
        json = result.exit === 0 ? JSON.parse(result.stdout) : undefined;
      } catch {
        json = undefined;
      }
      outputs.set(param.key, json);
    }
    const flag = command.flags?.find((entry) => entry.field === `${param.in}:${param.name}`)?.flag?.replace(/^--/, "");
    const found = propertySchemas(outputs.get(param.key), new Set([param.name, ...(flag ? [flag] : [])]));
    if (found.some((node) => boundsHeld(param.bounds, node))) heldKeys.add(`${param.key}\0${param.in}\0${param.name}`);
  }
  return { held: heldKeys.size, heldKeys, detail: `${outputs.size} schema commands run` };
}

// ------------------------------------------------------------------------------------------------
// G7-01: the official conformance suite at the pinned commit against each kit's MCP bin with --conformance.

/** The suite's CLI, cloned and built once into <cache>/tools/mcp-conformance/<commit>. */
async function conformanceSuite(ctx: Pr7Context): Promise<string> {
  return ctx.once("conformance-suite", async () => {
    const pin = ctx.gate.conformance;
    const dir = join(ctx.inputs.cacheDir, "tools", "mcp-conformance", pin.commit);
    const entry = join(dir, "dist", "index.js");
    if (existsSync(entry)) return entry;
    const work = `${dir}.work-${process.pid}`;
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true });
    const env = { npm_config_cache: join(ctx.inputs.cacheDir, "tools", "npm-cache"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" };
    const steps: Array<[string, string[]]> = [
      ["git", ["init", "-q"]],
      ["git", ["fetch", "-q", "--depth", "1", pin.repo, pin.commit]],
      ["git", ["checkout", "-q", "FETCH_HEAD"]],
      ["npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]],
      ["npm", ["run", "build"]],
    ];
    for (const [command, args] of steps) {
      ctx.log(`conformance suite: ${command} ${args.join(" ")}`);
      const result = await runProcess(command, args, { cwd: work, env, timeoutMs: 900_000 });
      if (result.exit !== 0) {
        rmSync(work, { recursive: true, force: true });
        throw new CannotScore(`not measured: the conformance suite ${pin.commit.slice(0, 9)} could not be provisioned (${command} ${args[0]} exit ${result.exit}, offline?): ${lastLines(result.stderr || result.stdout)}`);
      }
    }
    if (!existsSync(join(work, "dist", "index.js"))) throw new CannotScore("the conformance suite build wrote no dist/index.js");
    mkdirSync(join(dir, ".."), { recursive: true });
    renameSync(work, dir);
    return entry;
  });
}

/** Resolves when the port accepts a connection, or rejects after ms. */
function waitForPort(port: number, ms: number, exited: () => string | undefined): Promise<void> {
  const until = Date.now() + ms;
  return new Promise((resolveWait, reject) => {
    const attempt = (): void => {
      const why = exited();
      if (why) return reject(new Error(why));
      const socket = connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resolveWait();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > until) reject(new Error(`nothing listened on port ${port} within ${ms} ms`));
        else setTimeout(attempt, 200);
      });
    };
    attempt();
  });
}

interface CheckFile {
  status?: string;
}

export async function conformance(ctx: Pr7Context): Promise<OrgMeasure> {
  const pin = ctx.gate.conformance;
  const kits: KitHandle[] = [];
  for (const specId of ctx.gateKits()) {
    const kit = await ctx.kit(specId);
    if (kit.ok) requireKitFile(kit, "mcp/tools.snapshot.json", "the PR 7 MCP server whose --conformance mode the suite runs against");
    kits.push(kit);
  }
  const suite = await conformanceSuite(ctx);
  const lines: MeasureLine[] = [];
  let failed = 0;
  for (const kit of kits) {
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      failed = Number.NaN;
      continue;
    }
    const bin = mcpLauncher(kit);
    for (const revision of pin.requirements) {
      const port = await freePort();
      const scratch = ctx.scratch(`conformance-${kit.specId}-${revision}`);
      const env = kitEnv(identityOf(kit.dir), "http://127.0.0.1:9", scratch);
      const server = spawn(process.execPath, [bin.path, "--transport", "http", "--host", "127.0.0.1", "--port", String(port), "--conformance"], { env: { ...env, PATH: process.env.PATH ?? "" }, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      let exit: string | undefined;
      server.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      server.once("exit", (code) => (exit = `the server exited ${code}: ${lastLines(stderr)}`));
      try {
        await waitForPort(port, 20_000, () => exit);
        const out = join(scratch, "results");
        const result = await runProcess(process.execPath, [suite, "server", "--url", `http://127.0.0.1:${port}/mcp`, "--requirements", revision, "--output-dir", out], { cwd: scratch, env: ctx.childEnv(scratch), timeoutMs: 900_000 });
        const checks = existsSync(out) ? listFiles(out).filter((rel) => rel.endsWith("checks.json")).flatMap((rel) => JSON.parse(readFileSync(join(out, rel), "utf8")) as CheckFile[]) : [];
        const failures = checks.filter((check) => check.status === "FAILURE").length;
        if (!checks.length) {
          failed = Number.NaN;
          lines.push({ key: `${kit.specId} ${revision}`, n: 0, detail: `the suite wrote no checks (exit ${result.exit}): ${lastLines(result.stderr || result.stdout)}: not met` });
        } else {
          failed += failures;
          lines.push({ key: `${kit.specId} ${revision}`, n: checks.length, value: failures, detail: `${failures} of ${checks.length} checks failed, exit ${result.exit}` });
        }
      } catch (error) {
        failed = Number.NaN;
        lines.push({ key: `${kit.specId} ${revision}`, n: 0, detail: `${error instanceof Error ? error.message : String(error)}: not met` });
      } finally {
        server.kill("SIGTERM");
      }
    }
  }
  return count(failed, lines, [`suite ${pin.repo} at ${pin.commit.slice(0, 9)} (${pin.version})`, ...ctx.subsetNotes()]);
}

