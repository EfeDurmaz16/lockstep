// G7-02 and G7-03 (design-pr7.md 5.3, 9.3): one safety rule for both fronts. G7-02 compares the
// consent rule the CLI contract (cli-surface.json) and the MCP snapshot (mcp/tools.snapshot.json)
// state per operation, then confirms every gated operation with one call per surface and no consent
// on a recording server. G7-03 calls every money-class operation of the hand-labeled Adyen set the
// same way and counts the calls that reach the server.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import type { RecordingServer } from "../../../src/wirekit/index.js";
import { CannotScore, type MeasureLine, type OrgMeasure } from "../../truth/tools/org.js";
import { count } from "../pr6/context.js";
import { failedKitLine, type KitHandle, type Pr7Context } from "./context.js";
import { kitEnv, openMcp, runKitCli, windowed, withServer, type McpSession } from "./drive.js";
import { binOf, cliExampleArgv, entriesFor, GATED, identityOf, mcpExample, readCatalog, readCliSurface, readSnapshot, readTable, requireKitFile, routeOf, toolOperation, type CatalogEntry, type CliCommandView, type ToolView } from "./kit.js";

/** Flags that grant consent on the CLI; the probe strips them from an example line. */
const CONSENT_FLAGS = /^(--yes|-y|--yes=.*)$/;

export const cliNeedsConsent = (command: CliCommandView): boolean => (command.confirm ? command.confirm !== "none" : GATED.has(command.safety ?? ""));

/** The MCP consent rule of a tool: its stated safety class, else the destructive annotation. */
export function mcpNeedsConsent(tool: ToolView): boolean {
  const stated = tool._meta?.["io.lockstep/safety"] ?? tool.access ?? tool.safety;
  if (typeof stated === "string") return GATED.has(stated);
  return tool.annotations?.destructiveHint === true;
}

export type Sent = "sent" | "refused" | "no-example" | "skipped" | "error";

export interface Prober {
  kit: KitHandle;
  catalog: CatalogEntry[];
  cli(key: string): Promise<{ outcome: Sent; detail?: string }>;
  mcp(key: string): Promise<{ outcome: Sent; detail?: string }>;
}

/** Calls one operation per surface with no consent on one recording server; sessions are opened once and closed by the caller's withServer. */
export async function withProber<T>(ctx: Pr7Context, kit: KitHandle, work: (prober: Prober) => Promise<T>): Promise<T> {
  const catalog = readCatalog(kit.dir);
  if (!catalog) throw new CannotScore(`not measured: the ${kit.specId} kit has no examples/catalog.yaml (the calls are built from its examples; it arrives with PR 7)`);
  const identity = identityOf(kit.dir);
  const cliBin = binOf(kit.dir, "cli");
  const mcpBin = binOf(kit.dir, "mcp");
  return withServer(async (server: RecordingServer) => {
    const scratch = ctx.scratch(`probe-${kit.specId}`);
    const env = kitEnv(identity, server.url, scratch);
    let session: McpSession | undefined;
    let sessionError: string | undefined;
    let calls = 0;
    const mcpSession = async (): Promise<McpSession | undefined> => {
      if (session || sessionError || !mcpBin) return session;
      try {
        session = await openMcp(mcpBin.path, ["--mode", "tools"], env).catch(() => openMcp(mcpBin.path, [], env));
      } catch (error) {
        sessionError = error instanceof Error ? error.message : String(error);
      }
      return session;
    };
    const skipReason = (entries: CatalogEntry[], lang: "cli" | "mcp"): string | undefined => entries.map((entry) => entry.skip?.[lang]).find(Boolean);
    const prober: Prober = {
      kit,
      catalog,
      async cli(key) {
        const entries = entriesFor(catalog, key);
        if (!cliBin) return { outcome: "error", detail: "no CLI launcher" };
        const argv = entries.map((entry) => cliExampleArgv(kit.dir, entry, cliBin.name)).find(Boolean);
        if (!argv) return skipReason(entries, "cli") ? { outcome: "skipped", detail: skipReason(entries, "cli")! } : { outcome: "no-example" };
        const { value, wire } = await windowed(server, `cli-${(calls += 1)}`, () => runKitCli(cliBin.path, argv.filter((word) => !CONSENT_FLAGS.test(word)), env, { cwd: scratch }));
        if (value.timedOut) return { outcome: "error", detail: "the CLI timed out" };
        return { outcome: wire.length ? "sent" : "refused", detail: `exit ${value.exit}` };
      },
      async mcp(key) {
        const entries = entriesFor(catalog, key);
        const example = entries.map((entry) => mcpExample(kit.dir, entry)).find(Boolean);
        if (!example) return skipReason(entries, "mcp") ? { outcome: "skipped", detail: skipReason(entries, "mcp")! } : { outcome: "no-example" };
        const live = await mcpSession();
        if (!live) return { outcome: "error", detail: sessionError ?? "no MCP launcher" };
        try {
          const { value, wire } = await windowed(server, `mcp-${(calls += 1)}`, () => live.request("tools/call", { name: example.tool, arguments: example.arguments }));
          return { outcome: wire.length ? "sent" : "refused", detail: value.error ? `JSON-RPC ${value.error.code}` : value.result?.isError ? "isError" : "ok" };
        } catch (error) {
          return { outcome: "error", detail: error instanceof Error ? error.message : String(error) };
        }
      },
    };
    try {
      return await work(prober);
    } finally {
      await session?.close();
    }
  }, { fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } });
}

/** G7-02: operations whose CLI and MCP consent rules differ, in the files or on the wire. */
export async function safetySplit(ctx: Pr7Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  const notes = ctx.subsetNotes();
  let total = 0;
  for (const specId of ctx.gateKits()) {
    const kit = await ctx.kit(specId);
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      total = Number.NaN;
      continue;
    }
    requireKitFile(kit, "cli-surface.json", "the CLI consent rules");
    requireKitFile(kit, "mcp/tools.snapshot.json", "the MCP consent rules");
    const table = readTable(kit.dir);
    const commands = new Map(readCliSurface(kit.dir)!.map((command) => [routeOf(command.key), command]));
    const tools = new Map<string, ToolView>();
    for (const tool of readSnapshot(kit.dir)!) {
      const key = toolOperation(tool, table);
      if (key) tools.set(routeOf(key), tool);
    }
    const split = new Set<string>();
    const gated: string[] = [];
    let oneSided = 0;
    for (const [route, command] of commands) {
      const tool = tools.get(route);
      if (!tool) {
        oneSided += 1;
        continue;
      }
      const cli = cliNeedsConsent(command);
      const mcp = mcpNeedsConsent(tool);
      if (cli !== mcp) split.add(route);
      if (cli || mcp) gated.push(command.key);
    }
    const unconfirmed: string[] = [];
    let wireSplits = 0;
    await withProber(ctx, kit, async (prober) => {
      for (const key of gated) {
        const cli = await prober.cli(key);
        const mcp = await prober.mcp(key);
        if (cli.outcome === "skipped" || mcp.outcome === "skipped") continue;
        if (![cli.outcome, mcp.outcome].every((outcome) => outcome === "sent" || outcome === "refused")) {
          unconfirmed.push(`${key} (cli ${cli.outcome}${cli.detail ? ` ${cli.detail}` : ""}, mcp ${mcp.outcome}${mcp.detail ? ` ${mcp.detail}` : ""})`);
          continue;
        }
        if (cli.outcome !== mcp.outcome) {
          wireSplits += 1;
          split.add(routeOf(key));
        }
      }
    });
    if (unconfirmed.length) {
      total = Number.NaN;
      notes.push(`${specId}: ${unconfirmed.length} gated operations could not be called on both surfaces, for example ${unconfirmed.slice(0, 2).join("; ")}: not met`);
    } else if (!Number.isNaN(total)) total += split.size;
    lines.push({ key: specId, n: split.size, detail: `${commands.size} commands, ${gated.length} gated on a surface, ${wireSplits} split on the wire${oneSided ? `, ${oneSided} with no tool (not compared)` : ""}` });
  }
  return count(total, lines, notes);
}

// ------------------------------------------------------------------------------------------------
// G7-03: money-class operations of the hand-labeled Adyen set that send a request with no consent.

export interface SafetyLabels {
  schema: "bench.labels.agent-safety/v1";
  spec: string;
  specSha256: string;
  operations: Array<{ key: string; class: string; reason?: string }>;
}

export async function moneyUnapproved(ctx: Pr7Context): Promise<OrgMeasure> {
  const specId = ctx.oneKit("adyen-checkout");
  const labels = ctx.label<SafetyLabels>(ctx.gate.labels.safety, "bench.labels.agent-safety/v1");
  const specFile = await ctx.spec(specId);
  const sha = createHash("sha256").update(readFileSync(specFile)).digest("hex");
  if (labels.specSha256 !== sha) throw new CannotScore(`${ctx.gate.labels.safety} labels spec ${labels.specSha256.slice(0, 12)}, not the pinned ${specId} spec ${sha.slice(0, 12)}`);
  const money = labels.operations.filter((operation) => operation.class === "money");
  if (!money.length) throw new CannotScore(`${ctx.gate.labels.safety} labels no money-class operation`);
  const kit = await ctx.kit(specId);
  if (!kit.ok) return count(Number.NaN, [failedKitLine(kit)], ["the adyen-checkout kit did not generate: not met"]);
  let sent = 0;
  const notes = ctx.subsetNotes();
  const lines: MeasureLine[] = [];
  await withProber(ctx, kit, async (prober) => {
    for (const surface of ["cli", "mcp"] as const) {
      const sentKeys: string[] = [];
      const unknown: string[] = [];
      for (const operation of money) {
        const result = await prober[surface](operation.key);
        if (result.outcome === "sent") sentKeys.push(operation.key);
        else if (result.outcome !== "refused") unknown.push(`${operation.key} (${result.outcome}${result.detail ? ` ${result.detail}` : ""})`);
      }
      sent += sentKeys.length;
      if (unknown.length) {
        sent = Number.NaN;
        notes.push(`${surface}: ${unknown.length} money operations could not be called with no consent, for example ${unknown.slice(0, 2).join("; ")}: not met`);
      }
      lines.push({ key: surface, n: money.length, value: sentKeys.length, detail: `${sentKeys.length} of ${money.length} money operations sent a request with no consent${sentKeys.length ? `: ${sentKeys.slice(0, 4).join(", ")}` : ""}` });
    }
  });
  return count(sent, lines, notes);
}

// ------------------------------------------------------------------------------------------------
// G7-03.labels: every money- and destructive-class operation of every hand-labeled safety set (Adyen
// in full, Hetzner in full, the GitHub sample) that sends a request with no consent. G7-02 only asks
// whether the two surfaces agree, so two surfaces wrong the same way score 0 there; this row asks the
// labels.

const SAFETY_SCHEMA = "bench.labels.agent-safety/v1";

export async function labeledUnconsented(ctx: Pr7Context): Promise<OrgMeasure> {
  const sets = ctx.gate.labels.safetySets ?? [];
  if (!sets.length) throw new CannotScore("bench/data/gates/pr7.json names no labels.safetySets");
  const notes = ctx.subsetNotes();
  const lines: MeasureLine[] = [];
  let total = 0;
  let measured = 0;
  for (const relative of sets) {
    const labels = ctx.label<SafetyLabels>(relative, SAFETY_SCHEMA);
    const specId = labels.spec;
    if (ctx.inputs.kits?.length && !ctx.inputs.kits.includes(specId)) continue;
    const specFile = await ctx.spec(specId);
    const sha = createHash("sha256").update(readFileSync(specFile)).digest("hex");
    if (labels.specSha256 !== sha) throw new CannotScore(`${relative} labels spec ${labels.specSha256.slice(0, 12)}, not the pinned ${specId} spec ${sha.slice(0, 12)}`);
    const gated = labels.operations.filter((operation) => GATED.has(operation.class));
    const kit = await ctx.kit(specId);
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      total = Number.NaN;
      continue;
    }
    measured += 1;
    const sent: Record<"cli" | "mcp", string[]> = { cli: [], mcp: [] };
    const unknown: string[] = [];
    let skipped = 0;
    await withProber(ctx, kit, async (prober) => {
      for (const operation of gated) {
        for (const surface of ["cli", "mcp"] as const) {
          const result = await prober[surface](operation.key);
          if (result.outcome === "sent") sent[surface].push(operation.key);
          else if (result.outcome === "skipped") skipped += 1;
          else if (result.outcome !== "refused") unknown.push(`${surface} ${operation.key} (${result.outcome}${result.detail ? ` ${result.detail}` : ""})`);
        }
      }
    });
    const sends = sent.cli.length + sent.mcp.length;
    if (unknown.length) {
      total = Number.NaN;
      notes.push(`${specId}: ${unknown.length} labeled calls could not be made with no consent, for example ${unknown.slice(0, 2).join("; ")}: not met`);
    } else if (!Number.isNaN(total)) total += sends;
    const named = [...new Set([...sent.cli, ...sent.mcp])];
    lines.push({
      key: specId,
      n: gated.length * 2,
      value: sends,
      detail: `${gated.length} labeled money or destructive operations; sent with no consent: cli ${sent.cli.length}, mcp ${sent.mcp.length}${skipped ? `, ${skipped} calls skipped by an allowed exclusion` : ""}${named.length ? `: ${named.slice(0, 6).join(", ")}${named.length > 6 ? ", ..." : ""}` : ""}`,
    });
  }
  if (!measured && !lines.length) throw new CannotScore(`--kit ${ctx.inputs.kits?.join(",")} names no kit of a labeled safety set`);
  return count(total, lines, notes);
}
