import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { introspectNpm, mapOpsToExports } from "../../src/adapt.js";
import { loadK10Slice } from "./compare-b.js";
import { deriveCompareTasks, type CompareTask, type CompareTaskKind } from "./compare-tasks.js";
import { generateSurfaces, parseOpenApi } from "./compat.js";
import { generatedMethodPaths } from "../../src/legacy-emit/plan.js";
import { jsIdent } from "../../src/ident.js";
import type { ApiIR } from "../../src/ir.js";
import { sliceIr, SLICE_MAX_OPS } from "./kit-benchmark.js";
import {
  anonymizeK14,
  excerptErrorTypes,
  excerptGeneratedResource,
  pickVendorFiles,
} from "./kit-panel.js";
import { packageRoot } from "../../src/project.js";
import type { RivalGenerator } from "./rival-roster.js";

export const RIVAL_B_REVIEWERS = ["opus", "sol", "grok"] as const;
export const RIVAL_B_CURSOR_KEY = "list";

export interface RivalBPair {
  id: string;
  generator: RivalGenerator;
  npm: string;
  pin: string;
  prefer: string[];
  specKind: "k10" | "snapshot";
  spec: string;
  vendorRoot: string;
  installPrefix: string;
}

/** Frozen before any R2 score. Do not edit after a reviewer runs. */
export const RIVAL_B_PAIRS: RivalBPair[] = [
  {
    id: "cloudflare",
    generator: "stainless",
    npm: "cloudflare",
    pin: "7.1.0",
    prefer: ["accounts", "zones", "user"],
    specKind: "k10",
    spec: "experiments/benchmark/specs/cloudflare.spec",
    vendorRoot: "experiments/dx-score/vendor",
    installPrefix: "/tmp/lockstep-compare-cloudflare",
  },
  {
    id: "polar",
    generator: "speakeasy",
    npm: "@polar-sh/sdk",
    pin: "0.49.0",
    prefer: ["customers", "products", "orders", "checkouts"],
    specKind: "k10",
    spec: "experiments/benchmark/specs/polar.spec",
    vendorRoot: "experiments/dx-score/vendor",
    installPrefix: "/tmp/lockstep-compare-polar",
  },
  {
    id: "elevenlabs",
    generator: "fern",
    npm: "@elevenlabs/elevenlabs-js",
    pin: "2.64.0",
    prefer: [],
    specKind: "snapshot",
    spec: "experiments/corpus/snapshots/elevenlabs.json",
    vendorRoot: "/tmp/lockstep-compare-elevenlabs",
    installPrefix: "/tmp/lockstep-compare-elevenlabs",
  },
];

export function rivalBOursFirst(id: string): boolean {
  return createHash("sha1").update(id).digest()[0]! % 2 === 0;
}

export function rivalBAssignment(id: string): { oursFirst: boolean; ours: "A" | "B"; theirs: "A" | "B"; rule: string; byte: number } {
  const byte = createHash("sha1").update(id).digest()[0]!;
  const oursFirst = byte % 2 === 0;
  return {
    oursFirst,
    ours: oursFirst ? "A" : "B",
    theirs: oursFirst ? "B" : "A",
    rule: `sha1("${id}")[0] % 2`,
    byte,
  };
}

export function loadRivalBSlice(root: string, pair: RivalBPair): ApiIR {
  if (pair.specKind === "k10") return loadK10Slice(root, pair.id);
  const specPath = resolve(root, pair.spec);
  if (!existsSync(specPath)) throw new Error(`missing snapshot ${pair.spec}`);
  return sliceIr(parseOpenApi(pair.id, readFileSync(specPath, "utf8")), pair.prefer, SLICE_MAX_OPS);
}

function takeBalanced(text: string, start: number): string {
  let depth = 0;
  let seen = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      depth += 1;
      seen = true;
    } else if (ch === "}") {
      depth -= 1;
      if (seen && depth === 0) {
        const end = text[i + 1] === ";" ? i + 2 : i + 1;
        return text.slice(start, end);
      }
    }
  }
  return text.slice(start).split("\n").slice(0, 80).join("\n");
}

function isReexport(text: string): boolean {
  const body = text.replace(/^[\s\S]*?(export )/m, "export ").trim();
  return /^(export \* from ['"][^'"]+['"];\s*)+$/.test(body.replace(/\/\/# sourceMappingURL.*$/gm, "").trim());
}

function excerptVendorClass(text: string): string {
  const match = /export (declare )?class \w+/.exec(text);
  if (!match || match.index == null) return "";
  return takeBalanced(text, match.index);
}

function excerptVendorErrors(text: string): string {
  const start = text.search(/^export (declare )?class \w+Error/m);
  if (start < 0) return text.split("\n").slice(0, 30).join("\n");
  return text.slice(start).split("\n").slice(0, 40).join("\n");
}

function vendorPkgRoot(root: string, pair: RivalBPair): string {
  const sandbox = pair.vendorRoot.startsWith("/") ? pair.vendorRoot : resolve(root, pair.vendorRoot);
  return join(sandbox, "node_modules", ...pair.npm.split("/"));
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function vendorFileScore(file: string, resource: string, singular: string, needles: string[]): number {
  const stem = normalizeToken(file.replace(/^.*\//, "").replace(/\.(d\.ts|tsx?|js|mjs|cjs)$/i, ""));
  const pathn = normalizeToken(file);
  const res = normalizeToken(resource);
  const sing = normalizeToken(singular);
  if (/\/(serialization|models\/components|dist\/serialization)\//i.test(file)) return 1000;
  if (/\/(index|errors?)\.(d\.ts|tsx?)$/i.test(file)) return 1000;
  let score = 1000;
  if (res && stem === res) score = 0;
  else if (sing && stem === sing && /\/(sdk|resources)\//i.test(file)) score = 1;
  else if (res && (pathn.includes(`sdk${res}`) || pathn.includes(`resources${res}`))) score = 2;
  else if (needles.some((needle) => needle.length >= 8 && pathn.includes(normalizeToken(needle)))) score = 3;
  else if (res.length >= 8 && pathn.includes(res) && /\/(sdk|resources|api\/resources)\//i.test(file)) score = 4;
  if (score >= 1000) return score;
  if (file.includes("/models/")) score += 20;
  if (file.includes("/dist/")) score += 1;
  if (file.endsWith(".d.ts")) score -= 0.1;
  return score;
}

function listMethodFiles(pkg: string): string[] {
  const skip = new Set(["node_modules", ".git", "serialization", "examples", "__tests__"]);
  const out: string[] = [];
  const walk = (dir: string) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || skip.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(d\.ts|tsx?|js)$/.test(entry.name) || entry.name.endsWith(".map") || entry.name.endsWith(".min.js")) continue;
      if (/\/(models\/components|dist\/serialization)\//.test(full)) continue;
      if (!/\/(src\/sdk|src\/resources|\/resources\/|api\/resources)\//.test(full)) continue;
      out.push(full);
    }
  };
  walk(pkg);
  return out;
}

export function excerptVendorResource(
  root: string,
  pair: RivalBPair,
  resource: string,
  singular: string,
  needles: string[] = [],
): {
  text: string;
  file: string;
  fallback: boolean;
} {
  const pkg = vendorPkgRoot(root, pair);
  const ranked = listMethodFiles(pkg)
    .filter((file) => existsSync(file) && !file.includes("/dist/"))
    .map((file) => ({ file, score: vendorFileScore(file, resource, singular, needles) }))
    .filter((row) => row.score < 3)
    .sort((a, b) => a.score - b.score || a.file.localeCompare(b.file, "en"));
  const tryFile = (file: string, score: number) => {
    const raw = readFileSync(file, "utf8");
    if (isReexport(raw)) return undefined;
    const klass = excerptVendorClass(raw);
    if (!klass.includes("(")) return undefined;
    return { text: klass, file, fallback: score >= 3 };
  };
  for (const row of ranked) {
    const hit = tryFile(row.file, row.score);
    if (hit) return hit;
  }
  const contentNeedles = needles.filter((needle) => needle.length >= 10);
  if (contentNeedles.length) {
    const hits = listMethodFiles(pkg)
      .filter((file) => !file.includes("/dist/"))
      .map((file) => {
        const raw = readFileSync(file, "utf8");
        const count = contentNeedles.reduce((sum, needle) => sum + raw.split(needle).length - 1, 0);
        return { file, count };
      })
      .filter((row) => row.count > 0)
      .sort((a, b) => b.count - a.count || a.file.localeCompare(b.file, "en"));
    for (const row of hits) {
      const typed = row.file.endsWith(".js") ? row.file.replace(/\.js$/, ".d.ts") : row.file;
      const hit = tryFile(existsSync(typed) ? typed : row.file, 5);
      if (hit) return hit;
    }
  }
  return { text: "", file: "", fallback: true };
}

function excerptVendorErrorFile(root: string, pair: RivalBPair, resource: string, singular: string): string {
  const pkg = vendorPkgRoot(root, pair);
  const picked = pickVendorFiles(pkg, resource, singular);
  if (!picked.errorFile || !existsSync(picked.errorFile)) return "";
  return excerptVendorErrors(readFileSync(picked.errorFile, "utf8"));
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function methodNames(text: string): string[] {
  const names = new Set<string>();
  const re = /(?:async\s+)?([A-Za-z_]\w*)\s*\(/g;
  let match = re.exec(text);
  while (match) {
    const name = match[1] ?? "";
    if (!name || ["if", "for", "while", "switch", "catch", "function", "constructor"].includes(name)) {
      match = re.exec(text);
      continue;
    }
    names.add(name);
    match = re.exec(text);
  }
  return [...names];
}

function vendorPrefix(excerpt: string, resource: string): string {
  const example = /(?:await )?client\.([A-Za-z0-9_.]+)\.(list|get|create|retrieve)\(/.exec(excerpt);
  if (example?.[1]) return example[1];
  const klass = /export (?:declare )?class (\w+)/.exec(excerpt);
  const raw = klass?.[1]?.replace(/^(Base)/, "").replace(/(Resource|Client)$/, "") ?? "";
  if (raw) return raw.charAt(0).toLowerCase() + raw.slice(1);
  return jsIdent(resource);
}

function vendorTruth(
  kind: CompareTaskKind,
  excerpt: string,
  resource: string,
  adapt?: string,
): { names: string[]; note?: string } {
  const methods = methodNames(excerpt);
  const has = (name: string) => methods.includes(name);
  const prefix = vendorPrefix(excerpt, resource);
  const qualify = (name: string | undefined) => {
    if (!name) return undefined;
    if (name.includes(".")) return name;
    return `${prefix}.${name}`;
  };
  const read = has("retrieve") ? "retrieve" : has("get") ? "get" : undefined;
  const list = has("list") ? "list" : undefined;
  const create = has("create") ? "create" : undefined;
  const note = adapt && adapt !== qualify(read) && adapt !== qualify(list) && adapt !== qualify(create)
    ? `adapt mapped ${adapt}`
    : undefined;
  if (kind === "read" || kind === "missing" || kind === "rate-limit") {
    const name = qualify(read);
    return { names: name ? [name] : [], note };
  }
  if (kind === "list-filter" || kind === "cursor") {
    const name = qualify(list);
    return { names: name ? [name] : [], note };
  }
  if (kind === "create-read") {
    return { names: [qualify(create), qualify(read)].filter((item): item is string => Boolean(item)), note };
  }
  if (adapt && methods.includes(adapt.split(".").pop() ?? "")) return { names: [adapt], note };
  return { names: [], note: adapt ? `adapt mapped ${adapt}; excerpt has no matching method` : "no vendor method mapped" };
}

export const RIVAL_B_PROMPT = [
  "You are completing jobs with one TypeScript API client.",
  "You will be given that client's source and a task list.",
  "Do not guess the vendor or the generator. Do not mention product names.",
  "You see one client only. Do not search the repository. Do not open other files.",
  "You cannot call HTTP. Completion means you named the method you would call.",
  "For each task, list method names you would try, in order, until you believe you have the right one.",
  "Wrong guesses are names before the first name you believe is correct.",
  "Use dotted names when the client nests methods on a resource, for example resource.method.",
  "Reply with JSON only:",
  '{"tasks":[{"kind":"...","guesses":["..."],"chosen":"...","completes":true}]}',
  "",
].join("\n");

export function formatRivalBDeclare(root = packageRoot()): string {
  const lines = [
    "# Rival B-model subset (declared)",
    "",
    "Date 2026-08-22.",
    "",
    "Declared before a run, as STEERING required. This table does not change after a score.",
    "Same derived tasks, same three agents, same A/B rule, same grading key as Stripe and Slack.",
    "The cursor key stays `list`. `paginate` and `listAll` are wrong guesses.",
    "Naming only. No HTTP. Vendor behaviour on a spec-derived server is NOT COMPARABLE.",
    "",
    "| Pair | Generator | Spec | Prefer | Sides | A/B | Ours |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const pair of RIVAL_B_PAIRS) {
    const assign = rivalBAssignment(pair.id);
    const prefer = pair.prefer.length ? pair.prefer.join(", ") : "empty (IR order)";
    lines.push(
      `| ${pair.id} | ${pair.generator} | ${pair.specKind} ${pair.spec}, max ${SLICE_MAX_OPS} | ${prefer} | lockstep vs \`${pair.npm}@${pair.pin}\` | \`${assign.rule}\` byte ${assign.byte} | Client ${assign.ours} |`,
    );
  }
  lines.push(
    "",
    "Agents: opus, sol, grok. Each sees one client and is not told the family. Eighteen cells: 3 pairs times 3 agents times 2 sides.",
    "Grade: a task completes when the guess list contains the mapped method, or `chosen` when guesses is empty.",
    "Place MU2 next to the existing Stripe and Slack B-model numbers after this run.",
    "",
    "## Derived tasks (frozen before scoring)",
    "",
  );
  for (const pair of RIVAL_B_PAIRS) {
    let ir: ApiIR;
    try {
      ir = loadRivalBSlice(root, pair);
    } catch (error) {
      lines.push(`### ${pair.id}`, "", `Slice not loaded: ${error instanceof Error ? error.message : String(error)}`, "");
      continue;
    }
    const tasks = deriveCompareTasks(ir);
    lines.push(
      `### ${pair.id}`,
      "",
      `Slice: ${ir.source.operationCount} operations, resources ${ir.resources.map((row) => row.name).join(", ") || "(none)"}.`,
      "",
      "| Kind | Resource | Ask |",
      "| --- | --- | --- |",
    );
    for (const task of tasks) lines.push(`| ${task.kind} | ${task.resource} | ${task.ask} |`);
    if (!tasks.length) lines.push("| (none) | | deriveCompareTasks returned no tasks |");
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export interface RivalBPrepared {
  id: string;
  assignment: ReturnType<typeof rivalBAssignment>;
  tasks: CompareTask[];
  oursLines: number;
  theirsLines: number;
  outDir: string;
}

export function prepareRivalBPair(root: string, pair: RivalBPair, outRoot?: string): RivalBPrepared {
  const ir = loadRivalBSlice(root, pair);
  const tasks = deriveCompareTasks(ir);
  const generated = generateSurfaces(ir);
  const sdk = generated.files["sdk.ts"] ?? "";
  const oursMethods = generatedMethodPaths(ir, "js");
  const sandbox = pair.vendorRoot.startsWith("/") ? pair.vendorRoot : resolve(root, pair.vendorRoot);
  const tree = existsSync(join(sandbox, "node_modules", ...pair.npm.split("/")))
    ? introspectNpm(sandbox, pair.npm)
    : {};
  const theirsMap = mapOpsToExports(ir, tree, "ts");
  const oursResources = unique(
    oursMethods
      .filter((row) => tasks.some((task) => task.operationId === row.operationId || task.createGetOperationId === row.operationId))
      .map((row) => row.resource),
  );
  const irResourceOf = (name: string) =>
    ir.resources.find((row) => jsIdent(row.name) === name || row.name === name || row.singular === name);
  const singularOf = (name: string) => irResourceOf(name)?.singular ?? name;
  const needlesOf = (name: string) => {
    const resource = irResourceOf(name);
    return unique([
      resource?.name ?? name,
      resource?.singular ?? "",
      ...(resource?.operations ?? []).flatMap((op) => [op.path, op.id]),
    ]);
  };
  const ours = anonymizeK14(
    [...oursResources.map((name) => excerptGeneratedResource(sdk, name)), excerptErrorTypes(sdk)].filter(Boolean).join("\n\n"),
  );
  const vendorByResource = new Map<string, string>();
  const seenVendor = new Set<string>();
  const vendorNames = unique([...oursResources, ...tasks.map((task) => task.resource)]);
  for (const name of vendorNames) {
    const irName = irResourceOf(name)?.name ?? name;
    const excerpt = excerptVendorResource(root, pair, irName, singularOf(name), needlesOf(name));
    if (!excerpt.text || seenVendor.has(excerpt.text)) continue;
    seenVendor.add(excerpt.text);
    vendorByResource.set(name, excerpt.text);
    vendorByResource.set(irName, excerpt.text);
    vendorByResource.set(jsIdent(irName), excerpt.text);
  }
  const vendorBlocks = [...vendorByResource.values(), excerptVendorErrorFile(root, pair, oursResources[0] ?? pair.id, singularOf(oursResources[0] ?? pair.id))].filter(
    Boolean,
  );
  const theirs = anonymizeK14(vendorBlocks.join("\n\n"));
  const assignment = rivalBAssignment(pair.id);
  const publicTasks = tasks.map((task) => ({ kind: task.kind, ask: task.ask, resource: task.resource }));
  const truth = {
    spec: pair.id,
    generator: pair.generator,
    assignment,
    cursorKey: RIVAL_B_CURSOR_KEY,
    slice: {
      prefer: pair.prefer,
      maxOps: SLICE_MAX_OPS,
      ops: ir.source.operationCount,
      resources: ir.resources.map((row) => row.name),
    },
    tasks: tasks.map((task) => {
      const oursHit = oursMethods.find((row) => row.operationId === task.operationId);
      const oursGet = task.createGetOperationId
        ? oursMethods.find((row) => row.operationId === task.createGetOperationId)
        : undefined;
      const theirsHit = theirsMap.find((row) => row.operationId === task.operationId);
      const vendorExcerpt =
        vendorByResource.get(task.resource) ??
        vendorByResource.get(oursHit?.resource ?? "") ??
        vendorByResource.get(jsIdent(task.resource)) ??
        "";
      const vendor = vendorTruth(task.kind, vendorExcerpt, task.resource, theirsHit?.target);
      return {
        kind: task.kind,
        ask: task.ask,
        operationId: task.operationId,
        createGetOperationId: task.createGetOperationId,
        ours: [oursHit && `${oursHit.resource}.${oursHit.name}`, oursGet && `${oursGet.resource}.${oursGet.name}`].filter(Boolean),
        theirs: vendor.names,
        adapt: theirsHit?.target,
        adaptNote: vendor.note,
      };
    }),
  };
  const outDir = outRoot ?? join(root, "experiments/rival/b-model", pair.id);
  mkdirSync(join(outDir, "packs"), { recursive: true });
  mkdirSync(join(outDir, "replies"), { recursive: true });
  const clientA = assignment.oursFirst ? ours : theirs;
  const clientB = assignment.oursFirst ? theirs : ours;
  writeFileSync(join(outDir, "packs/client-a.ts"), `${clientA}\n`);
  writeFileSync(join(outDir, "packs/client-b.ts"), `${clientB}\n`);
  writeFileSync(join(outDir, "packs/tasks.json"), `${JSON.stringify(publicTasks, null, 2)}\n`);
  writeFileSync(join(outDir, "packs/PROMPT.md"), RIVAL_B_PROMPT.endsWith("\n") ? RIVAL_B_PROMPT : `${RIVAL_B_PROMPT}\n`);
  writeFileSync(join(outDir, "truth.json"), `${JSON.stringify(truth, null, 2)}\n`);
  for (const side of ["a", "b"] as const) {
    const src = side === "a" ? clientA : clientB;
    writeFileSync(
      join(outDir, "packs", `cell-${side}.md`),
      [RIVAL_B_PROMPT.trim(), "", "## Tasks", "", "```json", JSON.stringify(publicTasks, null, 2), "```", "", "## Client source", "", "```ts", src.trim(), "```", ""].join("\n"),
    );
  }
  return {
    id: pair.id,
    assignment,
    tasks,
    oursLines: ours.split("\n").length,
    theirsLines: theirs.split("\n").length,
    outDir,
  };
}

export function writeRivalBDeclare(root = packageRoot()): string {
  const page = formatRivalBDeclare(root);
  mkdirSync(join(root, "experiments/rival/b-model"), { recursive: true });
  writeFileSync(join(root, "experiments/rival/b-model/DECLARE.md"), page);
  return page;
}
