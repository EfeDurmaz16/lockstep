// The kernel lint (design-pr1.md 7.4): exactly one of each kernel module, the import rules, the
// cli.ts size, nothing of the lab piles in dist/src, and a kernel-debt list that only shrinks.
// PR 7 adds two import patterns (design-pr7.md 1.2 and 1.3): the renderers and the kit runtime.
import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { listFiles } from "./paths.js";

export type LintRule = "one-kernel" | "one-server" | "imports" | "cli-size" | "lab-in-dist" | "debt-stale" | "settlements";
export interface LintProblem {
  rule: LintRule;
  file: string;
  message: string;
}
export interface LintResult {
  ok: boolean;
  problems: LintProblem[];
  /** Notes that are not problems (dist not built, for example). */
  notes: string[];
}

interface KernelSymbol {
  /** Matches a declaration in source text. */
  pattern: RegExp;
  name: string;
  /** The only file (or files) that may declare it. */
  owners: string[];
}

const ARROW = String.raw`\s*=\s*(?:async\s*)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)`;
/** A function declaration, or a const/let bound to a function. */
const fn = (names: string): RegExp => new RegExp(String.raw`\b(?:function\s*\*?\s+(${names})\b|(?:const|let|var)\s+(${names})${ARROW})`, "g");
/** An interface, class or type alias declaration (not a `type X` modifier inside an import list). */
const typeDecl = (names: string): RegExp => new RegExp(String.raw`\b(?:interface|class)\s+(${names})\b|\btype\s+(${names})\s*(?:=|<)`, "g");

const KERNEL_SYMBOLS: KernelSymbol[] = [
  { name: "startRecordingServer", pattern: fn("startRecordingServer|startScriptedServer"), owners: ["src/wirekit/server.ts"] },
  { name: "RecordingServer", pattern: typeDecl("ScriptedServer|RecordingServer"), owners: ["src/wirekit/server.ts"] },
  { name: "Finding", pattern: typeDecl("Finding"), owners: ["src/findings/types.ts"] },
  { name: "fingerprint", pattern: fn("fingerprint|findingFingerprint"), owners: ["src/findings/fingerprint.ts"] },
  { name: "wilson", pattern: fn(String.raw`wilson\w*`), owners: ["src/stats/wilson.ts"] },
  { name: "route matcher", pattern: fn("matchRoute|compileRoutes|compilePath|pathToRegex|templateToRegex"), owners: ["src/match/route.ts"] },
  { name: "HostRequest", pattern: typeDecl("HostRequest|HostReply"), owners: ["src/wirekit/protocol.ts"] },
];

/**
 * Files that may start an HTTP server with a handler (node:http or node:net createServer). The kernel
 * recording server is the only scripted server; the others here are product servers, each named
 * with what it serves. A port probe (createServer() with no handler) serves nothing and is allowed
 * anywhere. Any other server is a second scripted server: the lint fails it unless kernel-debt.json
 * lists the file with an owner PR. Name-based rules cannot see a server under a new name; this can.
 */
export const SERVER_ALLOWLIST: Record<string, string> = {
  "src/wirekit/server.ts": "the kernel recording server",
  "src/serve.ts": "lockstep serve: the reference server the product ships",
  "src/mcp-server-runtime.ts": "the generated MCP server's Streamable HTTP transport",
  "src/recover/proxy.ts": "lockstep record: the capture proxy in front of a real API",
  "src/kit-runtime/mcp/server.ts": "the kit's MCP server: its Streamable HTTP transport (design-pr7 5.7)",
  "src/kit-runtime/mcp/approval.ts": "the kit's MCP server: the loopback approval page for clients without elicitation (design-pr7 5.8)",
};

/** Measuring bench code: may import from src only the kernel. */
const MEASURING = ["bench/core/", "bench/criteria/", "bench/facts/", "bench/journeys/", "bench/truth/", "bench/perf/", "bench/blind/", "bench/train/", "bench/calibrate/"];
const KERNEL_DIRS = ["src/wirekit/", "src/findings/", "src/suppress/", "src/stats/", "src/match/", "src/surface/manifest.ts"];
/** What a kernel module may import from src outside the kernel (value imports). */
const KERNEL_MAY_IMPORT = ["src/ir.ts", "src/python-floor.ts", "src/mcp-client.ts"];

/** A renderer under src/surfaces reads the client model and the kit table, never these (design-pr7.md 1.2). Type imports count. */
const SURFACES_MAY_NOT_IMPORT = ["src/graph/", "src/source/", "src/ir.ts", "src/legacy-emit/"];
/**
 * The kit runtime is copied into every kit (design-pr7.md 1.3): it imports nothing under src outside
 * itself, type imports included, and no package but Node's built-ins, except that mcp/server.ts alone
 * imports the official MCP server package.
 */
const KIT_RUNTIME = "src/kit-runtime/";
const KIT_RUNTIME_MCP_SERVER = "src/kit-runtime/mcp/server.ts";
const NODE_BUILTINS = new Set(builtinModules);

/** A resolved import target inside dir ("src/graph/") or equal to a file ("src/ir.ts"), with or without its extension. */
const under = (target: string, entry: string): boolean => (entry.endsWith("/") ? `${target}/`.startsWith(entry) : target === entry || target === entry.replace(/\.ts$/, ""));

/** Why a kit runtime file may not import specifier, or undefined when it may. */
function kitRuntimeImport(file: string, specifier: string, target: string | undefined): string | undefined {
  if (target !== undefined) return target.startsWith(KIT_RUNTIME) ? undefined : `${target} is outside src/kit-runtime`;
  if (specifier.startsWith("node:") || NODE_BUILTINS.has(specifier.split("/")[0]!)) return undefined;
  if (specifier.startsWith("@modelcontextprotocol/")) return file === KIT_RUNTIME_MCP_SERVER ? undefined : `only ${KIT_RUNTIME_MCP_SERVER} imports the MCP server package`;
  return `${specifier} is a package, and the kit runtime imports only Node built-ins`;
}

/** Lab piles 1 (deleted) and 3 (moved to bench/lab): none of these names may be built into dist/src. */
export const LAB_FILES = [
  "bakeoff", "cached-fetch", "campaign", "ci-proof", "compare-b", "compare-c6", "compare-fresh", "compare-generator", "compare-mech", "compare-raw",
  "compare-scorecard", "compare-spec", "compare-tasks", "drift", "dx-score", "dx-spec", "generation-lab", "incident-rules", "kit-benchmark", "kit-panel",
  "learning-ledger", "live", "mcp-bakeoff", "mcp-eval", "outside-mhard", "outside-mlie", "parity-diff", "parity-hypotheses", "parity-panel", "patrol",
  "polar-live", "polar-official", "polar-python", "polish-excerpt", "report-spec", "richness", "rival-b", "rival-panel", "rival-roster", "sdk-quality-review",
  "sdk-quality-schema", "semantic-s1", "semantic-vendors", "types-only",
];

export interface DebtEntry {
  symbol: string;
  file: string;
  ownerPr: number;
  why: string;
}
interface DebtFile {
  schema: "bench.kernel-debt/v1";
  pr1Count: number;
  entries: DebtEntry[];
}

/** Source with comments and string bodies blanked, so a pattern in prose does not count. */
export function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/.*$/gm, (match, lead: string) => lead + " ".repeat(match.length - lead.length))
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, (match) => `\`${" ".repeat(Math.max(0, match.length - 2))}\``)
    .replace(/"(?:\\.|[^"\\\n])*"/g, (match) => `"${" ".repeat(Math.max(0, match.length - 2))}"`);
}

function importsOf(text: string): Array<{ specifier: string; typeOnly: boolean }> {
  const out: Array<{ specifier: string; typeOnly: boolean }> = [];
  for (const match of text.matchAll(/^\s*(import|export)\s+(type\s+)?[^;'"]*?\bfrom\s+"([^"]+)"/gm)) out.push({ specifier: match[3]!, typeOnly: Boolean(match[2]) });
  for (const match of text.matchAll(/^\s*import\s+"([^"]+)"/gm)) out.push({ specifier: match[1]!, typeOnly: false });
  for (const match of text.matchAll(/\bimport\(\s*"([^"]+)"\s*\)/g)) out.push({ specifier: match[1]!, typeOnly: false });
  return out;
}

function resolveSpecifier(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const parts = from.split("/").slice(0, -1);
  for (const segment of specifier.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== ".") parts.push(segment);
  }
  return parts.join("/").replace(/\.js$/, ".ts");
}

const inKernel = (path: string): boolean => KERNEL_DIRS.some((dir) => (dir.endsWith(".ts") ? path === dir : path.startsWith(dir)));

export function kernelLint(repoRoot: string): LintResult {
  const problems: LintProblem[] = [];
  const notes: string[] = [];
  const debtPath = join(repoRoot, "bench", "data", "kernel-debt.json");
  const debt: DebtFile = existsSync(debtPath) ? (JSON.parse(readFileSync(debtPath, "utf8")) as DebtFile) : { schema: "bench.kernel-debt/v1", pr1Count: 0, entries: [] };
  const sources = [
    ...listFiles(join(repoRoot, "src")).filter((file) => file.endsWith(".ts")).map((file) => `src/${file}`),
    ...listFiles(join(repoRoot, "bench")).filter((file) => file.endsWith(".ts") && !file.startsWith("test/")).map((file) => `bench/${file}`),
  ];
  const texts = new Map(sources.map((file) => [file, readFileSync(join(repoRoot, file), "utf8")]));

  // one-kernel
  for (const [file, text] of texts) {
    const code = codeOnly(text);
    for (const symbol of KERNEL_SYMBOLS) {
      if (symbol.owners.includes(file)) continue;
      for (const match of code.matchAll(symbol.pattern)) {
        const name = match.slice(1).find(Boolean) ?? symbol.name;
        if (debt.entries.some((entry) => entry.file === file && entry.symbol === name)) continue;
        problems.push({ rule: "one-kernel", file, message: `${file} declares ${name}; the only ${symbol.name} lives in ${symbol.owners.join(", ")}` });
      }
    }
    // one-server: createServer( with an argument (a handler or options) outside the allowlist.
    if (!SERVER_ALLOWLIST[file] && /\bcreateServer\s*\(\s*[^)\s]/.test(code) && !debt.entries.some((entry) => entry.file === file)) {
      problems.push({ rule: "one-server", file, message: `${file} starts its own HTTP server; the only scripted server is src/wirekit/server.ts (express it as a wirekit Script, or list it in kernel-debt.json with an owner PR)` });
    }
    if (!file.startsWith("src/wirekit/") && /\.stdout\b/.test(code) && /type\s*===\s*"load"|case\s*"load"\s*:/.test(text) && /(createInterface|on\(\s*"data")/.test(code)) {
      problems.push({ rule: "one-kernel", file, message: `${file} reads lines from a child and switches on a load message: a second worker protocol` });
    }
  }

  // imports
  for (const [file, text] of texts) {
    for (const { specifier, typeOnly } of importsOf(text)) {
      const target = resolveSpecifier(file, specifier);
      if (!target) continue;
      if (file.startsWith("src/") && target.startsWith("bench/")) problems.push({ rule: "imports", file, message: `${file} imports ${specifier}: src never imports bench` });
      if (MEASURING.some((dir) => file.startsWith(dir)) && target.startsWith("src/") && !inKernel(target)) {
        problems.push({ rule: "imports", file, message: `${file} imports ${target}: measuring bench code imports from src only the kernel` });
      }
      if (inKernel(file) && target.startsWith("src/") && !inKernel(target) && !typeOnly && !KERNEL_MAY_IMPORT.includes(target)) {
        problems.push({ rule: "imports", file, message: `${file} imports ${target}: a kernel module imports outside the kernel only ir.ts, python-floor.ts, mcp-client.ts or types` });
      }
      if (file.startsWith("src/surfaces/") && SURFACES_MAY_NOT_IMPORT.some((entry) => under(target, entry))) {
        problems.push({ rule: "imports", file, message: `${file} imports ${target}: a renderer under src/surfaces reads the client model and the kit table, never src/graph, src/source, src/ir.ts or src/legacy-emit` });
      }
    }
  }
  for (const [file, text] of texts) {
    if (!file.startsWith(KIT_RUNTIME)) continue;
    for (const { specifier } of importsOf(text)) {
      const why = kitRuntimeImport(file, specifier, resolveSpecifier(file, specifier));
      if (why) problems.push({ rule: "imports", file, message: `${file} imports ${specifier}: ${why} (the kit runtime is copied into kits as it is)` });
    }
  }

  // cli-size
  const cli = join(repoRoot, "src", "cli.ts");
  if (existsSync(cli)) {
    const lines = readFileSync(cli, "utf8").split("\n").length - 1;
    if (lines > 200) problems.push({ rule: "cli-size", file: "src/cli.ts", message: `src/cli.ts has ${lines} lines (at most 200)` });
  }

  // lab-in-dist
  const dist = join(repoRoot, "dist", "src");
  if (!existsSync(dist)) notes.push("dist/src is not built: lab-in-dist not checked");
  else {
    for (const file of listFiles(dist)) {
      if (file.includes("/")) continue;
      const base = file.replace(/\.(d\.ts|js|js\.map|d\.ts\.map)$/, "");
      if (LAB_FILES.includes(base)) problems.push({ rule: "lab-in-dist", file: `dist/src/${file}`, message: `dist/src/${file} is a lab file (run a clean build: rm -rf dist && pnpm build)` });
    }
  }

  // debt-stale
  if (debt.entries.length > debt.pr1Count) problems.push({ rule: "debt-stale", file: "bench/data/kernel-debt.json", message: `${debt.entries.length} debt entries, more than the ${debt.pr1Count} PR 1 left` });
  for (const entry of debt.entries) {
    const text = texts.get(entry.file);
    if (!text || !new RegExp(`\\b${entry.symbol}\\b`).test(codeOnly(text))) problems.push({ rule: "debt-stale", file: entry.file, message: `kernel-debt entry ${entry.symbol} in ${entry.file} no longer matches; remove it` });
  }

  // settlements: an exemplar ruling must be one its status allows. An unknown row was not measured, so only
  // "instrument-gap" (or "open") rules it; a row still below pass cannot be "criterion-fixed" or "row-dropped".
  const settlementsPath = join(repoRoot, "bench", "data", "calibration", "settlements.json");
  if (existsSync(settlementsPath)) {
    const file = JSON.parse(readFileSync(settlementsPath, "utf8")) as { exemplars?: Array<{ row: string; exemplar: string; status: string; ruling: string }> };
    for (const entry of file.exemplars ?? []) {
      const where = `${entry.row} on ${entry.exemplar} (${entry.status})`;
      if (entry.status === "unknown" && entry.ruling !== "instrument-gap" && entry.ruling !== "open") problems.push({ rule: "settlements", file: "bench/data/calibration/settlements.json", message: `${where} is ruled ${entry.ruling}: an unknown row was not measured, so it is an instrument-gap` });
      if (["fail", "partial", "unknown"].includes(entry.status) && (entry.ruling === "criterion-fixed" || entry.ruling === "row-dropped")) problems.push({ rule: "settlements", file: "bench/data/calibration/settlements.json", message: `${where} is ruled ${entry.ruling} while it is still below pass` });
    }
  }
  return { ok: problems.length === 0, problems, notes };
}
