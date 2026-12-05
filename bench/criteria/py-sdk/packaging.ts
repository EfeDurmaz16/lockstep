// py-sdk packaging, testing and agent rows read from the built artifacts: X1 the SDK ships tests (one
// per operation, sync and async); X2 its CI tests every Python from the declared floor to the newest;
// V4 packaging metadata and support window; G1 a machine-readable operation catalog in the wheel; G3 a
// consumer AGENTS.md or llms.txt in the wheel that names Python methods; N4 sub-resources nest and no
// resource class grows past about 15 methods.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import type { RunContext } from "../../core/criterion.js";
import { buildDists, NO_ARGS, pyPackage, pyprojectDir, pyWorker, readText, runProbe, WHEEL_ONLY, wheelHeader, wheelOf, type WheelInfo } from "./support.js";

function pyproject(dir: string | undefined): string {
  return dir ? (readText(join(dir, "pyproject.toml")) ?? "") : "";
}

/** The minor versions from requires-python's floor to the newest classifier ("3.9" ... "3.14"). */
function supportWindow(text: string): { floor?: number; newest?: number } {
  const floor = /requires-python\s*=\s*"[^"]*>=\s*3\.(\d+)/.exec(text)?.[1];
  const classifiers = [...text.matchAll(/Programming Language :: Python :: 3\.(\d+)/g)].map((match) => Number(match[1]));
  return { ...(floor ? { floor: Number(floor) } : {}), ...(classifiers.length ? { newest: Math.max(...classifiers) } : {}) };
}


/** V4 on a published wheel: the METADATA headers stand for pyproject.toml; the sdist is not pinned. */
function wheelMetadataVerdict(ctx: RunContext, wheel: WheelInfo) {
  const requires = wheelHeader(wheel, "Requires-Python") ?? "";
  const floor = /3\.(\d+)/.exec(requires)?.[1];
  const classifiers = wheel.headers.Classifier ?? [];
  const versions = new Set(classifiers.flatMap((line) => /^Programming Language :: Python :: 3\.(\d+)$/.exec(line)?.[1] ?? []).map(Number));
  const deps = (wheel.headers["Requires-Dist"] ?? []).filter((dep) => !/;\s*extra\s*==/.test(dep));
  const pinned = deps.filter((dep) => /(?<![!<>~=])==/.test(dep) && !/[<>]|~=|!=/.test(dep));
  const evidence: EvidenceRef[] = [{ kind: "file", summary: `${wheel.distInfo}: Requires-Python ${requires || "absent"}; ${versions.size} version classifiers; ${deps.length} runtime requirements; license ${wheelHeader(wheel, "License-Expression") ?? wheelHeader(wheel, "License") ?? "absent"}; ${(wheel.headers["Project-URL"] ?? []).length} project URLs` }];
  if (!floor) return ctx.fail("the wheel declares no Requires-Python", evidence);
  if (pinned.length) return ctx.fail(`runtime dependencies are pinned, not ranged: ${pinned.join(", ")}`, evidence);
  const gaps: string[] = [];
  const low = Number(floor);
  const newest = versions.size ? Math.max(...versions) : undefined;
  if (!classifiers.includes("Typing :: Typed")) gaps.push("no Typing :: Typed classifier");
  if (!versions.size) gaps.push("no Python version classifiers");
  else if (newest !== undefined) {
    const missing = Array.from({ length: newest - low + 1 }, (_, index) => low + index).filter((minor) => !versions.has(minor));
    if (missing.length) gaps.push(`no classifier for ${missing.map((minor) => `3.${minor}`).join(", ")}`);
  }
  if (!wheelHeader(wheel, "License-Expression") && !wheelHeader(wheel, "License") && !classifiers.some((line) => line.startsWith("License ::"))) gaps.push("no license");
  if (!(wheel.headers["Project-URL"] ?? []).length && !wheelHeader(wheel, "Home-page")) gaps.push("no project URLs");
  if (low < 10) gaps.push(`the floor 3.${low} is past its end of life`);
  // The sdist is not part of a pinned wheel, and building one would run the exemplar's build backend: that
  // half is not measured, so a wheel with no other gap is unknown, not pass (and not partial).
  const unmeasured = "the sdist is not part of the pinned artifact, so the wheel-and-sdist half was not checked";
  if (gaps.length) return ctx.partial(`ranged dependencies and a declared floor; ${gaps.join("; ")}; ${unmeasured}`, evidence);
  return ctx.unknown(`the wheel's METADATA holds every part the rule names; ${unmeasured}`, evidence);
}

export const x1 = defineCriterion({
  id: "py-sdk/X1",
  area: "py-sdk",
  version: 3,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("tests/api_resources/", undefined, "one file per resource"), ref.openai("scripts/test", 12, "a mock server starts first")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    // v2: a subject that is only the published wheel has tests in a repo bench does not hold: unknown, not n/a.
    const project = pyprojectDir(pyPackage(ctx.subject)!);
    if (!project) return ctx.unknown(WHEEL_ONLY);
    const files = listFiles(project, (path) => /(^|\/)(node_modules|dist|go|\.venv)(\/|$)/.test(path)).filter((file) => /(^|\/)tests?\//.test(file) && file.endsWith(".py"));
    const tests = files.reduce((sum, file) => sum + (readFileSync(join(project, file), "utf8").match(/^\s*(async\s+)?def test_\w+/gm) ?? []).length, 0);
    const ops = ctx.subject.manifest?.operations.length ?? 0;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${files.length} Python test files, ${tests} test functions, ${ops} operations` }];
    if (tests < ops * 2) return ctx.fail(`the SDK ships ${tests} test functions for ${ops} operations (one per operation, sync and async, is ${ops * 2})`, evidence);
    return ctx.unknown(`${tests} test functions for ${ops} operations; bench does not run the kit's own suite yet, so whether they pass offline is not measured`, evidence);
  },
  redFixtures: [
    {
      id: "no-tests",
      describe: "the Python tests are emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["tests/**/*.py"], /^(\s*)(async\s+)?def test_\w+/gm, "$1$2def _bench_emptied", "empty every test function"));
      },
    },
  ],
});

export const x2 = defineCriterion({
  id: "py-sdk/X2",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("pyproject.toml", undefined, "classifiers 3.10 to 3.14"), ref.openai("scripts/test-pydantic-v1", undefined, "both pydantic majors")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return pyPackage(ctx.subject) ? true : { na: "the manifest names no Python package" };
  },
  async run(ctx) {
    // v2: CI lives in the source repo; on a subject that is only the published wheel this is unknown, not n/a.
    const project = pyprojectDir(pyPackage(ctx.subject)!);
    if (!project) return ctx.unknown(WHEEL_ONLY);
    const window = supportWindow(pyproject(project));
    if (window.floor === undefined || window.newest === undefined) return ctx.fail("pyproject.toml declares no requires-python floor or no Python version classifiers");
    const workflows = listFiles(project, (path) => /(^|\/)(node_modules|dist|go)(\/|$)/.test(path)).filter((file) => /\.(ya?ml)$/.test(file) && /(^|\/)(ci|\.github\/workflows)\//.test(file));
    const tested = new Set<number>();
    for (const file of workflows) {
      const text = readFileSync(join(project, file), "utf8");
      for (const match of text.matchAll(/python(?:-version)?\s*:\s*\[([^\]]*)\]/g)) for (const version of match[1]!.matchAll(/3\.(\d+)/g)) tested.add(Number(version[1]));
      for (const match of text.matchAll(/python-version\s*:\s*["']?3\.(\d+)/g)) tested.add(Number(match[1]));
    }
    const wanted = Array.from({ length: window.newest - window.floor + 1 }, (_, index) => window.floor! + index);
    const missing = wanted.filter((minor) => !tested.has(minor));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `supports 3.${window.floor} to 3.${window.newest}; CI (${workflows.join(", ") || "none"}) tests ${[...tested].sort((a, b) => a - b).map((minor) => `3.${minor}`).join(", ") || "nothing"}` }];
    if (!tested.has(window.floor)) return ctx.fail(`the declared floor 3.${window.floor} is never tested in CI`, evidence);
    if (missing.length) return ctx.partial(`CI tests ${tested.size} of ${wanted.length} supported versions; untested: ${missing.map((minor) => `3.${minor}`).join(", ")}`, evidence);
    return ctx.pass(`CI tests every Python from 3.${window.floor} to 3.${window.newest}`, evidence);
  },
  redFixtures: [
    {
      id: "floor-untested",
      describe: "the CI matrix drops the declared floor",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("ci/lockstep.yml", 'python: ["3.9","3.14"]', 'python: ["3.14"]', "test only the newest Python"));
      },
    },
  ],
});

// v3: when the subject carries a built wheel (a published exemplar, composite or not), its METADATA and
// RECORD are what is judged, and nothing is built. v2 preferred a pyproject.toml when one was present,
// so on the composite openai-python it judged the repository's pyproject and ran the exemplar's build
// backend, and the shipped wheel's METADATA was never read.
export const v4 = defineCriterion({
  id: "py-sdk/V4",
  area: "py-sdk",
  version: 3,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("pyproject.toml", 1, "metadata"), ref.azureGuide("docs/python/design.md", 690, "python-general-supply-sdist")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const pkg = pyPackage(ctx.subject);
    return pkg && (pyprojectDir(pkg) || wheelOf(pkg)) ? true : { na: "no Python project and no wheel" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    // A published wheel states the metadata in its METADATA file; that is the artifact users install.
    const wheel = wheelOf(pkg);
    if (wheel) return wheelMetadataVerdict(ctx, wheel);
    const text = pyproject(pyprojectDir(pkg));
    const window = supportWindow(text);
    const evidence: EvidenceRef[] = [];
    if (window.floor === undefined) return ctx.fail("pyproject.toml declares no requires-python", evidence);
    const deps = /^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m.exec(text)?.[1] ?? "";
    const pinned = [...deps.matchAll(/"([^"]+)"/g)].map((match) => match[1]!).filter((dep) => /==/.test(dep));
    if (pinned.length) return ctx.fail(`runtime dependencies are pinned, not ranged: ${pinned.join(", ")}`, evidence);
    const gaps: string[] = [];
    if (!/Typing :: Typed/.test(text)) gaps.push("no Typing :: Typed classifier");
    const versions = new Set([...text.matchAll(/Programming Language :: Python :: 3\.(\d+)/g)].map((match) => Number(match[1])));
    const missing = window.newest ? Array.from({ length: window.newest - window.floor + 1 }, (_, index) => window.floor! + index).filter((minor) => !versions.has(minor)) : [];
    if (!versions.size) gaps.push("no Python version classifiers");
    else if (missing.length) gaps.push(`no classifier for ${missing.map((minor) => `3.${minor}`).join(", ")}`);
    if (!/^\s*license\s*=|License ::/m.test(text)) gaps.push("no license");
    if (!/\[project\.urls\]|^\s*urls\s*=/m.test(text)) gaps.push("no project URLs");
    if (window.floor < 10) gaps.push(`the floor 3.${window.floor} is past its end of life`);
    const dists = await buildDists(ctx, pkg);
    if (dists.why) return ctx.unknown(`the wheel and sdist could not be built: ${dists.why}`, evidence);
    if (!dists.wheel || !dists.sdist) gaps.push(`no ${dists.wheel ? "sdist" : "wheel"} was built`);
    evidence.push({ kind: "file", summary: `requires-python >=3.${window.floor}; ${versions.size} version classifiers; wheel ${dists.wheel?.length ?? 0} entries, sdist ${dists.sdist?.length ?? 0} entries; ${gaps.join("; ") || "no gap"}` });
    if (gaps.length) return ctx.partial(`ranged dependencies and a declared floor; ${gaps.join("; ")}`, evidence);
    return ctx.pass("requires-python, a classifier per version, Typing :: Typed, license, project URLs, ranged dependencies, and both a wheel and an sdist", evidence);
  },
  redFixtures: [
    {
      id: "no-floor",
      describe: "pyproject.toml loses requires-python",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("pyproject.toml", /^requires-python = .*$/m, "", "drop requires-python"));
      },
    },
  ],
});

const CATALOG = /(^|\/)(surface-manifest[^/]*|catalog|operations|tools|openapi)\.(json|ya?ml)$/i;

// v3: a carried wheel's RECORD is read even when a pyproject.toml is also present (a composite
// exemplar), so the exemplar's build backend is never run and the shipped wheel is what is judged.
export const g1 = defineCriterion({
  id: "py-sdk/G1",
  area: "py-sdk",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("src/openai/lib/_tools.py", 42, "pydantic_function_tool")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const pkg = pyPackage(ctx.subject);
    return pkg && (pyprojectDir(pkg) || wheelOf(pkg)) ? true : { na: "no Python project and no wheel" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    // A published wheel lists its files in RECORD; there is nothing to build.
    const pinned = wheelOf(pkg);
    const dists: { wheel?: string[]; why?: string } = pinned ? { wheel: pinned.entries } : await buildDists(ctx, pkg);
    if (dists.why || !dists.wheel) return ctx.unknown(`the wheel could not be built: ${dists.why ?? "no wheel"}`);
    const prefix = `${pkg.module.replace(/\./g, "/")}/`;
    const catalog = dists.wheel.filter((entry) => entry.startsWith(prefix) && CATALOG.test(entry));
    const worker = await pyWorker(ctx, { probes: { "probe:introspect": { kind: "introspect", module: pkg.module } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report } = await runProbe(worker, "probe:introspect", NO_ARGS);
    const helpers = ((report?.public as string[] | undefined) ?? []).filter((name) => /^(tools|tool_definitions|as_tools|function_tools|operations)$/.test(name));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `wheel: ${dists.wheel.length} entries, catalog files ${catalog.join(", ") || "none"}; tool helpers ${helpers.join(", ") || "none"}` }];
    if (!catalog.length && !helpers.length) return ctx.fail("the wheel ships no operation catalog and the package has no tool-definition helper", evidence);
    if (!catalog.length || !helpers.length) return ctx.partial(catalog.length ? "the wheel ships a catalog but no helper turns it into tool definitions" : "a tool helper exists but no catalog file ships in the wheel", evidence);
    return ctx.pass(`the wheel ships ${catalog[0]} and ${helpers[0]}() builds tool definitions from it`, evidence);
  },
  redFixtures: [
    {
      id: "no-catalog",
      describe: "the package drops any tools helper (and ships no catalog file)",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const init = readText(join(base.root, "src/harbor/__init__.py")) ?? "";
        return fx.mutate(base, writeFile("src/harbor/__init__.py", `${init}\n\n# bench red fixture: no tool helper\nfor _bench_name in ("tools", "tool_definitions", "as_tools", "function_tools"):\n    globals().pop(_bench_name, None)\n`, "no tools helper"));
      },
    },
  ],
});

// v3: a carried wheel's RECORD is read even when a pyproject.toml is also present (a composite
// exemplar), so the exemplar's build backend is never run and the shipped wheel is what is judged.
export const g3 = defineCriterion({
  id: "py-sdk/G3",
  area: "py-sdk",
  version: 3,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("AGENTS.md", undefined, "contributor notes; consumer notes are open ground")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const pkg = pyPackage(ctx.subject);
    return pkg && (pyprojectDir(pkg) || wheelOf(pkg)) ? true : { na: "no Python project and no wheel" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    // A published wheel is judged by what it ships (its RECORD); an agent doc outside it is not visible.
    const pinned = wheelOf(pkg);
    if (pinned) {
      const shipped = pinned.entries.filter((entry) => /(^|\/)(AGENTS\.md|llms(-full)?\.txt)$/.test(entry));
      // The project beside the wheel (a composite exemplar's repository), read as a kit's project is.
      const project = pyprojectDir(pkg);
      const local = project ? readdirSync(project).filter((name) => /^(AGENTS\.md|llms(-full)?\.txt|CLAUDE\.md)$/.test(name) && (readText(join(project, name)) ?? "").trim().length >= 200) : [];
      const evidence: EvidenceRef[] = [{ kind: "file", summary: `the pinned wheel (${pinned.distInfo}): agent docs ${shipped.join(", ") || "none"}${project ? `; in the project beside it: ${local.join(", ") || "none"}` : ""}` }];
      if (!shipped.length) return local.length ? ctx.partial(`${local.join(", ")} exist but are not in the wheel`, evidence) : ctx.fail("the wheel ships no AGENTS.md or llms.txt for the package", evidence);
      const methods = (ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.python?.kind === "python" ? [row.python.path.join(".")] : []));
      const text = shipped.map((entry) => readText(join(pkg.importRoot, entry)) ?? "").join("\n");
      const named = methods.filter((method) => text.includes(`${method}(`)).length;
      if (!named) return ctx.partial("the wheel ships an agent doc that names no Python method of the client", evidence);
      return ctx.pass(`the wheel ships ${shipped[0]} naming ${named} Python methods`, evidence);
    }
    const project = pyprojectDir(pkg)!;
    const names = readdirSync(project).filter((name) => /^(AGENTS\.md|llms(-full)?\.txt|CLAUDE\.md)$/.test(name));
    const docs = names.map((name) => ({ name, text: readText(join(project, name)) ?? "" })).filter((doc) => doc.text.trim().length >= 200);
    const methods = (ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.python?.kind === "python" ? [row.python.path.join(".")] : []));
    const pythonNamed = (text: string) => methods.filter((method) => text.includes(`.${method}(`) || text.includes(`${method}(`)).length;
    const dists = await buildDists(ctx, pkg);
    const inWheel = (dists.wheel ?? []).filter((entry) => /(^|\/)(AGENTS\.md|llms(-full)?\.txt)$/.test(entry));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `agent docs in the project: ${docs.map((doc) => `${doc.name} (${pythonNamed(doc.text)} of ${methods.length} Python methods named)`).join(", ") || "none"}; in the wheel: ${inWheel.join(", ") || "none"}${dists.why ? ` (wheel not built: ${dists.why})` : ""}` }];
    if (!docs.length) return ctx.fail("no AGENTS.md or llms.txt for the package", evidence);
    if (dists.why) return ctx.unknown(`the wheel could not be built: ${dists.why}`, evidence);
    const best = Math.max(...docs.map((doc) => pythonNamed(doc.text)));
    if (!inWheel.length) return ctx.partial(`${docs.map((doc) => doc.name).join(", ")} exist but are not in the wheel`, evidence);
    if (best === 0) return ctx.partial("the agent doc ships in the wheel but names no Python method of the client", evidence);
    return ctx.pass(`the wheel ships ${inWheel[0]} naming ${best} Python methods`, evidence);
  },
  redFixtures: [
    {
      id: "no-agent-docs",
      describe: "AGENTS.md and llms.txt are emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("AGENTS.md", "", "empty AGENTS.md"), writeFile("llms.txt", "", "empty llms.txt"), writeFile("llms-full.txt", "", "empty llms-full.txt"));
      },
    },
  ],
});

const NESTED_BUDGET = 15;

export const n4 = defineCriterion({
  id: "py-sdk/N4",
  area: "py-sdk",
  version: 2,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.azureGuide("docs/python/design.md", 450, "python-client-hierarchy"), ref.stripe("README.md", undefined, "client.v1.customers.balance_transactions")],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    return (ctx.subject.manifest?.operations ?? []).some((row) => row.python) ? true : { na: "the manifest has no python bindings" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject);
    if (!pkg) return ctx.unknown("the manifest names no Python package");
    // Methods per resource are counted on the loaded client; flattening is read from the routes.
    const worker = await pyWorker(ctx, { probes: { "probe:members": { kind: "members", module: pkg.module } } }, { env: NO_EGRESS, manifestBindings: false });
    const { report, failure } = await runProbe(worker, "probe:members", NO_ARGS);
    if (!report?.ok) return ctx.unknown(`the client could not be introspected: ${failure}`);
    const roots = new Set((ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.python?.kind === "python" && row.python.path.length > 1 ? [row.python.path[0]!] : [])));
    const perResource = new Map(Object.entries(report.resources as Record<string, string[]>).filter(([name]) => roots.has(name)).map(([name, methods]) => [name, methods.length] as const));
    const flattened = new Map<string, Set<string>>();
    for (const row of ctx.subject.manifest?.operations ?? []) {
      if (row.python?.kind !== "python") continue;
      const path = row.python.path;
      const route = row.key.split(" ")[1]?.split("#")[0] ?? "";
      const sub = /\/\{[^}]+\}\/([a-z_-]+)/i.exec(route)?.[1];
      if (sub && path.length === 2) flattened.set(path[0]!, new Set([...(flattened.get(path[0]!) ?? []), sub]));
    }
    const big = [...perResource].filter(([, count]) => count > NESTED_BUDGET).sort((a, b) => b[1] - a[1]);
    const wide = [...flattened].filter(([, subs]) => subs.size >= 3);
    const evidence: EvidenceRef[] = [{ kind: "result", summary: `${perResource.size} resources, largest ${[...perResource].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name, count]) => `${name} (${count})`).join(", ")}; flattened sub-collections: ${wide.map(([name, subs]) => `${name}: ${[...subs].join(", ")}`).join("; ") || "none of 3 or more"}` }];
    if (perResource.size === 0) return ctx.unknown("no resource namespace found on the client", evidence);
    if (big.some(([, count]) => count > NESTED_BUDGET * 2)) return ctx.fail(`${big[0]![0]} holds ${big[0]![1]} methods`, evidence);
    if (big.length || wide.length) return ctx.partial(`${big.length ? `${big.map(([name, count]) => `${name} (${count})`).join(", ")} over ${NESTED_BUDGET} methods` : ""}${big.length && wide.length ? "; " : ""}${wide.length ? `sub-resources flattened into ${wide[0]![0]}` : ""}`, evidence);
    return ctx.pass(`no resource holds more than ${NESTED_BUDGET} methods and sub-collections nest`, evidence);
  },
  redFixtures: [
    {
      id: "one-crowded-resource",
      describe: "the orders resource grows forty more public methods",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const file = "src/harbor/resources/orders/__init__.py";
        const text = readText(join(base.root, file)) ?? "";
        return fx.mutate(base, writeFile(file, `${text}\n\nfor _bench_index in range(40):  # bench red fixture\n    setattr(OrdersResource, f"bench_extra_{_bench_index}", lambda self: None)\n`, "forty more methods on orders"));
      },
    },
  ],
});
