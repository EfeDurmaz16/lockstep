#!/usr/bin/env node
// PR 6 stage S0.6, cut C1 (design-pr6 6.1 and 10): render today's three runtime templates once, with a fixed
// context, as the seed text the runtime lanes start from. The legacy templates are not edited.
//
//   node scripts/pr6/render-legacy-runtime.mjs [--seed <dir>] [--work <dir>] [--interpolations <file>]
//
// Defaults: --seed /tmp/lockstep-c2/scratch-pr6/seed, --work /tmp/lockstep-c2/scratch-pr6/m0/render,
// --interpolations scripts/pr6/interpolations.json. Needs `pnpm build` and `pnpm build:bench`; the OpenAI spec
// comes from the bench cache (BENCH_CACHE). Not shipped.
//
// How each language is rendered:
// - Python and Go. `generate` runs on the Harbor spec and on the OpenAI spec with lib/capture.mjs loaded,
//   which records the real context each template function is called with. The script then calls the built
//   template functions itself with that context, every feature switch on: Python `stream` on, the GraphQL
//   documents table present (empty for Harbor), floor 3.9 (`Optional[...]`); Go every optional file
//   (pagination, stream, form with multipart, params) and the basic-auth branch (a scheme named
//   `seed_basic` is added to the table when the spec has none, recorded in seed/manifest.json).
// - TypeScript. The runtime is one template (generateTsSdkMarked) that interleaves runtime text with
//   per-operation code and takes the whole legacy view, so it is rendered through `generate` and the
//   runtime modules the kit splits out (sdk/core/*.ts) are the seed. Harbor has no event stream and no
//   GraphQL, so a core module only the OpenAI kit carries is taken from the OpenAI render and listed in
//   seed/manifest.json.
// The second context (OpenAI) is rendered the same way and diffed against the seed:
// seed/diff-openai.patch, with the changed line counts per file in seed/manifest.json.
//
// The interpolation list: every `${...}` span in the three template files, with what replaces it in the
// native runtime (design-pr6 decision 0.4: the only generated runtime input is one constants module).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scanTemplates, TEMPLATE_FILES } from "./lib/templates.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};
const seedDir = resolve(flag("--seed", "/tmp/lockstep-c2/scratch-pr6/seed"));
const workDir = resolve(flag("--work", "/tmp/lockstep-c2/scratch-pr6/m0/render"));
const interpolationsOut = resolve(root, flag("--interpolations", "scripts/pr6/interpolations.json"));
const cache = process.env.BENCH_CACHE ?? join(root, ".bench-cache");
const cli = join(root, "dist/src/cli.js");
const capture = join(root, "scripts/pr6/lib/capture.mjs");

const PY_FLOOR_OPT = "Optional[X]";
const SEED_BASIC = "seed_basic";

const { ensureSpec } = await import(pathToFileURL(join(root, "dist/bench/core/kits.js")).href);
const py = await import(pathToFileURL(join(root, "dist/src/py-sdk/runtime.js")).href);
const go = await import(pathToFileURL(join(root, "dist/src/go/runtime.js")).href);

const contexts = {
  harbor: join(root, "examples/harbor/openapi.yaml"),
  openai: await ensureSpec("openai", cache, root),
};

/** Generate one kit with the capture hook; returns the kit dir and the captured template arguments. */
function generateCaptured(id, spec) {
  const base = join(workDir, id);
  rmSync(base, { recursive: true, force: true });
  mkdirSync(join(base, "cwd"), { recursive: true });
  const captured = join(base, "captured.json");
  const run = spawnSync(process.execPath, ["--import", capture, cli, "generate", spec, "--out", join(base, "kit"), "--skip-go-gate"], {
    cwd: join(base, "cwd"),
    encoding: "utf8",
    env: { ...process.env, PR6_CAPTURE_OUT: captured },
    maxBuffer: 64 << 20,
  });
  if (run.status !== 0) throw new Error(`generate ${id} exited ${run.status}\n${run.stderr}`);
  return { kit: join(base, "kit"), captured: JSON.parse(readFileSync(captured, "utf8")) };
}

function firstArgs(captured, module, name) {
  const found = captured[`${module}#${name}`];
  if (!found) throw new Error(`no call of ${name} in ${module} was captured`);
  return found;
}

/** Python: every module of the fixed runtime, every switch on, floor 3.9. */
function renderPython(captured) {
  const module = "/dist/src/py-sdk/runtime.js";
  const ctx = structuredClone(firstArgs(captured, module, "baseClientModule")[0]);
  if (ctx.opt?.$fn !== PY_FLOOR_OPT) throw new Error(`the captured Python context renders ${ctx.opt?.$fn}, not ${PY_FLOOR_OPT}: the kit is not on floor 3.9`);
  const brand = firstArgs(captured, module, "versionModule")[0];
  const forced = [];
  if (!ctx.stream) forced.push("stream: true");
  if (!ctx.graphqlDocuments) forced.push("graphqlDocuments: {}");
  const all = { ...ctx, opt: (inner) => `Optional[${inner}]`, stream: true, graphqlDocuments: ctx.graphqlDocuments ?? {} };
  return {
    forced,
    files: {
      "_version.py": py.versionModule(brand),
      "_constants.py": py.constantsModule(all),
      "_types.py": py.typesModule(all),
      "_utils.py": py.utilsModule(all),
      "_exceptions.py": py.exceptionsModule(all),
      "_streaming.py": py.streamingModule(all),
      "_base_client.py": py.baseClientModule(all),
    },
  };
}

/** Go: every runtime file, every switch on. */
function renderGo(captured) {
  const ctx = structuredClone(firstArgs(captured, "/dist/src/go/runtime.js", "goClientFile")[0]);
  const forced = ["pagination.go, stream.go, form.go (multipart) and params.go rendered whatever the spec uses"];
  if (!Object.values(ctx.authSchemes).some((scheme) => scheme.kind === "basic")) {
    ctx.authSchemes = { ...ctx.authSchemes, [SEED_BASIC]: { kind: "basic", in: "header", name: "Authorization" } };
    forced.push(`authSchemes.${SEED_BASIC} added so the basic-auth branch renders`);
  }
  return {
    forced,
    files: {
      "client.go": go.goClientFile(ctx),
      "errors.go": go.goErrorsFile(ctx),
      "types.go": go.goTypesFile(ctx),
      "params.go": go.goParamsFile(ctx),
      "pagination.go": go.goPaginationFile(ctx),
      "stream.go": go.goStreamFile(ctx),
      "form.go": go.goFormFile(ctx, true),
    },
  };
}

/** TypeScript: the core modules the kit splits out of the single marked template. */
function tsCore(kit) {
  const dir = join(kit, "sdk/core");
  return Object.fromEntries(readdirSync(dir).filter((name) => name.endsWith(".ts")).sort().map((name) => [name, readFileSync(join(dir, name), "utf8")]));
}

function writeTree(dir, files) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text.endsWith("\n") ? text : `${text}\n`);
}

const rendered = {};
for (const [id, spec] of Object.entries(contexts)) {
  const { kit, captured } = generateCaptured(id, spec);
  rendered[id] = { kit, python: renderPython(captured), go: renderGo(captured), ts: tsCore(kit) };
}

const harbor = rendered.harbor;
const openai = rendered.openai;
const tsBorrowed = Object.keys(openai.ts).filter((name) => !(name in harbor.ts));
const seed = {
  ts: { ...harbor.ts, ...Object.fromEntries(tsBorrowed.map((name) => [name, openai.ts[name]])) },
  python: harbor.python.files,
  go: harbor.go.files,
};
const second = { ts: openai.ts, python: openai.python.files, go: openai.go.files };

for (const language of ["ts", "python", "go"]) {
  writeTree(join(seedDir, language), seed[language]);
  writeTree(join(workDir, "openai-render", language), second[language]);
}

// The diff of the second context against the seed, and the changed lines per file.
for (const name of ["diff-openai.patch", "manifest.json"]) rmSync(join(seedDir, name), { force: true });
const diff = spawnSync("git", ["diff", "--no-index", "--no-color", "--", seedDir, join(workDir, "openai-render")], { encoding: "utf8", maxBuffer: 256 << 20 });
const patch = diff.stdout.split(seedDir).join("/seed").split(join(workDir, "openai-render")).join("/openai");
writeFileSync(join(seedDir, "diff-openai.patch"), patch);
const changed = {};
for (const language of ["ts", "python", "go"]) {
  for (const name of new Set([...Object.keys(seed[language]), ...Object.keys(second[language])])) {
    const a = join(seedDir, language, name);
    const b = join(workDir, "openai-render", language, name);
    if (!existsSync(a) || !existsSync(b)) {
      changed[`${language}/${name}`] = existsSync(a) ? "only in the seed" : "only in the second context";
      continue;
    }
    const stat = spawnSync("git", ["diff", "--no-index", "--numstat", "--", a, b], { encoding: "utf8" }).stdout.trim();
    if (!stat) continue;
    const [added, removed] = stat.split("\t");
    changed[`${language}/${name}`] = { added: Number(added), removed: Number(removed) };
  }
}

const lines = (text) => text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
const manifest = {
  schema: "pr6.runtime-seed/1",
  head: spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim(),
  context: { identity: "Harbor (examples/harbor/openapi.yaml)", pythonFloor: "3.9", second: "OpenAI (bench pinned spec openai)" },
  forced: { python: harbor.python.forced, go: harbor.go.forced, ts: tsBorrowed.map((name) => `core/${name} taken from the OpenAI render: the Harbor kit has no such module`) },
  files: Object.fromEntries(["ts", "python", "go"].flatMap((language) => Object.entries(seed[language]).map(([name, text]) => [`${language}/${name}`, { lines: lines(text) }]))),
  differsInSecondContext: changed,
};
writeFileSync(join(seedDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

// The interpolation list.
const REPLACEMENT = {
  constants: "a read of the generated constants module (identity, env names, base URL, version, auth scheme table, key tables)",
  "always-on": "an always-on feature: the branch is kept unconditionally in the runtime source",
  typing: "the single typing style for floor 3.9 written out: Optional[...] and Union[...] (decision D12)",
  "sync-twin": "written once in the async source; the sync twin is generated from it (design 5.14)",
  "fixed-package": "the fixed Go package name `runtime` (decision 0.4)",
  literal: "fixed text: the rendered value is the same for every kit and stays as literal source",
  "module-split": "gone: each runtime module is its own vendored file, so the module marks of the single file are not needed",
  emitter: "not runtime: per-operation, per-resource or per-type code that the native emitter writes from the model",
};

/** Ordered rules: the first match decides. Each rule names the language it applies to. */
const RULES = [
  ["python", "typing", (s) => /^opt\(/.test(s.expr)],
  ["python", "sync-twin", (s) => /asyncMode/.test(s.expr) || /^(authLoop|openSse|request|send|wait)\((true|false)\)$/.test(s.expr) || /^transportFailure\(/.test(s.expr) || /^(indent|configArgs|configPass|requestArgs)$/.test(s.expr)],
  ["python", "always-on", (s) => /^ctx\.graphqlDocuments \?/.test(s.expr)],
  ["python", "constants", (s) => s.fn === "pyLiteral"],
  ["python", "literal", (s) => s.fn.startsWith("exceptionsModule") || s.fn.startsWith("streamingModule")],
  ["python", "constants", (s) => /\b(brand|ctx)\.|pyLiteral\(/.test(s.expr)],
  ["go", "fixed-package", (s) => /ctx\.pkg/.test(s.expr)],
  ["go", "literal", (s) => s.expr === "GO_HEADER"],
  ["go", "emitter", (s) => /^(service\.|serviceFields|serviceInit)/.test(s.expr)],
  ["go", "always-on", (s) => /^(basicCase|basicImport|multipartCode|multipartImports)$/.test(s.expr)],
  ["go", "constants", (s) => s.fn === "authSchemeTable" || /ctx\.|authSchemeTable|ENVELOPE_SKIP|CURSOR_|LOOSE_ROW_KEYS|NESTED_CURSOR_KEYS|goString\(key\)|values\.map/.test(s.expr)],
  ["ts", "module-split", (s) => /TS_MODULE_MARK|^mark\(|^(module|source)$/.test(s.expr)],
  ["ts", "always-on", (s) => /^(sseHelper|formHelper|gqlDocs|cursorHelper|rowsHelper|okBody|logicalReturn)$/.test(s.expr)],
  ["ts", "literal", (s) => /^(FORM_MARSHAL_TS|TS_UNSAFE_EXPR)$/.test(s.expr)],
  ["ts", "constants", (s) => /\bbrand\.|api\.baseUrl|compiledAuthSchemes|api\.authRequirements|credentialNames\(|CURSOR_|ENVELOPE_SKIP|LOOSE_ROW_KEYS|NESTED_CURSOR_KEYS|IDEMPOTENCY_HEADER_JSON|gqlOps\.map/.test(s.expr)],
  ["ts", "emitter", () => true],
];

const entries = [];
const summary = {};
for (const [language, file] of Object.entries(TEMPLATE_FILES)) {
  const scan = scanTemplates(root, file);
  summary[language] = { file, interpolations: scan.spans.length, byCategory: {} };
  for (const span of scan.spans) {
    const rule = RULES.find(([lang, , test]) => lang === language && test(span));
    const category = rule ? rule[1] : "unclassified";
    summary[language].byCategory[category] = (summary[language].byCategory[category] ?? 0) + 1;
    entries.push({ language, file, line: span.line, function: span.fn, expr: span.expr.length > 160 ? `${span.expr.slice(0, 157)}...` : span.expr, category });
  }
}
const unclassified = entries.filter((entry) => entry.category === "unclassified").length;
writeFileSync(interpolationsOut, `${JSON.stringify({ schema: "pr6.interpolations/1", rule: "every ${...} span in the three legacy runtime template files (TypeScript AST), classified by the first matching rule in scripts/pr6/render-legacy-runtime.mjs", replacements: REPLACEMENT, summary, entries }, null, 2)}\n`);

for (const [language, row] of Object.entries(summary)) process.stdout.write(`${language.padEnd(7)} ${row.interpolations} interpolations: ${Object.entries(row.byCategory).map(([key, n]) => `${key} ${n}`).join(", ")}\n`);
process.stdout.write(`seed: ${seedDir} (${Object.keys(manifest.files).length} files); second-context diff: ${Object.keys(changed).length} files differ\n`);
if (unclassified) {
  process.stderr.write(`${unclassified} interpolation(s) are unclassified\n`);
  process.exit(1);
}
if (!existsSync(join(seedDir, "ts")) || !existsSync(join(seedDir, "python")) || !existsSync(join(seedDir, "go"))) process.exit(1);
