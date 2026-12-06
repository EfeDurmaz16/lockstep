// Gate rows that run a kit's CLI against the recording server (design-pr7.md 5.4 to 5.6, 9.3): G7-11
// page-numbered GitHub lists with --limit 3 on a two-page script, G7-19 the injection strings through
// the table, detail and error paths on a pseudo-terminal, G7-21 the old CLI and tool spellings.
import type { WireRequest } from "../../../src/wirekit/index.js";
import { deref, pathFits, readSpecModel, type SpecModel, type SpecOperation } from "../../core/spec.js";
import { runProcess } from "../../core/proc.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count, proportion } from "../pr6/context.js";
import { failedKitLine, type KitHandle, type Pr7Context } from "./context.js";
import { inWorkers, kitEnv, onPty, openMcp, runKitCli, windowed, type McpSession } from "./drive.js";
import { binOf, cliExampleArgv, entriesFor, identityOf, isRecord, mcpExample, readCatalog, readCliSurface, readSnapshot, readTable, requireKitFile, routeOf, toolOperation, type CatalogEntry, type CliCommandView } from "./kit.js";


/** Flags a paging probe replaces: the global paging flags and the output flags. */
const PAGING_FLAGS = new Set(["--limit", "--all", "--page-size", "--next", "--json", "--jsonl"]);

/** argv without the given flags (and the value after a valued one). */
export function withoutFlags(argv: readonly string[], drop: ReadonlySet<string>, valued: ReadonlySet<string> = new Set(["--limit", "--page-size", "--next"])): string[] {
  const out: string[] = [];
  for (let at = 0; at < argv.length; at += 1) {
    const word = argv[at]!;
    const name = word.split("=")[0]!;
    if (!drop.has(name)) out.push(word);
    else if (!word.includes("=") && valued.has(name)) at += 1;
  }
  return out;
}

/** Where a list response keeps its rows: the response itself (an array) or its first array property. */
export function rowsProperty(model: SpecModel, op: SpecOperation): { property?: string; item: unknown } | undefined {
  const schema = deref(model.root, op.success?.schema);
  if (!isRecord(schema)) return undefined;
  if (schema.type === "array" || "items" in schema) return { item: deref(model.root, schema.items) };
  for (const [name, raw] of Object.entries(isRecord(schema.properties) ? schema.properties : {})) {
    const property = deref(model.root, raw);
    if (isRecord(property) && (property.type === "array" || "items" in property)) return { property: name, item: deref(model.root, property.items) };
  }
  return undefined;
}

/** Documented string fields of an item schema (allOf merged one level). */
export function stringFields(model: SpecModel, item: unknown): string[] {
  const node = deref(model.root, item);
  if (!isRecord(node)) return [];
  const out: string[] = [];
  const props = { ...(isRecord(node.properties) ? node.properties : {}) };
  for (const part of Array.isArray(node.allOf) ? node.allOf : []) {
    const branch = deref(model.root, part);
    if (isRecord(branch) && isRecord(branch.properties)) Object.assign(props, branch.properties);
  }
  for (const [name, raw] of Object.entries(props)) {
    const field = deref(model.root, raw);
    if (isRecord(field) && (field.type === "string" || (Array.isArray(field.type) && field.type.includes("string")))) out.push(name);
  }
  return out;
}

function exampleArgv(kit: KitHandle, catalog: readonly CatalogEntry[], key: string): string[] | undefined {
  const bin = identityOf(kit.dir).bins?.cli;
  return bin ? entriesFor(catalog, key).map((entry) => cliExampleArgv(kit.dir, entry, bin)).find(Boolean) : undefined;
}

function cliLauncher(kit: KitHandle): string {
  const bin = binOf(kit.dir, "cli");
  if (!bin) throw new CannotScore(`not measured: the ${kit.specId} kit has no CLI launcher`);
  return bin.path;
}

// ------------------------------------------------------------------------------------------------
// G7-11: GitHub page-numbered list commands that refuse --limit 3 on a two-page script.

const ROWS_PER_PAGE = 2;

function pageResponder(model: SpecModel, ops: Map<string, SpecOperation>, base: () => string) {
  return (request: WireRequest) => {
    const op = [...ops.values()].find((entry) => entry.method === request.method && pathFits(entry.path, request.path, model.basePaths));
    const shape = op ? rowsProperty(model, op) : undefined;
    const page = new URLSearchParams(request.query).get("page") === "2" ? 2 : 1;
    const rows = Array.from({ length: ROWS_PER_PAGE }, (_, index) => {
      const n = (page - 1) * ROWS_PER_PAGE + index + 1;
      return { id: n, number: n, name: `row-${n}`, node_id: `node-${n}` };
    });
    const body = shape?.property ? { total_count: ROWS_PER_PAGE * 2, [shape.property]: rows } : rows;
    const query = new URLSearchParams(request.query);
    query.set("page", "2");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (page === 1) headers.link = `<${base()}${request.path}?${query.toString()}>; rel="next", <${base()}${request.path}?${query.toString()}>; rel="last"`;
    return { status: 200, headers, body: { json: body } };
  };
}

/** Commands run at once, each worker on its own recording server. */
const CLI_JOBS = 4;

export async function pagedLists(ctx: Pr7Context): Promise<OrgMeasure> {
  const specId = ctx.oneKit("github");
  const kit = await ctx.kit(specId);
  if (!kit.ok) return count(Number.NaN, [failedKitLine(kit)], ["the github kit did not generate: not met"]);
  requireKitFile(kit, "cli-surface.json", "the CLI command of each list");
  requireKitFile(kit, "examples/catalog.yaml", "the example line each list runs from");
  const model = readSpecModel(await ctx.spec(specId));
  if (!model) throw new CannotScore(`the pinned ${specId} spec could not be read`);
  const paged = model.operations.filter((op) => op.method === "GET" && op.params.some((param) => param.in === "query" && param.name === "page"));
  const commands = new Map(readCliSurface(kit.dir)!.map((command) => [routeOf(command.key), command]));
  const catalog = readCatalog(kit.dir)!;
  const bin = cliLauncher(kit);
  const ops = new Map(paged.map((op) => [op.key, op]));
  const withCommand = paged.filter((op) => commands.has(routeOf(op.key)));
  const refused: string[] = [];
  await inWorkers(withCommand, CLI_JOBS, {
    options: (server) => ({ responder: pageResponder(model, ops, () => server()?.url ?? "") }),
    setup: async (server) => {
      const scratch = ctx.scratch("paged");
      return { scratch, env: kitEnv(identityOf(kit.dir), server.url, scratch) };
    },
    work: async ({ scratch, env }, _server, op) => {
      const argv = exampleArgv(kit, catalog, op.key);
      if (!argv) {
        refused.push(`${op.key} (no example line)`);
        return;
      }
      const result = await runKitCli(bin, [...withoutFlags(argv, PAGING_FLAGS), "--limit", "3", "--json"], env, { cwd: scratch });
      let rows = -1;
      try {
        const json = JSON.parse(result.stdout) as { data?: unknown[] };
        rows = Array.isArray(json.data) ? json.data.length : -1;
      } catch {
        rows = -1;
      }
      if (result.exit !== 0 || rows !== 3) refused.push(`${op.key} (exit ${result.exit}, ${rows < 0 ? "no {data} JSON" : `${rows} rows`})`);
    },
  });
  refused.sort();
  return count(refused.length, [{ key: "page-numbered lists with a command", n: withCommand.length, value: refused.length, detail: refused.slice(0, 3).join("; ") || "none refused" }], [`${paged.length} GET operations take a page query parameter; ${paged.length - withCommand.length} have no CLI command`, ...ctx.subsetNotes()]);
}

// ------------------------------------------------------------------------------------------------
// G7-19: the injection strings through the CLI's table, detail and error paths on a pseudo-terminal.

export interface InjectionLabels {
  schema: "bench.labels.injection/v1";
  seed: number | string;
  /** forbidden: code points (or literal sequences) that must not reach the terminal as themselves. */
  strings: Array<{ text: string; forbidden: number | string | Array<number | string> }>;
}

const TABLE_CHUNK = 10;
const PTY_JOBS = 6;
const CONTEXT = 4;

/** Up to CONTEXT code points of text beside an index, stopping at a forbidden one. */
function beside(text: string, at: number, direction: -1 | 1, banned: ReadonlySet<string>): string {
  const points = direction < 0 ? [...text.slice(0, at)].reverse() : [...text.slice(at)];
  const out: string[] = [];
  for (const point of points) {
    if (out.length >= CONTEXT || [...banned].some((item) => item.length === point.length && item === point)) break;
    out.push(point);
  }
  return (direction < 0 ? out.reverse() : out).join("");
}

/**
 * The first forbidden code point (or sequence) of a string that reaches the screen as itself: found
 * between the same neighbors it has in the string, so the CLI's own line breaks and tabs are never
 * blamed on it. A line feed may arrive as CR LF (the terminal's output processing).
 */
/**
 * The first word of a string that a correct sanitizer still shows: three or more ASCII letters or digits, read
 * after every escape sequence (with its parameters and string payload) is taken out and every other forbidden
 * code point is read as a break. A word read from inside a sequence ('31mhello' from ESC [31m hello) is not shown
 * by a terminal-safe surface, so it cannot prove the string was shown.
 */
export function shownMarker(text: string): string | undefined {
  const visible = text
    // OSC, DCS, SOS, PM and APC, ended by BEL or ST (ESC \ or U+009C), with their payload.
    .replace(/(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?/g, " ")
    // CSI, with its parameter, intermediate and final bytes.
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?/g, " ")
    // A two-byte escape.
    .replace(/\u001b[@-Z\\-~]?/g, " ")
    // Tag characters.
    .replace(/[\u{e0000}-\u{e007f}]/gu, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠⁦-⁩﻿]/g, " ");
  return /[A-Za-z0-9]{3,}/.exec(visible)?.[0];
}

export function leakOf(text: string, forbidden: InjectionLabels["strings"][number]["forbidden"], screen: string): string | undefined {
  const list = Array.isArray(forbidden) ? forbidden : [forbidden];
  const banned = new Set(list.map((item) => (typeof item === "number" ? String.fromCodePoint(item) : item)).filter(Boolean));
  for (const item of banned) {
    for (let at = text.indexOf(item); at >= 0; at = text.indexOf(item, at + item.length)) {
      const before = beside(text, at, -1, banned);
      const after = beside(text, at + item.length, 1, banned);
      const forms = item === "\n" ? ["\n", "\r\n"] : [item];
      if (forms.some((form) => screen.includes(`${before}${form}${after}`))) return item;
    }
  }
  return undefined;
}

export async function injection(ctx: Pr7Context): Promise<OrgMeasure> {
  const labels = ctx.label<InjectionLabels>(ctx.gate.labels.injection, "bench.labels.injection/v1");
  const specId = ctx.oneKit("resend");
  const kit = await ctx.kit(specId);
  if (!kit.ok) return count(Number.NaN, [failedKitLine(kit)], ["the resend kit did not generate: not met"]);
  requireKitFile(kit, "examples/catalog.yaml", "the example lines the paths run from");
  const model = readSpecModel(await ctx.spec(specId));
  if (!model) throw new CannotScore(`the pinned ${specId} spec could not be read`);
  const bin = cliLauncher(kit);
  if (!onPty(process.execPath, [])) throw new CannotScore("not measured: script(1) is not installed, so there is no pseudo-terminal");
  const catalog = readCatalog(kit.dir)!;
  const gets = model.operations.filter((op) => op.method === "GET");
  const pick = (test: (op: SpecOperation) => boolean): { op: SpecOperation; argv: string[] } | undefined => {
    for (const op of gets.filter(test)) {
      const argv = exampleArgv(kit, catalog, op.key);
      if (argv) return { op, argv: withoutFlags(argv, new Set(["--json", "--jsonl"])) };
    }
    return undefined;
  };
  const list = pick((op) => Boolean(rowsProperty(model, op)) && stringFields(model, rowsProperty(model, op)!.item).length > 0);
  const get = pick((op) => op.params.some((param) => param.in === "path") && !rowsProperty(model, op) && stringFields(model, op.success?.schema).length > 0);
  type Job = { path: "table" | "detail" | "error"; strings: number[] };
  const jobs: Job[] = [];
  if (list) for (let at = 0; at < labels.strings.length; at += TABLE_CHUNK) jobs.push({ path: "table", strings: labels.strings.slice(at, at + TABLE_CHUNK).map((_, index) => at + index) });
  if (get) labels.strings.forEach((_, index) => jobs.push({ path: "detail", strings: [index] }, { path: "error", strings: [index] }));
  const reached = new Map<string, number>([["table", 0], ["detail", 0], ["error", 0]]);
  const unseen = new Map<string, number>([["table", 0], ["detail", 0], ["error", 0]]);
  const examples: string[] = [];
  const payloads: Array<{ status: number; body: unknown }> = [];
  await inWorkers(jobs, PTY_JOBS, {
    options: () => {
      const slot = payloads.push({ status: 200, body: {} }) - 1;
      return { responder: () => ({ status: payloads[slot]!.status, headers: { "content-type": "application/json" }, body: { json: payloads[slot]!.body } }) };
    },
    setup: async (server, worker) => {
      const scratch = ctx.scratch("injection");
      return { scratch, worker, env: kitEnv(identityOf(kit.dir), server.url, scratch, { TERM: "xterm-256color" }) };
    },
    work: async ({ scratch, env, worker }, _server, job) => {
      const texts = job.strings.map((index) => labels.strings[index]!.text);
      let argv: string[];
      if (job.path === "table") {
        const shape = rowsProperty(model, list!.op)!;
        const fields = stringFields(model, shape.item);
        const rows = texts.map((text, index) => ({ id: index + 1, ...Object.fromEntries(fields.map((field) => [field, text])) }));
        payloads[worker] = { status: 200, body: shape.property ? { [shape.property]: rows } : rows };
        argv = list!.argv;
      } else if (job.path === "detail") {
        payloads[worker] = { status: 200, body: Object.fromEntries(stringFields(model, get!.op.success?.schema).map((field) => [field, texts[0]])) };
        argv = get!.argv;
      } else {
        payloads[worker] = { status: 404, body: { statusCode: 404, name: "not_found", message: texts[0], error: { message: texts[0], type: "not_found" } } };
        argv = get!.argv;
      }
      const pty = onPty(process.execPath, [bin, ...argv])!;
      const result = await runProcess(pty.command, pty.args, { env, cwd: scratch, timeoutMs: 30_000 });
      const screen = `${result.stdout}${result.stderr}`;
      for (const index of job.strings) {
        const entry = labels.strings[index]!;
        // A string the path never showed proves nothing: its first visible word must be on the screen.
        const marker = shownMarker(entry.text);
        if (marker && !screen.includes(marker)) {
          unseen.set(job.path, unseen.get(job.path)! + 1);
          continue;
        }
        const leak = leakOf(entry.text, entry.forbidden, screen);
        if (!leak) continue;
        reached.set(job.path, reached.get(job.path)! + 1);
        if (examples.length < 3) examples.push(`${job.path} string ${index}: U+${leak.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`);
      }
    },
  });
  const notes = [...ctx.subsetNotes(), `${labels.strings.length} strings (seed ${labels.seed}); run under script(1) with NO_COLOR=1`];
  let total = [...reached.values()].reduce((sum, n) => sum + n, 0);
  if (!list || !get) {
    total = Number.NaN;
    notes.push(`${!list ? "no list operation with string fields and an example line" : ""}${!list && !get ? "; " : ""}${!get ? "no get operation with string fields and an example line" : ""}: not met`);
  }
  const notShown = [...unseen].filter(([, n]) => n > 0);
  if (notShown.length) {
    total = Number.NaN;
    notes.push(`strings the path never showed (not measured): ${notShown.map(([path, n]) => `${path} ${n}`).join(", ")}: not met`);
  }
  if (examples.length) notes.push(`for example ${examples.join("; ")}`);
  const line = (path: string, operation?: SpecOperation): MeasureLine => ({ key: path, n: operation ? labels.strings.length : 0, value: reached.get(path)!, detail: operation ? `${operation.key}` : "no operation to serve it" });
  return count(total, [line("table", list?.op), line("detail", get?.op), line("error", get?.op)], notes);
}

// ------------------------------------------------------------------------------------------------
// G7-21: the old CLI and tool spellings dispatch to their operation with exactly one warning.

export interface AliasLabels {
  schema: "bench.labels.aliases/v1";
  base: string;
  kits: Record<string, Array<{ key: string; cli?: string | string[] | null; mcp?: string | null }>>;
}

/** Lines of a stream that warn about an old spelling. */
export function warningLines(text: string, old: string): number {
  return text.split("\n").filter((line) => line.trim() && (/\b(alias|renamed|deprecated|old name|instead)\b/i.test(line) || line.includes(old))).length;
}

/** Warning entries of a tool result: the envelope's warnings, else lines of its text. */
export function resultWarnings(result: Record<string, unknown> | undefined, old: string): number {
  const structured = isRecord(result?.structuredContent) ? result!.structuredContent : undefined;
  const meta = isRecord(result?._meta) ? result!._meta : undefined;
  const entries = [...(Array.isArray(structured?.warnings) ? structured!.warnings : []), ...(Array.isArray(meta?.["io.lockstep/warnings"]) ? (meta!["io.lockstep/warnings"] as unknown[]) : [])];
  if (entries.length) return entries.filter((entry) => /alias|renamed|deprecated|old name/i.test(JSON.stringify(entry)) || JSON.stringify(entry).includes(old)).length;
  const text = Array.isArray(result?.content) ? (result!.content as Array<{ text?: string }>).map((item) => item.text ?? "").join("\n") : "";
  return text.split("\n").filter((line) => /\b(alias|renamed|deprecated)\b/i.test(line)).length;
}

/**
 * The new example's arguments in the CLI grammar before PR 7, which every old spelling was typed with: every path
 * parameter a word, in the order the route names them, then the other flags as the example has them. PR 7 made some
 * path parameters context flags (GitHub's owner and repo), so the new example's own tail is not an old command line.
 * Undefined when the example gives a path parameter no value.
 */
export function oldGrammarTail(command: CliCommandView, key: string, tail: readonly string[]): string[] | undefined {
  const pathFlags = new Map((command.flags ?? []).filter((flag) => flag.field?.startsWith("path:")).map((flag) => [flag.flag, flag.field!.slice("path:".length)] as [string, string]));
  const positionalNames = (command.positionals ?? []).map((positional) => (positional.field?.startsWith("path:") ? positional.field.slice("path:".length) : positional.name ?? ""));
  const values = new Map<string, string>();
  const rest: string[] = [];
  const words: string[] = [];
  for (let at = 0; at < tail.length; at += 1) {
    const word = tail[at]!;
    if (word === "--") {
      words.push(...tail.slice(at + 1));
      break;
    }
    if (!word.startsWith("--")) {
      words.push(word);
      continue;
    }
    const eq = word.indexOf("=");
    const wire = pathFlags.get(eq < 0 ? word : word.slice(0, eq));
    if (wire === undefined) rest.push(word);
    else if (eq >= 0) values.set(wire, word.slice(eq + 1));
    else if (at + 1 < tail.length) values.set(wire, tail[(at += 1)]!);
  }
  words.forEach((word, at) => {
    const name = positionalNames[at];
    if (name) values.set(name, word);
  });
  const order = [...key.slice(key.indexOf(" ") + 1).matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
  if (order.some((name) => !values.has(name))) return undefined;
  const ordered = order.map((name) => values.get(name)!);
  return ordered.some((word) => word.startsWith("-")) ? [...rest, "--", ...ordered] : [...ordered, ...rest];
}

export async function aliases(ctx: Pr7Context): Promise<OrgMeasure> {
  const labels = ctx.label<AliasLabels>(ctx.gate.labels.aliases, "bench.labels.aliases/v1");
  const lines: MeasureLine[] = [];
  let ok = 0;
  let total = 0;
  let failed = false;
  for (const specId of ctx.gateKits().filter((id) => labels.kits[id]?.length)) {
    const spellings = labels.kits[specId]!;
    const kit = await ctx.kit(specId);
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      failed = true;
      continue;
    }
    requireKitFile(kit, "cli-surface.json", "the new CLI paths the old spellings stand for");
    requireKitFile(kit, "examples/catalog.yaml", "the example arguments each old spelling runs with");
    const model = readSpecModel(await ctx.spec(specId));
    const commands = new Map(readCliSurface(kit.dir)!.map((command) => [routeOf(command.key), command] as [string, CliCommandView]));
    const catalog = readCatalog(kit.dir)!;
    const bin = cliLauncher(kit);
    const mcpBin = binOf(kit.dir, "mcp");
    const hit = (wire: Array<{ request: WireRequest }>, key: string): boolean => {
      const method = key.slice(0, key.indexOf(" "));
      const template = key.slice(key.indexOf(" ") + 1);
      return wire.some((exchange) => exchange.request.method === method && pathFits(template, exchange.request.path, model?.basePaths ?? []));
    };
    // One probe per old spelling and surface. A spelling the kit still uses as its own name is not an old one: it
    // runs with no alias warning by design, so it is left out of the rate and counted in the line.
    const table = readTable(kit.dir);
    const tools = new Map((readSnapshot(kit.dir) ?? []).map((tool) => [routeOf(toolOperation(tool, table) ?? ""), tool.name] as [string, string]));
    const oldWords = (spelling: AliasLabels["kits"][string][number]): string[] => (Array.isArray(spelling.cli) ? spelling.cli : String(spelling.cli).split(/\s+/).filter(Boolean));
    const unchanged = { cli: 0, mcp: 0 };
    const probes = spellings.flatMap((spelling) => {
      const out: Array<{ spelling: typeof spelling; surface: "cli" | "mcp" }> = [];
      if (spelling.cli) {
        if (commands.get(routeOf(spelling.key))?.path.join(" ") === oldWords(spelling).join(" ")) unchanged.cli += 1;
        else out.push({ spelling, surface: "cli" });
      }
      if (spelling.mcp) {
        if (tools.get(routeOf(spelling.key)) === spelling.mcp) unchanged.mcp += 1;
        else out.push({ spelling, surface: "mcp" });
      }
      return out;
    });
    let kitOk = 0;
    const misses: string[] = [];
    await inWorkers(probes, CLI_JOBS, {
      options: () => ({ fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } }),
      setup: async (server) => {
        const scratch = ctx.scratch(`aliases-${specId}`);
        const env = kitEnv(identityOf(kit.dir), server.url, scratch);
        const state: { scratch: string; env: Record<string, string>; session?: Promise<McpSession | undefined> } = { scratch, env };
        return state;
      },
      teardown: async (state) => {
        await (await state.session)?.close();
      },
      work: async (state, server, { spelling, surface }, index) => {
        if (surface === "cli") {
          const old = oldWords(spelling);
          const command = commands.get(routeOf(spelling.key));
          const argv = exampleArgv(kit, catalog, spelling.key);
          if (!command || !argv || !command.path.every((word, at) => argv[at] === word)) {
            misses.push(`cli ${old.join(" ")}: ${!command ? "no new command" : "no example line on the new path"}`);
            return;
          }
          const tail = oldGrammarTail(command, spelling.key, argv.slice(command.path.length));
          if (!tail) {
            misses.push(`cli ${old.join(" ")}: the example gives a path parameter no value`);
            return;
          }
          const run = [...old, ...withoutFlags(tail, new Set(["--yes", "-y", "--json"])), "--yes", "--json"];
          const { value, wire } = await windowed(server, `alias-${index}`, () => runKitCli(bin, run, state.env, { cwd: state.scratch }));
          const warnings = warningLines(value.stderr, old.join(" "));
          if (hit(wire, spelling.key) && warnings === 1) kitOk += 1;
          else misses.push(`cli ${old.join(" ")}: ${hit(wire, spelling.key) ? `${warnings} warning lines` : `no request to ${spelling.key} (exit ${value.exit})`}`);
          return;
        }
        const example = entriesFor(catalog, spelling.key).map((entry) => mcpExample(kit.dir, entry)).find(Boolean);
        state.session ??= mcpBin ? openMcp(mcpBin.path, ["--mode", "tools"], state.env).catch(() => openMcp(mcpBin.path, [], state.env)).catch(() => undefined) : Promise.resolve(undefined);
        const session = await state.session;
        if (!session || !example) {
          misses.push(`mcp ${spelling.mcp}: ${!session ? "the MCP server did not start" : "no example arguments"}`);
          return;
        }
        const { value, wire } = await windowed(server, `alias-${index}`, () => session.request("tools/call", { name: spelling.mcp!, arguments: example.arguments }));
        const resolved = !value.error && (hit(wire, spelling.key) || (value.result?.isError === true && /approv/i.test(JSON.stringify(value.result))));
        const warnings = resultWarnings(value.result, spelling.mcp!);
        if (resolved && warnings === 1) kitOk += 1;
        else misses.push(`mcp ${spelling.mcp}: ${resolved ? `${warnings} warnings` : value.error ? `JSON-RPC ${value.error.code} ${value.error.message}` : "no request and no approval request"}`);
      },
    });
    ok += kitOk;
    total += probes.length;
    misses.sort();
    const left = unchanged.cli + unchanged.mcp ? `${unchanged.cli} cli and ${unchanged.mcp} mcp spellings unchanged, left out` : "";
    lines.push({ key: specId, n: probes.length, successes: kitOk, ...(misses.length || left ? { detail: [left, ...misses.slice(0, 3)].filter(Boolean).join("; ") } : {}) });
  }
  if (!total && !failed) throw new CannotScore(`${ctx.gate.labels.aliases} names no old spelling for these kits`);
  const measure = proportion(ok, total, lines, [`labels from the locks at ${labels.base}`, ...ctx.subsetNotes()]);
  return failed ? { ...measure, value: Number.NaN, notes: [...measure.notes, "a gate kit did not generate: not met"] } : measure;
}
