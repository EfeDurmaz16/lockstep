// Blind bundles for the judged rows (design-pr1.md 4.6, C6). A judged row has no machine check: a
// panel (a second model, or a person) compares the Lockstep subject with a gold exemplar of the same
// API and says pass, partial or fail for each side. Bench never calls a model. It only builds the
// bundles the panel reads and ingests the answers the panel writes (ingest.ts).
//
// Blind means the panel cannot tell which side Lockstep made: each side is "a" or "b" by a coin toss
// per bundle, producer names are scrubbed from the material, and the key that maps a and b back to
// the subjects is a separate file the operator keeps away from the panel.
import { createHash, randomInt } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { createRunContext, type OwnedRunContext } from "../core/context.js";
import { findRow } from "../core/rubric.js";
import type { BenchEnv, CriterionId, Subject } from "../core/types.js";
import { launchInfo, withMcp, type McpTool } from "../criteria/mcp/support.js";

export const BUNDLE_SCHEMA = "bench.blind-bundle/v1";
export const KEY_SCHEMA = "bench.blind-key/v1";
export const RESULT_SCHEMA = "bench.blind-result/v1";

/** One side's material: files the panel reads, already scrubbed. */
export interface Material {
  files: Array<{ name: string; text: string; executable?: boolean }>;
  /** One line on what the material is (no producer name). */
  describe: string;
}

export interface BlindBundle {
  id: string;
  row: CriterionId;
  /** Bundle dir, relative to the out dir. */
  dir: string;
  /** sha256 over the bundle's files (name, then bytes), which the panel's answer must echo. */
  sha256: string;
}

export interface BlindKey {
  schema: typeof KEY_SCHEMA;
  /** The Lockstep commit the subject side was built from: the judged record's commit. */
  commit: string;
  builtAt: string;
  bundles: Array<BlindBundle & { a: "subject" | "exemplar"; subject: string; exemplar: string }>;
}

/** What one row's panel looks at, read the same way from both sides. */
interface RowMaterial {
  /** The written procedure the panel follows, with the verdict bands. */
  procedure: string;
  collect(subject: Subject, env: BenchEnv, scratch: string): Promise<Material>;
}

/** Producer names a panel could read the maker off. Replaced, never removed, so the text still reads. */
const PRODUCERS = /\b(lockstep|stainless|speakeasy|fern|openapi-generator|openapi generator|swagger-codegen|liblab|kiota|autorest|oapi-codegen)\b/gi;

export function scrub(text: string): string {
  return text.replace(PRODUCERS, "[producer]").replace(/\/(?:private\/)?tmp\/[^\s"')]+/g, "<path>");
}

const README_NAMES = ["README.md", "readme.md", "README.markdown", "README"];

/** The README a user lands on: the subject root's, else the published package's (package/README.md). */
export function readmeOf(root: string): string | undefined {
  for (const dir of [root, join(root, "package")]) {
    for (const name of README_NAMES) {
      const path = join(dir, name);
      if (existsSync(path) && statSync(path).isFile()) return readFileSync(path, "utf8");
    }
  }
  return undefined;
}

const INSTALL = /^\s*(\$\s*)?(npm|pnpm|yarn|bun|pip|pip3|uv|poetry|go|cargo|brew|gem|composer|dotnet)\s+(i|install|add|get)\b/;

/** The README's first example: the first fenced block that is more than install lines. */
/** A line that sets up rather than uses the API: an env export, an import, a require. */
const SETUP = /^\s*(\$\s*)?(export|set)\s+\w+=|^\s*\$env:\w+|^\s*import\s|^\s*from\s+\S+\s+import\s|^\s*(const|let|var)\s+[\w{}\s,]+=\s*require\(|^\s*package\s+\w+\s*$/;

/**
 * The first example a user meets: the first fence that does something with the API. A fence of install
 * lines, env exports or imports only (openai-node's `import OpenAI from 'npm:openai'`, a kit's
 * `export X_API_KEY=...`) is setup, not the example.
 */
export function firstExample(readme: string): { lang: string; code: string } | undefined {
  for (const match of readme.matchAll(/^```([\w+-]*)[^\n]*\n([\s\S]*?)^```/gm)) {
    const code = match[2]!;
    const lines = code.split("\n").filter((line) => line.trim() && !line.trim().startsWith("#") && !line.trim().startsWith("//"));
    if (!lines.length || lines.every((line) => INSTALL.test(line) || SETUP.test(line))) continue;
    return { lang: match[1] || "text", code };
  }
  return undefined;
}

async function withContext<T>(subject: Subject, env: BenchEnv, scratch: string, fn: (ctx: OwnedRunContext) => Promise<T>): Promise<T> {
  const ctx = createRunContext({ env, subject, scratch, deadline: Date.now() + 300_000, facts: [], factCache: new Map(), callTimeoutMs: 60_000 });
  try {
    return await fn(ctx);
  } finally {
    await ctx.dispose();
  }
}

/** The tool catalog a client sees, in tools/list order, as the panel should read it. */
function catalog(tools: readonly McpTool[]): string {
  return `${JSON.stringify(tools.map((tool) => ({ name: tool.name, ...(tool.title ? { title: tool.title } : {}), description: tool.description ?? "", inputSchema: tool.inputSchema ?? {}, ...(tool.annotations ? { annotations: tool.annotations } : {}) })), null, 2)}\n`;
}

export const ROW_MATERIAL: Partial<Record<CriterionId, RowMaterial>> = {
  "cold-start/CS-10": {
    procedure: [
      "Each side is the first example a new user meets in one SDK's README.",
      "For each side answer: does it call a real resource of its API by its real name, with values a user could plausibly send (an id of the right shape, an email that looks like an email, not foo, bar or string)?",
      "pass: real resource name and plausible values; partial: one of the two; fail: neither, or no example.",
      "Judge each side alone, never against the other. Do not guess who made a side.",
    ].join(" "),
    async collect(subject) {
      const readme = readmeOf(subject.root);
      if (!readme) return { files: [{ name: "first-example.txt", text: "(the README has no example)\n" }], describe: "no README" };
      const example = firstExample(readme);
      if (!example) return { files: [{ name: "first-example.txt", text: "(the README has no fenced example)\n" }], describe: "a README with no example" };
      return { files: [{ name: `first-example.${example.lang || "txt"}`, text: scrub(example.code) }], describe: `the README's first example (${example.lang})` };
    },
  },
  "mcp/Q4": {
    procedure: [
      "Each side is an MCP server for its API, started by its server.sh (stdio).",
      "The operator writes 20 natural-language tasks per side (find, read, create, page, fix a failed call), each with the expected tool calls and a check on the HTTP exchanges, and keeps 6 held out from anyone who tunes descriptions.",
      "Run every task with a real model (pin the model id and date) through an MCP client; tools.json is the catalog the client is offered.",
      "Score per task: outcome correct, tool calls against expected, tokens, errors. Run twice; the held-out pass rates must agree within 10 points.",
      "pass: held-out pass rate at least 80 percent; partial: at least 50; fail: below 50. The grader sees task, transcript and exchanges, never which maker built a server.",
    ].join(" "),
    async collect(subject, env, scratch) {
      return withContext(subject, env, scratch, async (ctx) => {
        const info = launchInfo(ctx);
        if (!info) return { files: [{ name: "tools.json", text: "[]\n" }], describe: "no MCP server entry" };
        const tools = await withMcp(ctx, {}, (session) => session.tools());
        // server.sh starts the same server the catalog came from; the base URL and credential env
        // names are set by the operator (the panel never reads this file, only the transcripts).
        const env = [info.baseUrlEnv ? `${info.baseUrlEnv}=\${BASE_URL:?set BASE_URL}` : "", info.credentialEnv ? `${info.credentialEnv}=\${API_KEY:?set API_KEY}` : ""].filter(Boolean).join(" ");
        const script = `#!/bin/sh\n# Starts side's MCP server over stdio for the operator. Not for the panel.\nexec env ${env} ${[info.command, ...info.argv].map((part) => JSON.stringify(part)).join(" ")} "$@"\n`;
        return { files: [{ name: "tools.json", text: scrub(catalog(tools)) }, { name: "server.sh", text: script, executable: true }], describe: `an MCP server with ${tools.length} tools` };
      });
    },
  },
};

/** Rows that are judged but have no blind comparison, and why (the panel is not the judge there). */
export const NOT_BLIND: Partial<Record<CriterionId, string>> = {
  "ci-github/CG-11": "a stored log of one real GitHub run in a scratch org: the operator records it, there is no second side to compare",
};

function treeSha(dir: string): string {
  const hash = createHash("sha256");
  const walk = (at: string): string[] =>
    readdirSync(at)
      .sort()
      .flatMap((name) => (statSync(join(at, name)).isDirectory() ? walk(join(at, name)) : [join(at, name)]));
  for (const file of walk(dir)) {
    hash.update(relative(dir, file));
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function writeSide(dir: string, material: Material): void {
  mkdirSync(dir, { recursive: true });
  for (const file of material.files) {
    const path = join(dir, file.name);
    writeFileSync(path, file.text);
    if (file.executable) chmodSync(path, 0o755);
  }
}

export interface BuildOptions {
  rows: readonly CriterionId[];
  subject: Subject;
  exemplar: Subject;
  subjectLabel: string;
  exemplarLabel: string;
  outDir: string;
  env: BenchEnv;
  /** For tests: the coin. Default crypto randomInt. */
  coin?: () => 0 | 1;
}

/**
 * One bundle per row: <out>/bundles/<id>/{bundle.json, PROMPT.md, a/, b/}. The key goes to
 * <out>/key.json, outside bundles/, so the operator hands the panel bundles/ only.
 */
export async function buildBundles(options: BuildOptions): Promise<{ bundles: BlindBundle[]; key: BlindKey; keyFile: string; skipped: Array<{ row: CriterionId; why: string }> }> {
  const coin = options.coin ?? (() => randomInt(2) as 0 | 1);
  const key: BlindKey = { schema: KEY_SCHEMA, commit: options.env.commit, builtAt: new Date().toISOString(), bundles: [] };
  const skipped: Array<{ row: CriterionId; why: string }> = [];
  const bundles: BlindBundle[] = [];
  mkdirSync(join(options.outDir, "bundles"), { recursive: true });
  for (const row of options.rows) {
    const rubric = findRow(row);
    if (!rubric) throw new Error(`${row} is not a rubric row`);
    if (rubric.mode !== "judged") {
      skipped.push({ row, why: "a machine row: bench judges it, no panel" });
      continue;
    }
    const material = ROW_MATERIAL[row];
    if (!material) {
      skipped.push({ row, why: NOT_BLIND[row] ?? "no blind material is defined for this row yet" });
      continue;
    }
    const scratch = join(options.outDir, ".scratch", row.replace("/", "-"));
    // A side whose material cannot be read (a server that does not start, a missing entry) makes the
    // row a skip with the reason, not a crash of the whole build and not a half bundle.
    const sides = await Promise.allSettled([material.collect(options.subject, options.env, join(scratch, "s")), material.collect(options.exemplar, options.env, join(scratch, "e"))]);
    const failed = sides.flatMap((side, index) => (side.status === "rejected" ? [`${index === 0 ? "the Lockstep side" : "the exemplar side"}: ${String(side.reason instanceof Error ? side.reason.message : side.reason).split("\n")[0]!.slice(0, 240)}`] : []));
    if (failed.length) {
      skipped.push({ row, why: `the material could not be collected (${failed.join("; ")})` });
      continue;
    }
    const [mine, theirs] = sides.map((side) => (side as PromiseFulfilledResult<Material>).value) as [Material, Material];
    const id = `${row.replace("/", "-").toLowerCase()}-${createHash("sha256").update(`${row}\0${key.builtAt}\0${Math.random()}`).digest("hex").slice(0, 8)}`;
    const dir = join("bundles", id);
    const abs = join(options.outDir, dir);
    const subjectIsA = coin() === 0;
    const [a, b] = subjectIsA ? [mine, theirs] : [theirs, mine];
    writeSide(join(abs, "a"), a);
    writeSide(join(abs, "b"), b);
    const answer = { schema: RESULT_SCHEMA, panel: { model: "<model id>", judgedAt: "<ISO date>" }, answers: [{ bundle: id, sha256: "<bundle sha256 from bundle.json>", a: { verdict: "pass | partial | fail", note: "one line a reader can check" }, b: { verdict: "pass | partial | fail", note: "..." } }] };
    writeFileSync(join(abs, "PROMPT.md"), `# ${row}\n\nRule: ${rubric.rule}\n\n${material.procedure}\n\nSide a: ${a.describe}. Side b: ${b.describe}.\n\nAnswer in one JSON file (all bundles of a run in one answers array):\n\n\`\`\`json\n${JSON.stringify(answer, null, 2)}\n\`\`\`\n`);
    const manifest = { schema: BUNDLE_SCHEMA, id, row, rule: rubric.rule, procedure: material.procedure, sides: { a: a.files.map((file) => file.name), b: b.files.map((file) => file.name) } };
    writeFileSync(join(abs, "bundle.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const sha256 = treeSha(abs);
    bundles.push({ id, row, dir, sha256 });
    key.bundles.push({ id, row, dir, sha256, a: subjectIsA ? "subject" : "exemplar", subject: options.subjectLabel, exemplar: options.exemplarLabel });
  }
  const keyFile = join(options.outDir, "key.json");
  writeFileSync(keyFile, `${JSON.stringify(key, null, 2)}\n`);
  writeFileSync(join(options.outDir, "bundles", "README.md"), `Blind bundles: one dir per judged row, sides a and b. Answer per PROMPT.md. The key is not in this dir.\n`);
  return { bundles, key, keyFile, skipped };
}

/** The sha256 a bundle dir has now (ingest checks the answer judged the bundle that was built). */
export function bundleSha(outDir: string, bundle: { dir: string }): string | undefined {
  const dir = join(outDir, bundle.dir);
  return existsSync(dir) ? treeSha(dir) : undefined;
}
