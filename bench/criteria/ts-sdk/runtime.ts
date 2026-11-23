// ts-sdk/C4: runs everywhere and stays small. Three readings, each of the real package:
// 1. Runs: one call of the get (else list) role in Node, Bun and Deno, each a real process importing the
//    package's ESM build for that runtime's export conditions and calling the recording server over a
//    socket. A runtime binary that is not installed leaves that runtime unknown.
// 2. Edge and browser: the static import graph of the build the package resolves to under the
//    workerd, edge-light and browser conditions holds no Node built-in (Workers and Vercel Edge are read
//    from the graph, not run: no local workerd).
// 3. Small: the package exports the role's resource as its own module, and bundling that module with
//    Bun's bundler pulls in no other resource's operations.
import { builtinModules } from "node:module";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile } from "../../core/mutation.js";
import { runProcess, tail } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { tsBinding } from "./probe.js";
import { ref } from "./refs.js";
import { constructPrelude, packageBuilds, resolveConditions, rootExport, tsPackage } from "./support.js";

const BUILTINS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
const EDGE: Array<[string, string[]]> = [
  ["workerd", ["workerd", "worker", "browser", "import"]],
  ["edge-light", ["edge-light", "worker", "browser", "import"]],
  ["browser", ["browser", "import"]],
];

function resolveFile(from: string, specifier: string): string | undefined {
  const base = resolvePath(dirname(from), specifier);
  for (const candidate of [base, `${base}.mjs`, `${base}.js`, join(base, "index.mjs"), join(base, "index.js")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

/** Node built-ins the static ESM import graph from `entry` reaches, with the file that imports each. */
function nodeImports(entry: string, limit = 3000): Array<{ builtin: string; from: string }> {
  const out: Array<{ builtin: string; from: string }> = [];
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length && seen.size < limit) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const specifiers = [...text.matchAll(/(?:^|[;\n}])\s*(?:import|export)\s[^'"`;]*?\bfrom\s*["']([^"']+)["']/g), ...text.matchAll(/(?:^|[;\n])\s*import\s*["']([^"']+)["']/g)].map((match) => match[1]!);
    for (const specifier of specifiers) {
      if (specifier.startsWith(".")) {
        const next = resolveFile(file, specifier);
        if (next) queue.push(next);
      } else if (BUILTINS.has(specifier) || specifier.startsWith("node:")) out.push({ builtin: specifier, from: file });
    }
  }
  return out;
}

const RUN_SOURCE = (prelude: string, entryUrl: string, path: string[], args: unknown[], baseUrl: string, credentials: Record<string, string>) => `// bench ts-sdk/C4: one call of the package in this runtime
${prelude}
const mod = await import(${JSON.stringify(entryUrl)});
try {
  const client = benchConstruct({ module: mod, baseUrl: ${JSON.stringify(baseUrl)}, credentials: ${JSON.stringify(credentials)}, options: {} });
  let owner; let fn = client;
  for (const key of ${JSON.stringify(path)}) { owner = fn; fn = fn == null ? undefined : fn[key]; }
  const value = await fn.apply(owner, ${JSON.stringify(args)});
  console.log("BENCH-C4 " + JSON.stringify({ ok: true, value: value === undefined ? null : JSON.parse(JSON.stringify(value)) }));
} catch (error) {
  console.log("BENCH-C4 " + JSON.stringify({ ok: false, name: error && error.constructor ? error.constructor.name : typeof error, message: String(error && error.message).slice(0, 200) }));
}
`;

async function which(name: string): Promise<string | undefined> {
  const result = await runProcess("/usr/bin/env", ["which", name], { timeoutMs: 10_000 });
  return result.exit === 0 ? result.stdout.trim() || undefined : undefined;
}

export const c4 = defineCriterion({
  id: "ts-sdk/C4",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 300_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("README.md", 860, "supported runtimes"),
    ref.vercelSdk("FUNCTIONS.md", 1, "standalone functions for tree-shaking"),
    ref.aws("clients/client-s3/src/commands/GetObjectCommand.ts", undefined, "modular commands"),
  ],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    if (!tsPackage(ctx.subject) || !packageBuilds(ctx.subject)) return { na: "no package.json above the TypeScript entry" };
    return ctx.role("get") || ctx.role("list") ? true : { na: "the API has no get or list operation to call" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = tsBinding(ctx.subject, role.opKey);
    if (!binding) return ctx.unknown(`the manifest has no TypeScript binding for ${role.opKey}`);
    const builds = packageBuilds(ctx.subject)!;
    const json = JSON.parse(readFileSync(join(builds.dir, "package.json"), "utf8")) as { exports?: unknown };
    const exportsRoot = rootExport(json.exports);
    const evidence: EvidenceRef[] = [];
    const failures: string[] = [];
    const gaps: string[] = [];
    const unmeasured: string[] = [];

    // 2. The edge and browser graphs.
    for (const [runtime, conditions] of EDGE) {
      const target = resolveConditions(exportsRoot, conditions) ?? (builds.esm ? builds.esm.slice(builds.dir.length + 1) : undefined);
      const file = target ? join(builds.dir, target) : undefined;
      if (!file || !existsSync(file)) {
        unmeasured.push(`${runtime}: no build resolves`);
        continue;
      }
      const found = nodeImports(file);
      evidence.push({ kind: "file", summary: `${runtime} resolves to ${target}; its static import graph reaches ${found.length ? found.slice(0, 4).map((hit) => `${hit.builtin} (${hit.from.slice(builds.dir.length + 1)})`).join(", ") : "no Node built-in"}` });
      if (found.length) failures.push(`the ${runtime} build imports Node built-ins on its core path (${[...new Set(found.map((hit) => hit.builtin))].slice(0, 3).join(", ")})`);
    }

    // 1. A real call in each runtime.
    const server = await ctx.server();
    const pkgHints = ctx.subject.hosts?.ts;
    const credentials = pkgHints?.credentials ?? { apiKey: "bench-canary-0" };
    const values = binding.args.map((slot) => (slot.slot === "path" ? role.args.path[slot.name] : (role.args as unknown as Record<string, unknown>)[slot.slot]));
    const prelude = constructPrelude(ctx.subject);
    const runtimes: Array<{ name: string; bin?: string; conditions: string[]; argv: (script: string) => string[]; env: Record<string, string> }> = [
      { name: "node", bin: process.execPath, conditions: ["node", "import"], argv: (script) => [script], env: {} },
      { name: "bun", bin: await which("bun"), conditions: ["bun", "node", "import"], argv: (script) => ["--no-install", script], env: { BUN_INSTALL_CACHE_DIR: join(ctx.scratch, "bun-cache") } },
      { name: "deno", bin: await which("deno"), conditions: ["deno", "import"], argv: (script) => ["run", "--no-config", "--no-prompt", "--allow-net=127.0.0.1", "--allow-read", "--allow-env", script], env: { DENO_DIR: join(ctx.scratch, "deno-dir"), DENO_NO_UPDATE_CHECK: "1" } },
    ];
    const baseEnv = pkgHints?.baseUrlEnv ? { [pkgHints.baseUrlEnv]: server.url } : {};
    let seq = 0;
    for (const runtime of runtimes) {
      if (!runtime.bin) {
        unmeasured.push(`${runtime.name} is not installed`);
        continue;
      }
      const target = resolveConditions(exportsRoot, runtime.conditions) ?? (builds.esm ? builds.esm.slice(builds.dir.length + 1) : undefined);
      const entry = target ? join(builds.dir, target) : tsPackage(ctx.subject)!.entry;
      seq += 1;
      const script = join(ctx.scratch, `c4-${runtime.name}.mjs`);
      writeFileSync(script, RUN_SOURCE(prelude, pathToFileURL(entry).href, binding.path, values, server.url, credentials));
      server.load({ steps: [{ match: role.match, respond: [role.ok()] }] });
      server.openWindow(`c4-${runtime.name}-${seq}`);
      const result = await runProcess(runtime.bin, runtime.argv(script), { cwd: ctx.scratch, timeoutMs: 90_000, env: { ...runtime.env, ...baseEnv, NO_COLOR: "1" } });
      const wire = await server.closeWindow({ maxWaitMs: 2_000 });
      const line = result.stdout.split("\n").find((text) => text.startsWith("BENCH-C4 "));
      const report = line ? (JSON.parse(line.slice("BENCH-C4 ".length)) as { ok: boolean; name?: string; message?: string }) : undefined;
      const ok = Boolean(report?.ok) && wire.length > 0;
      evidence.push({ kind: "exit", summary: `${runtime.name} (${entry.slice(builds.dir.length + 1)}): ${report ? (report.ok ? `the call returned, ${wire.length} request(s) on the wire` : `${report.name}: ${report.message}`) : `no result (exit ${result.exit}): ${tail(result.stderr || result.stdout, 2).slice(0, 200)}`}` });
      if (!ok) (runtime.name === "node" ? failures : gaps).push(`one call does not work in ${runtime.name}`);
    }

    // 3. One resource without the whole client.
    const resource = binding.path.length > 1 ? binding.path[0]! : undefined;
    const subpaths = json.exports && typeof json.exports === "object" && !Array.isArray(json.exports) ? Object.keys(json.exports as object).filter((key) => key.startsWith("./")) : [];
    const kebab = resource?.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    const candidates = resource ? [`./resources/${resource}`, `./resources/${kebab}`, `./${resource}`, `./${kebab}`] : [];
    const direct = candidates.find((key) => subpaths.includes(key));
    const pattern = subpaths.find((key) => /\*/.test(key) && /resources/.test(key));
    let moduleFile: string | undefined;
    if (direct) moduleFile = resolveConditions((json.exports as Record<string, unknown>)[direct], ["import", "node"]);
    else if (pattern && resource) {
      const target = resolveConditions((json.exports as Record<string, unknown>)[pattern], ["import", "node"]);
      for (const name of [resource, kebab]) {
        const file = target?.replace("*", name!);
        if (file && existsSync(join(builds.dir, file))) {
          moduleFile = file;
          break;
        }
      }
    }
    if (!moduleFile) gaps.push(`the package exports no module for the ${resource ?? "role's"} resource alone, so one operation cannot be imported without the whole client`);
    else {
      const bun = runtimes.find((runtime) => runtime.name === "bun")?.bin;
      const others = (ctx.subject.manifest?.operations ?? []).filter((row) => row.ts?.kind === "ts" && row.ts.path[0] !== resource).map((row) => row.key.split("#")[0]!.split(" ")[1]!.replace(/\{[^}]+\}.*$/, "")).filter((path) => path.length > 3);
      if (!bun) unmeasured.push("bun is not installed, so the resource bundle is not measured");
      else {
        const out = join(ctx.scratch, "c4-bundle.js");
        const built = await runProcess(bun, ["build", join(builds.dir, moduleFile), "--target=browser", "--outfile", out], { cwd: ctx.scratch, timeoutMs: 120_000, env: { BUN_INSTALL_CACHE_DIR: join(ctx.scratch, "bun-cache") } });
        if (built.exit !== 0 || !existsSync(out)) unmeasured.push(`bun build of ${moduleFile} failed: ${tail(built.stderr || built.stdout, 2).slice(0, 160)}`);
        else {
          const bundle = readFileSync(out, "utf8");
          const leaked = [...new Set(others)].filter((path) => bundle.includes(`"${path}`) || bundle.includes(`\`${path}`));
          evidence.push({ kind: "file", summary: `${moduleFile} bundles to ${bundle.length} bytes; ${others.length ? `${leaked.length} of ${new Set(others).size} other resources' paths inside` : "no other bound resource to look for"}` });
          if (leaked.length) gaps.push(`importing ${moduleFile} pulls in other resources (${leaked.slice(0, 3).join(", ")})`);
        }
      }
    }

    if (failures.length) return ctx.fail(failures.join("; "), evidence);
    if (gaps.length) return ctx.partial(`${gaps.join("; ")}${unmeasured.length ? `; not measured: ${unmeasured.join(", ")}` : ""}`, evidence);
    if (unmeasured.length) return ctx.unknown(`every measured part holds; not measured: ${unmeasured.join(", ")}`, evidence);
    return ctx.pass("one call works in Node, Bun and Deno, the workerd, edge-light and browser builds import no Node built-in, and one resource imports without the others", evidence);
  },
  redFixtures: [
    {
      id: "node-builtin-on-core-path",
      describe: "the client core imports node:fs at module load",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const file = "dist/sdk/core/client.mjs";
        const text = readFileSync(join(base.root, file), "utf8");
        return fx.mutate(base, replaceInFile(file, text, `import { readFileSync as benchNodeOnly } from "node:fs";\nvoid benchNodeOnly;\n${text}`, "a Node built-in on the core path"));
      },
    },
  ],
});
