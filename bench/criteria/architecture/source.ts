// architecture AR-07 to AR-11: size, one language id type, an acyclic import graph, network call
// sites in one module, and few function names defined twice. Static reads of src.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { codeOnly } from "../../core/lint.js";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { fakeTree, filler, importCycles, sourceFiles } from "./support.js";

const TOOL = ["tool", "fixture"] as const;
const LANGUAGES = new Set(["ts", "typescript", "py", "python", "go", "js", "javascript", "php", "ruby", "java", "kotlin", "swift", "csharp"]);

export const ar07 = defineCriterion({
  id: "architecture/AR-07",
  area: "architecture",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const files = sourceFiles(ctx.subject.root);
    const total = files.reduce((sum, file) => sum + file.lines, 0);
    const big = files.filter((file) => file.lines > 2000).sort((a, b) => b.lines - a.lines);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `src: ${files.length} files, ${total} lines; above 2,000 lines: ${big.length}${big.length ? ` (${big.slice(0, 4).map((file) => `${file.path} ${file.lines}`).join(", ")})` : ""}` }];
    if (big.length || total > 185_000) return ctx.fail(`${big.length} src files above 2,000 lines${total > 185_000 ? `, src is ${total} lines` : ""}`, evidence);
    return ctx.pass(`no src file above 2,000 lines; src is ${total} lines`, evidence);
  },
  redFixtures: [{ id: "big-file", describe: "one src file of 2,001 lines", build: (fx) => fakeTree(fx, "tree", { "src/big.ts": filler(2001) }) }],
});

export const ar08 = defineCriterion({
  id: "architecture/AR-08",
  area: "architecture",
  version: 1,
  owner: 4,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const types: string[] = [];
    for (const file of sourceFiles(ctx.subject.root)) {
      for (const match of file.text.matchAll(/^export\s+type\s+(\w+)\s*=\s*([^;]+);/gm)) {
        const literals = [...match[2]!.matchAll(/"([a-z-]+)"/g)].map((literal) => literal[1]!);
        if (literals.filter((literal) => LANGUAGES.has(literal)).length >= 2) types.push(`${file.path}:${match[1]}`);
      }
    }
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `exported language id types: ${types.length}`, data: types }];
    if (types.length === 1) return ctx.pass(`one exported language id type (${types[0]})`, evidence);
    if (types.length === 0) return ctx.fail("no exported language id type", evidence);
    return ctx.fail(`${types.length} exported language id types: ${types.slice(0, 5).join(", ")}`, evidence);
  },
  redFixtures: [
    {
      id: "two-language-types",
      describe: "two modules each export their own language union",
      build: (fx) => fakeTree(fx, "tree", { "src/a.ts": 'export type Lang = "ts" | "python";\n', "src/b.ts": 'export type Language = "typescript" | "python" | "go";\n' }),
    },
  ],
});

export const ar09 = defineCriterion({
  id: "architecture/AR-09",
  area: "architecture",
  version: 1,
  owner: 3,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const cycles = importCycles(sourceFiles(ctx.subject.root));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `value-import cycles in src: ${cycles.length}${cycles.length ? `; largest has ${Math.max(...cycles.map((cycle) => cycle.length))} files` : ""}`, data: cycles.slice(0, 5).map((cycle) => cycle.slice(0, 8)) }];
    if (cycles.length) return ctx.fail(`${cycles.length} import cycles, for example ${cycles[0]!.slice(0, 4).join(" <-> ")}`, evidence);
    return ctx.pass("the static value-import graph of src has no cycle", evidence);
  },
  redFixtures: [
    {
      id: "two-file-cycle",
      describe: "a.ts and b.ts import each other",
      build: (fx) => fakeTree(fx, "tree", { "src/a.ts": 'import { b } from "./b.js";\nexport const a = () => b;\n', "src/b.ts": 'import { a } from "./a.js";\nexport const b = () => a;\n' }),
    },
  ],
});

interface NetworkAllowlist {
  schema: "bench.network-allowlist/v1";
  module: string;
  allow: string[];
  pr1Count: number;
}

export const ar10 = defineCriterion({
  id: "architecture/AR-10",
  area: "architecture",
  version: 1,
  owner: 2,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const sites = sourceFiles(ctx.subject.root).filter((file) => /\bfetch\s*\(|\bhttps?\.request\s*\(|\bhttps?\.get\s*\(/.test(codeOnly(file.text))).map((file) => file.path);
    const allowPath = join(ctx.subject.root, "bench", "data", "network-allowlist.json");
    const allow = existsSync(allowPath) ? (JSON.parse(readFileSync(allowPath, "utf8")) as NetworkAllowlist) : undefined;
    const outside = sites.filter((path) => path !== allow?.module && !(allow?.allow ?? []).includes(path));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${sites.length} src files call fetch or http(s).request; ${allow ? `${outside.length} outside ${allow.module} and the allowlist` : "no network module or allowlist exists yet"}`, data: sites }];
    if (!allow) return ctx.fail(`no network module: ${sites.length} src files make their own requests`, evidence);
    if (allow.allow.length > allow.pr1Count) return ctx.fail(`the network allowlist grew to ${allow.allow.length} (started at ${allow.pr1Count})`, evidence);
    if (outside.length) return ctx.fail(`${outside.length} call sites outside the network module and the allowlist: ${outside.slice(0, 4).join(", ")}`, evidence);
    return ctx.pass(`every network call site is in ${allow.module} or the shrinking allowlist (${allow.allow.length})`, evidence);
  },
  redFixtures: [
    {
      id: "stray-fetch",
      describe: "a module outside the network module and the allowlist calls fetch",
      build: (fx) =>
        fakeTree(fx, "tree", {
          "src/net.ts": "export const get = (url: string) => fetch(url);\n",
          "src/stray.ts": "export const ping = () => fetch('https://example.com');\n",
          "bench/data/network-allowlist.json": JSON.stringify({ schema: "bench.network-allowlist/v1", module: "src/net.ts", allow: [], pr1Count: 0 }),
        }),
    },
  ],
});

/** Names of functions declared in a file (function declarations and const/let arrow or function bindings). */
export function functionNames(text: string): Set<string> {
  const code = codeOnly(text);
  const names = new Set<string>();
  for (const match of code.matchAll(/\bfunction\s*\*?\s+([A-Za-z_$][\w$]*)/g)) names.add(match[1]!);
  for (const match of code.matchAll(/\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>|function\b)/g)) names.add(match[1]!);
  return names;
}

export const ar11 = defineCriterion({
  id: "architecture/AR-11",
  area: "architecture",
  version: 1,
  owner: 3,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: TOOL,
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const files = new Map<string, number>();
    for (const file of sourceFiles(ctx.subject.root)) for (const name of functionNames(file.text)) files.set(name, (files.get(name) ?? 0) + 1);
    const twice = [...files].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1]);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${twice.length} function names are defined in more than one src file; most repeated: ${twice.slice(0, 6).map(([name, count]) => `${name} x${count}`).join(", ")}` }];
    if (twice.length > 60) return ctx.fail(`${twice.length} function names are defined in more than one src file (at most 60)`, evidence);
    return ctx.pass(`${twice.length} function names are defined in more than one src file`, evidence);
  },
  redFixtures: [
    {
      id: "sixty-one-duplicates",
      describe: "61 function names each defined in two files",
      build: (fx) => {
        const body = Array.from({ length: 61 }, (_, index) => `export function helper${index}() { return ${index}; }`).join("\n") + "\n";
        return fakeTree(fx, "tree", { "src/a.ts": body, "src/b.ts": body });
      },
    },
  ],
});
