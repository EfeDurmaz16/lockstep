// py-sdk type rows: T1 (buyer-first) the default return value is a model with attribute access all the
// way down, lenient by default; T2 (buyer-first) 100% type completeness under pyright --verifytypes,
// py.typed in the built wheel and sdist, public names in __all__. T1 runs the call through the Python
// host and type-checks a consumer with pyright; T2 builds the package with uv and runs verifytypes.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFile, writeFile } from "../../core/mutation.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { NO_ARGS, PLAIN_DICTS_PATCH, pyBinding, pyKwargsSource, pyPackage, pyprojectDir, pyWorker, readText, runProbe, runPyright, wheelOf } from "./support.js";

/** Attribute paths into a sample body: a scalar field, a nested object field, a field of an object in a list. */
export function samplePaths(body: unknown): { top?: string; nested?: Array<string | number>; listed?: Array<string | number> } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const entries = Object.entries(body as Record<string, unknown>);
  const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const top = entries.find(([key, value]) => /^[a-z_][a-z0-9_]*$/i.test(key) && (value === null || typeof value !== "object"))?.[0];
  const nestedEntry = entries.find(([key, value]) => /^[a-z_][a-z0-9_]*$/i.test(key) && isObject(value) && Object.keys(value).some((inner) => /^[a-z_][a-z0-9_]*$/i.test(inner)));
  const listedEntry = entries.find(([key, value]) => /^[a-z_][a-z0-9_]*$/i.test(key) && Array.isArray(value) && isObject(value[0]) && Object.keys(value[0]).some((inner) => /^[a-z_][a-z0-9_]*$/i.test(inner)));
  const firstKey = (value: Record<string, unknown>) => Object.keys(value).find((inner) => /^[a-z_][a-z0-9_]*$/i.test(inner))!;
  return {
    ...(top ? { top } : {}),
    ...(nestedEntry ? { nested: [nestedEntry[0], firstKey(nestedEntry[1] as Record<string, unknown>)] } : {}),
    ...(listedEntry ? { listed: [listedEntry[0], 0, firstKey((listedEntry[1] as Array<Record<string, unknown>>)[0]!)] } : {}),
  };
}

function bodyJson(respond: { body?: unknown }): unknown {
  const body = respond.body as { json?: unknown } | undefined;
  return body && typeof body === "object" && "json" in body ? body.json : undefined;
}

export const t1 = defineCriterion({
  id: "py-sdk/T1",
  area: "py-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("src/openai/_models.py", 150, 'extra="allow": unknown fields kept'),
    ref.openai("src/openai/_client.py", 303, "_strict_response_validation defaults to False"),
    ref.azureGuide("docs/python/design.md", 211, "python-response-logical-entity"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const role = ctx.role("get") ?? ctx.role("list");
    if (!role) return { na: "the API has no get or list operation" };
    const json = bodyJson(role.ok());
    if (!json || typeof json !== "object" || Array.isArray(json)) return { na: "the main call returns no JSON object" };
    return true;
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const binding = pyBinding(ctx, role.opKey);
    const pkg = pyPackage(ctx.subject);
    if (!binding || !pkg) return ctx.unknown(`no python binding or package for ${role.opKey}`);
    const ok = role.ok();
    const json = { ...(bodyJson(ok) as Record<string, unknown>), bench_unknown_field: "kept" };
    const paths = samplePaths(bodyJson(ok));
    if (!paths.top) return ctx.unknown("the sample body has no scalar field to read");
    const attrs = [[paths.top], ...(paths.nested ? [paths.nested] : []), ...(paths.listed ? [paths.listed] : []), ["bench_unknown_field"]];
    const probes = { "probe:call": { kind: "call" as const, binding, attrs } };
    const worker = await pyWorker(ctx, { probes }, { env: NO_EGRESS });
    const { report, failure } = await runProbe(worker, "probe:call", role.args, { script: { steps: [{ match: role.match, respond: [{ ...ok, body: { json } }] }] } });
    if (!report) return ctx.unknown(`the probe did not run: ${failure}`);
    if (!report.ok) return ctx.unknown(`the main call raised ${report.name}: ${String(report.str).slice(0, 160)}`);
    const evidence: EvidenceRef[] = [];
    const access = report.access ?? [];
    const line = (path: Array<string | number>) => access.find((entry) => JSON.stringify(entry.path) === JSON.stringify(path));
    evidence.push({ kind: "result", summary: `the call returns ${report.module}.${report.type}${report.mapping ? " (a mapping)" : ""}; attribute access: ${access.map((entry) => `${entry.path.join(".")} ${entry.ok ? "ok" : "fails"}`).join(", ")}` });
    if (report.mapping || !line([paths.top])?.ok) return ctx.fail(`the default return value is ${report.type}${report.mapping ? ", a plain mapping" : ""}: result.${paths.top} ${line([paths.top])?.error ?? "fails"}`, evidence);

    const gaps: string[] = [];
    for (const path of [paths.nested, paths.listed]) if (path && !line(path)?.ok) gaps.push(`result.${path.join(".")} has no attribute access (${line(path)?.error ?? "?"})`);
    const kept = line(["bench_unknown_field"])?.ok || JSON.stringify(report.value ?? {}).includes("bench_unknown_field");
    if (!kept) gaps.push("an unknown response field is dropped");

    // Static: a consumer that reads the field must type-check.
    const credential = Object.keys((ctx as OwnedRunContext).loadSpec("python").credentials ?? {})[0] ?? "api_key";
    const kwargs = pyKwargsSource(binding, role.args);
    if (pkg.clientClass && kwargs !== undefined) {
      const consumer = [`from ${pkg.module} import ${pkg.clientClass}`, "", `client = ${pkg.clientClass}(${credential}="k")`, `result = client.${binding.path.join(".")}(${kwargs})`, `print(result.${paths.top})`, ""].join("\n");
      const checked = await runPyright(ctx, pkg, ["--outputjson", "t1_consumer.py"], { "t1_consumer.py": consumer });
      if (!checked.ran) gaps.push(`the consumer could not be type-checked (${checked.why})`);
      else {
        const errors = (checked.json?.generalDiagnostics ?? []).filter((diagnostic) => diagnostic.severity === "error");
        evidence.push({ kind: "typecheck", summary: `pyright on result.${paths.top}: ${errors.length} errors${errors[0] ? `: ${errors[0].message.split("\n")[0]}` : ""}` });
        if (errors.length) gaps.push(`pyright rejects result.${paths.top}: ${errors[0]!.message.split("\n")[0]}`);
      }
    } else gaps.push("the consumer could not be written (no client class or keyword mapping)");
    if (gaps.length) return ctx.partial(`result.${paths.top} works at runtime on ${report.type}; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the main call returns ${report.type} with attribute access all the way down, unknown fields kept, and pyright accepts result.${paths.top}`, evidence);
  },
  redFixtures: [
    {
      id: "plain-dicts",
      describe: "every resource method returns a plain dict",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        return fx.mutate(base, writeFile("src/harbor/__init__.py", init + PLAIN_DICTS_PATCH, "resource methods return plain dicts"));
      },
    },
  ],
});

/** Lists the entries of a wheel (zip) or an sdist (tar.gz) with the system tools. */
async function archiveEntries(path: string): Promise<string[] | undefined> {
  const result = path.endsWith(".whl") ? await runProcess("unzip", ["-Z1", path], { timeoutMs: 30_000 }) : await runProcess("tar", ["-tzf", path], { timeoutMs: 30_000 });
  return result.exit === 0 ? result.stdout.split("\n").filter(Boolean) : undefined;
}

export const t2 = defineCriterion({
  id: "py-sdk/T2",
  area: "py-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/py.typed", undefined, "PEP 561 marker shipped in the package")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const evidence: EvidenceRef[] = [];
    const gaps: string[] = [];
    const verify = await runPyright(ctx, pkg, ["--verifytypes", pkg.module, "--ignoreexternal", "--outputjson"]);
    if (!verify.ran) return ctx.unknown(`pyright --verifytypes did not run: ${verify.why}`);
    const completeness = verify.json?.typeCompleteness;
    if (!completeness) return ctx.unknown(`pyright printed no type completeness: ${(verify.json?.generalDiagnostics ?? []).map((diagnostic) => diagnostic.message).join("; ").slice(0, 200)}`);
    const counts = completeness.exportedSymbolCounts ?? {};
    const total = (counts.withKnownType ?? 0) + (counts.withAmbiguousType ?? 0) + (counts.withUnknownType ?? 0);
    const score = completeness.completenessScore;
    evidence.push({ kind: "typecheck", summary: `verifytypes ${pkg.module}: score ${score}, ${counts.withKnownType ?? 0} of ${total} symbols known, ${counts.withAmbiguousType ?? 0} ambiguous, ${counts.withUnknownType ?? 0} unknown` });
    if (total === 0) return ctx.fail(`verifytypes found no exported symbols: ${(verify.json?.generalDiagnostics ?? []).map((diagnostic) => diagnostic.message).join("; ").slice(0, 200)}`, evidence);
    if (score < 1) return ctx.fail(`type completeness is ${(score * 100).toFixed(1)}%, not 100% (${counts.withUnknownType ?? 0} unknown, ${counts.withAmbiguousType ?? 0} ambiguous)`, evidence);
    if (!existsSync(join(pkg.dir, "py.typed"))) return ctx.fail("the package has no py.typed marker", evidence);

    const introspect = await pyWorker(ctx, { probes: { "probe:introspect": { kind: "introspect", module: pkg.module } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report } = await runProbe(introspect, "probe:introspect", NO_ARGS);
    if (report && report.all === null) gaps.push("the package has no __all__");
    evidence.push({ kind: "result", summary: `__all__ ${report?.all ? `lists ${(report.all as string[]).length} names` : "absent"}` });

    const project = pyprojectDir(pkg);
    if (!project) {
      // v2: a published wheel is its own artifact; its RECORD lists the files it ships. The sdist is not pinned.
      const wheel = wheelOf(pkg);
      if (!wheel) return ctx.unknown("no pyproject.toml above the package, so no wheel or sdist could be built", evidence);
      const marked = wheel.entries.some((entry) => entry === `${pkg.module.replace(/\./g, "/")}/py.typed`);
      evidence.push({ kind: "file", summary: `the pinned wheel (${wheel.distInfo}): ${wheel.entries.length} entries, py.typed ${marked ? "present" : "missing"}` });
      if (!marked) gaps.push("the wheel has no py.typed");
      gaps.push("the sdist is not part of the pinned artifact, so py.typed in the sdist was not checked");
      return ctx.partial(`verifytypes: all ${total} exported symbols known; ${gaps.join("; ")}`, evidence);
    }
    const source = join(ctx.scratch, "build-src");
    const out = join(ctx.scratch, "build-out");
    mkdirSync(out, { recursive: true });
    cpSync(project, source, { recursive: true, filter: (path) => !/[\\/](node_modules|\.git|dist|go|\.venv)$/.test(path) });
    const built = await runProcess("uv", ["build", "--wheel", "--sdist", "--out-dir", out, source], { timeoutMs: 180_000 });
    if (built.exit !== 0) return ctx.unknown(`uv build did not build the package: ${(built.stderr || built.stdout).split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 200)}`, evidence);
    const listed = await runProcess("ls", [out], { timeoutMs: 10_000 });
    const files = listed.stdout.split("\n").filter(Boolean);
    const wheel = files.find((file) => file.endsWith(".whl"));
    const sdist = files.find((file) => file.endsWith(".tar.gz"));
    for (const [label, file] of [["wheel", wheel], ["sdist", sdist]] as const) {
      if (!file) {
        gaps.push(`no ${label} was built`);
        continue;
      }
      const entries = await archiveEntries(join(out, file));
      if (!entries) return ctx.unknown(`could not list the ${label}`, evidence);
      const marked = entries.some((entry) => entry.endsWith(`${pkg.module.replace(/\./g, "/")}/py.typed`));
      evidence.push({ kind: "file", summary: `${label} ${file}: ${entries.length} entries, py.typed ${marked ? "present" : "missing"}` });
      if (!marked) gaps.push(`the ${label} has no py.typed`);
    }
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass(`verifytypes: all ${total} exported symbols known; py.typed in the package, the wheel and the sdist; __all__ present`, evidence);
  },
  redFixtures: [
    {
      id: "untyped-parameter",
      describe: "a public method's path parameter loses its annotation",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("src/harbor/resources/orders/__init__.py", "    def get(self, id: str, **request_options", "    def get(self, id, **request_options", "drop the id annotation on orders.get"));
      },
    },
  ],
});

void NO_ARGS;
export type { RunContext };
