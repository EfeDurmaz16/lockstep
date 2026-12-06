// Gate rows that read a kit's documents (design-pr7.md 9.3): G7-05 the fences of every shipped .md
// and llms-full.txt, by the rules of design 5.11 reimplemented here; G7-07 the paging sentences of
// reference pages against the emitted TypeScript SDK read through src/read readSdk.
import { existsSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { basename, join } from "node:path";
import { readSdk } from "../../../src/read/index.js";
import { listFiles } from "../../core/paths.js";
import type { MeasureLine, OrgMeasure } from "../../truth/tools/org.js";
import { count, proportion } from "../pr6/context.js";
import { failedKitLine, type Pr7Context } from "./context.js";
import { identityEnvNames, identityOf, readCatalog, readTable, requireKitFile, snippetOf, type CatalogEntry, type ExampleLang, type IdentityView } from "./kit.js";

export interface Fence {
  file: string;
  /** 1-based line of the opening fence. */
  line: number;
  lang: string;
  body: string;
  /** The nearest non-blank line above the fence. */
  marker?: string;
}

/** Fenced blocks of a Markdown text (``` or ~~~, closed by the same character at least as long). */
export function fencesOf(file: string, text: string): Fence[] {
  const lines = text.split("\n");
  const out: Fence[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const open = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)?.*$/.exec(lines[at]!);
    if (!open) continue;
    const mark = open[1]!;
    let end = at + 1;
    while (end < lines.length && !new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`).test(lines[end]!)) end += 1;
    let above = at - 1;
    while (above >= 0 && !lines[above]!.trim()) above -= 1;
    out.push({ file, line: at + 1, lang: open[2] ?? "", body: lines.slice(at + 1, end).join("\n"), ...(above >= 0 ? { marker: lines[above]!.trim() } : {}) });
    at = end;
  }
  return out;
}

/** The files a kit ships to readers: every .md and llms-full.txt, outside dependencies, build output and dot dirs. */
export function shippedDocs(kitDir: string): string[] {
  return listFiles(kitDir, (rel) => /(^|\/)(node_modules|dist|\.[^/]+)(\/|$)/.test(rel)).filter((rel) => rel.endsWith(".md") || basename(rel) === "llms-full.txt");
}

export interface KitFacts {
  dir: string;
  identity: IdentityView;
  envNames: Set<string>;
  catalog: Map<string, CatalogEntry>;
  recordings: Record<string, { result?: unknown }>;
  npmName?: string;
  privatePackage: boolean;
  pypiName?: string;
  goModule?: string;
}

export function kitFacts(dir: string): KitFacts {
  const identity = identityOf(dir);
  const table = readTable(dir);
  const pkg = existsSync(join(dir, "package.json")) ? (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; private?: boolean }) : {};
  const pyproject = existsSync(join(dir, "pyproject.toml")) ? readFileSync(join(dir, "pyproject.toml"), "utf8") : "";
  const gomod = existsSync(join(dir, "go", "go.mod")) ? readFileSync(join(dir, "go", "go.mod"), "utf8") : "";
  const recordingsPath = join(dir, "examples", "recordings.json");
  const recordings = existsSync(recordingsPath) ? ((JSON.parse(readFileSync(recordingsPath, "utf8")) as { entries?: KitFacts["recordings"] }).entries ?? {}) : {};
  const facts: KitFacts = { dir, identity, envNames: identityEnvNames(identity, table), catalog: new Map((readCatalog(dir) ?? []).map((entry) => [entry.id, entry])), recordings, privatePackage: pkg.private === true };
  const npm = pkg.name ?? identity.packages?.npm;
  if (npm) facts.npmName = npm;
  const pypi = /^\s*name\s*=\s*"([^"]+)"/m.exec(pyproject)?.[1] ?? identity.packages?.pypi;
  if (pypi) facts.pypiName = pypi;
  const module = /^module\s+(\S+)/m.exec(gomod)?.[1] ?? identity.packages?.goModule;
  if (module) facts.goModule = module;
  return facts;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One install line a kit may print (design 5.13): its own registry names when it publishes, the from-source lines always. */
export function installLineOk(line: string, facts: KitFacts): boolean {
  const mcp = facts.identity.bins?.mcp;
  const fromSource = ["npm install", "npm run build", ...(mcp ? [`node bin/${mcp}.mjs`] : [])];
  if (fromSource.includes(line)) return true;
  if (facts.privatePackage) return false;
  const npm = facts.npmName ? escape(facts.npmName) : undefined;
  const version = "(@[\\w.^~<>=-]+)?";
  const patterns = [
    ...(npm && mcp ? [new RegExp(`^npx -y (-p |--package[ =])?${npm}${version} ${escape(mcp)}$`)] : []),
    ...(npm ? [new RegExp(`^(npm (install|i)( -g)?|pnpm add|yarn add|bun add) ${npm}${version}$`)] : []),
    ...(facts.pypiName ? [new RegExp(`^(pip install|uv add|uv pip install) ${escape(facts.pypiName)}(==[\\w.]+)?$`)] : []),
    ...(facts.goModule ? [new RegExp(`^go get ${escape(facts.goModule)}(@[\\w.-]+)?$`)] : []),
  ];
  return patterns.some((pattern) => pattern.test(line));
}

/** Why a fence fails the rules of design 5.11, or undefined when it is an include or a checked static kind. */
export function fenceProblem(fence: Fence, facts: KitFacts): string | undefined {
  const marker = fence.marker ? /^<!--\s*(example|static):\s*(.*?)\s*-->$/.exec(fence.marker) : null;
  if (!marker) return "not-an-include";
  const args = marker[2]!.split(/\s+/).filter(Boolean);
  if (marker[1] === "example") {
    const [id, lang] = args as [string | undefined, ExampleLang | undefined];
    const entry = id ? facts.catalog.get(id) : undefined;
    const file = entry && lang ? entry.files[lang] : undefined;
    if (!entry || !file || !existsSync(join(facts.dir, file.path))) return "unknown-example";
    const text = readFileSync(join(facts.dir, file.path), "utf8");
    if (lang === "mcp") {
      const program = (JSON.parse(text) as Record<string, unknown>)[file.tag];
      try {
        const body = JSON.parse(fence.body) as unknown;
        return isDeepStrictEqual(body, program) || isDeepStrictEqual(body, (program as { arguments?: unknown } | undefined)?.arguments) ? undefined : "text-differs";
      } catch {
        return "text-differs";
      }
    }
    return snippetOf(text, file.tag) === fence.body ? undefined : "text-differs";
  }
  const [kind, id] = args;
  const lines = fence.body.split("\n").map((line) => line.trim().replace(/^\$\s+/, "")).filter((line) => line && !line.startsWith("#"));
  if (kind === "install") return lines.length && lines.every((line) => installLineOk(line, facts)) ? undefined : "install-not-planned";
  if (kind === "env") {
    const names = [...fence.body.matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=/gm)].map((match) => match[1]!);
    return names.length && names.every((name) => facts.envNames.has(name)) ? undefined : "env-not-in-identity";
  }
  if (kind === "mcp-config") {
    let config: unknown;
    try {
      config = JSON.parse(fence.body);
    } catch {
      return "mcp-config-not-json";
    }
    const mcp = facts.identity.bins?.mcp;
    if (!mcp || !fence.body.includes(mcp)) return "mcp-config-names-no-bin";
    const envKeys: string[] = [];
    const walk = (value: unknown): void => {
      if (!value || typeof value !== "object") return;
      for (const [key, item] of Object.entries(value)) {
        if (key === "env" && item && typeof item === "object" && !Array.isArray(item)) envKeys.push(...Object.keys(item));
        walk(item);
      }
    };
    walk(config);
    return envKeys.every((name) => facts.envNames.has(name)) ? undefined : "env-not-in-identity";
  }
  if (kind === "output") {
    const recording = id ? facts.recordings[id] : undefined;
    if (!recording || !("result" in recording)) return "stale-output";
    try {
      return isDeepStrictEqual(JSON.parse(fence.body), recording.result) ? undefined : "stale-output";
    } catch {
      return fence.body.trim() === String(recording.result).trim() ? undefined : "stale-output";
    }
  }
  return "unknown-static-kind";
}

/** G7-05: fences that are includes or checked static kinds, over all fences of the four kits. */
export async function fences(ctx: Pr7Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  let good = 0;
  let all = 0;
  let failed = false;
  for (const specId of ctx.gateKits()) {
    const kit = await ctx.kit(specId);
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      failed = true;
      continue;
    }
    requireKitFile(kit, "examples/catalog.yaml", "the example catalog the fences include");
    const facts = kitFacts(kit.dir);
    const problems = new Map<string, number>();
    const byFile = new Map<string, number>();
    let kitGood = 0;
    let kitAll = 0;
    let bare = 0;
    for (const rel of shippedDocs(kit.dir)) {
      for (const fence of fencesOf(rel, readFileSync(join(kit.dir, rel), "utf8"))) {
        kitAll += 1;
        if (!fence.lang) bare += 1;
        const problem = fenceProblem(fence, facts);
        if (!problem) kitGood += 1;
        else {
          problems.set(problem, (problems.get(problem) ?? 0) + 1);
          byFile.set(rel, (byFile.get(rel) ?? 0) + 1);
        }
      }
    }
    good += kitGood;
    all += kitAll;
    const worstFiles = [...byFile].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([file, n]) => `${file} ${n}`);
    lines.push({ key: specId, n: kitAll, successes: kitGood, detail: `${bare} with no language${problems.size ? `; ${[...problems].map(([problem, n]) => `${problem} ${n}`).join(", ")}; most in ${worstFiles.join(", ")}` : ""}` });
  }
  const measure = proportion(good, all, lines, ctx.subsetNotes());
  return failed ? { ...measure, value: Number.NaN, notes: [...measure.notes, "a gate kit did not generate: not met"] } : measure;
}

// ------------------------------------------------------------------------------------------------
// G7-07: paging sentences that name a method the emitted TypeScript SDK does not have.

const PAGING = /\b(page|pages|paging|paginat\w*|next page|every page)\b/i;

/** Calls named in the code spans of a sentence: the dotted chain before each "(". */
export function spanCalls(sentence: string): string[][] {
  const out: string[][] = [];
  for (const span of sentence.matchAll(/`([^`]+)`/g)) {
    for (const call of span[1]!.matchAll(/([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g)) {
      const chain = call[1]!.split(".").map((part) => part.trim()).filter((part) => !["client", "await", "new", "this"].includes(part));
      if (chain.length) out.push(chain);
    }
  }
  return out;
}

/** Paging sentences of a Markdown text, outside fences: a sentence that mentions a page and names a call in a code span. */
export function pagingSentences(text: string): string[] {
  const prose = text.replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1\s*$/gm, "");
  const out: string[] = [];
  for (const paragraph of prose.split(/\n\s*\n/)) {
    for (const sentence of paragraph.replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z`])/)) {
      if (PAGING.test(sentence.replace(/`[^`]*`/g, "")) && spanCalls(sentence).length) out.push(sentence.trim());
    }
  }
  return out;
}

const normalOwner = (parts: readonly string[]): string => parts.join("").toLowerCase().replace(/(resource|service|api|client)$/g, "");

/** Whether a call chain names a TypeScript method of the SDK: on the class the chain names, or anywhere when no class matches the chain. */
export function methodPresent(chain: readonly string[], callPaths: readonly string[]): boolean {
  const name = chain.at(-1)!;
  const owner = normalOwner(chain.slice(0, -1));
  const withName = callPaths.filter((path) => path.split(".").at(-1) === name);
  if (!owner) return withName.length > 0;
  const owners = new Set(callPaths.map((path) => normalOwner(path.split(".").slice(0, -1))));
  if (!owners.has(owner)) return withName.length > 0;
  return withName.some((path) => normalOwner(path.split(".").slice(0, -1)) === owner);
}

/** A name another language spells (snake_case, or Go's exported PascalCase) is not checked against TypeScript. */
const tsName = (name: string): boolean => !name.includes("_") && !/^[A-Z]/.test(name);

async function sdkCallPaths(kitDir: string): Promise<string[]> {
  const root = existsSync(join(kitDir, "sdk")) ? join(kitDir, "sdk") : kitDir;
  const read = await readSdk(root, { languages: ["ts"], label: "gate G7-07" });
  return [...read.model.methods.map((method) => method.callPath), ...(read.declaredPaths ?? [])];
}

export async function pagerClaims(ctx: Pr7Context): Promise<OrgMeasure> {
  const lines: MeasureLine[] = [];
  let absent = 0;
  for (const specId of ctx.gateKits(["github", "hetzner-cloud"])) {
    const kit = await ctx.kit(specId);
    if (!kit.ok) {
      lines.push(failedKitLine(kit));
      absent = Number.NaN;
      continue;
    }
    requireKitFile(kit, "reference", "the reference pages");
    const pages = listFiles(join(kit.dir, "reference")).filter((rel) => rel.endsWith(".md"));
    const callPaths = await sdkCallPaths(kit.dir);
    let sentences = 0;
    let wrong = 0;
    const examples: string[] = [];
    for (const rel of pages) {
      for (const sentence of pagingSentences(readFileSync(join(kit.dir, "reference", rel), "utf8"))) {
        const chains = spanCalls(sentence).filter((chain) => tsName(chain.at(-1)!));
        if (!chains.length) continue;
        sentences += 1;
        const missing = chains.filter((chain) => !methodPresent(chain, callPaths));
        if (!missing.length) continue;
        wrong += 1;
        const example = `reference/${rel}: ${missing.map((chain) => chain.join(".")).join(", ")}`;
        if (examples.length < 3 && !examples.includes(example)) examples.push(example);
      }
    }
    absent += wrong;
    lines.push({ key: specId, n: sentences, value: wrong, detail: `${wrong} of ${sentences} paging sentences name a method the SDK lacks (${callPaths.length} SDK call paths read)${examples.length ? `; ${examples.join("; ")}` : ""}` });
  }
  return count(absent, lines, ctx.subsetNotes());
}
