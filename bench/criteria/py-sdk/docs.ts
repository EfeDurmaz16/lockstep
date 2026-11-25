// py-sdk/D1 (buyer-first): the README PyPI shows is Python-only: pip install <dist>, a short quickstart
// with env-var auth, then async, errors, pagination, retries, timeouts, logging, raw responses,
// undocumented endpoints, versioning and requirements. The README is the one pyproject.toml names; its
// first Python block is executed in the host's interpreter against the recording server.
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { NO_EGRESS } from "./auth.js";
import { ref } from "./refs.js";
import { NO_ARGS, pyPackage, pyprojectDir, pyWorker, readText, runProbe, specAnswerSteps, wheelHeader, wheelOf } from "./support.js";

/** Each required section and the heading words that count as it. */
export const PY_SECTIONS: Array<{ name: string; heading: RegExp }> = [
  { name: "installation", heading: /\binstall/i },
  { name: "quickstart", heading: /\b(usage|quick ?start|getting started|first call)\b/i },
  { name: "async", heading: /\basync/i },
  { name: "errors", heading: /\berror/i },
  { name: "pagination", heading: /\bpaginat|\bpages?\b/i },
  { name: "retries", heading: /\bretr(y|ies)/i },
  { name: "timeouts", heading: /\btimeouts?\b/i },
  { name: "logging", heading: /\blog(s|ging)?\b|\bdebug/i },
  { name: "raw responses", heading: /\braw\b|\bresponse headers\b|\baccessing raw/i },
  { name: "undocumented endpoints", heading: /\bundocumented|custom requests?|making custom|escape hatch|endpoints not in/i },
  { name: "versioning", heading: /\bversion(ing)?\b|\bsemver\b|\bsemantic/i },
  { name: "requirements", heading: /\brequirements?\b|\bsupported python|python versions?\b/i },
];

/** The readme file pyproject.toml names (readme = "X" or readme = { file = "X" }). */
function readmeOf(project: string): string | undefined {
  const text = readText(join(project, "pyproject.toml"));
  const match = text ? /^\s*readme\s*=\s*(?:"([^"]+)"|\{[^}]*file\s*=\s*"([^"]+)")/m.exec(text) : null;
  return match ? (match[1] ?? match[2]) : undefined;
}

/** The [project] name of pyproject.toml. */
function distName(project: string): string | undefined {
  const text = readText(join(project, "pyproject.toml")) ?? "";
  const section = /\[project\]([\s\S]*?)(\n\[|$)/.exec(text)?.[1] ?? "";
  return /^\s*name\s*=\s*"([^"]+)"/m.exec(section)?.[1];
}

export function fences(markdown: string): Array<{ lang: string; code: string }> {
  return [...markdown.matchAll(/^```([\w+-]*)[^\n]*\n([\s\S]*?)^```/gm)].map((match) => ({ lang: (match[1] ?? "").toLowerCase(), code: match[2] ?? "" }));
}
export function headings(markdown: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of markdown.split("\n")) {
    if (/^```/.test(line)) inFence = !inFence;
    else if (!inFence && /^#{1,4}\s/.test(line)) out.push(line.replace(/^#+\s*/, "").trim());
  }
  return out;
}

const OTHER_LANGS = new Set(["ts", "typescript", "js", "javascript", "mjs", "tsx", "go", "golang", "rust", "java", "ruby", "php", "csharp", "cs"]);

// v4: a pyproject.toml that declares its readme dynamic (dynamic = ["readme"], a build plugin writes
// it) is read through the built wheel's METADATA description, which is what PyPI shows; v3 failed it
// as "names no readme" (the openai-python composite, whose repo builds its README with a plugin).
// v5: a first block that calls an operation no role covers is run again with that operation answered
// in the spec's own response shape (bench's reading of the pinned spec), so the row measures whether
// the block runs instead of stopping at "not measured" (v4 fed it an empty body and could not tell).
// Only a request the pinned spec has no operation for is still reported as not measured.
export const d1 = defineCriterion({
  id: "py-sdk/D1",
  area: "py-sdk",
  version: 5,
  owner: 9,
  mode: "machine",
  buyerFirst: true,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.openai("README.md", 16, "Installation, then Async, Streaming, Pagination, Errors, Request IDs, Retries, Timeouts, Logging, Versioning"),
    ref.stripe("README.md", 15, "the same section set"),
  ],
  applies(ctx) {
    if (!ctx.has("python")) return { na: "the subject has no Python SDK" };
    const pkg = pyPackage(ctx.subject);
    // v3: a published wheel carries the README PyPI shows as its METADATA description.
    return pkg && (pyprojectDir(pkg) || wheelOf(pkg)) ? true : { na: "no pyproject.toml or wheel METADATA names a README for the package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const projectDir = pyprojectDir(pkg);
    const dynamicReadme = projectDir ? /^\s*dynamic\s*=\s*\[[^\]]*"readme"/m.test(readText(join(projectDir, "pyproject.toml")) ?? "") : false;
    const built = wheelOf(pkg);
    const project = projectDir && !(dynamicReadme && built) ? projectDir : undefined;
    const wheel = project ? undefined : built;
    let file: string;
    let text: string | undefined;
    let dist: string | undefined;
    if (project) {
      const named = readmeOf(project);
      if (!named) return ctx.fail("pyproject.toml names no readme, so PyPI shows none");
      file = named;
      text = readText(join(project, named));
      if (!text) return ctx.fail(`pyproject.toml names ${file}, which does not exist`);
      dist = distName(project);
    } else {
      file = `the wheel's README (${wheel!.distInfo}/METADATA)`;
      text = wheel!.description;
      dist = wheelHeader(wheel!, "Name");
      if (!text.trim()) return ctx.fail("the wheel's METADATA has no description, so PyPI shows no README");
    }
    const evidence: EvidenceRef[] = [];
    const blocks = fences(text);
    const python = blocks.filter((block) => block.lang === "python" || block.lang === "py");
    const other = blocks.filter((block) => OTHER_LANGS.has(block.lang) || /\bnpm (install|i)\b|\bpnpm add\b|\byarn add\b|\bgo get\b/.test(block.code));
    const installs = [...text.matchAll(/\bpip install\s+([^\s`'"]+)/g)].map((match) => match[1]!);
    const heads = headings(text);
    const missing = PY_SECTIONS.filter((section) => !heads.some((heading) => section.heading.test(heading))).map((section) => section.name);
    evidence.push({ kind: "text", summary: `${file}: ${python.length} Python blocks, ${other.length} other-language blocks, pip install ${installs.join(", ") || "none"}; headings: ${heads.slice(0, 14).join(" | ")}` });
    if (python.length === 0) return ctx.fail(`${file} has no Python code block`, evidence);
    if (installs.length === 0) return ctx.fail(`${file} never says pip install`, evidence);

    // v2: "Python-only" is the core of the rule, so a block in another language or another package
    // manager is a fail, not a gap (v1 gave partial; calibration against the Python regrade, which
    // graded the multi-language kit README FAIL, caught it).
    if (other.length) return ctx.fail(`${file} is not Python-only: ${other.length} code blocks in other languages or package managers (${[...new Set(other.map((block) => block.lang || "shell"))].join(", ")})`, evidence);
    const gaps: string[] = [];
    const byPath = installs.filter((target) => target.includes("/") || target.startsWith("."));
    if (byPath.length) gaps.push(`pip install points at a path (${byPath[0]}), not the distribution ${dist ?? "name"}`);
    if (missing.length) gaps.push(`no section for ${missing.join(", ")}`);
    const tsAt = text.search(/```(?:ts|typescript|js|javascript)\b/);
    const pyAt = text.search(/```(?:python|py)\b/);
    if (tsAt >= 0 && pyAt >= 0 && tsAt < pyAt) gaps.push("a TypeScript block comes before the first Python block");

    // The first Python block runs against the recording server with the API's own env names set.
    const server = await ctx.server();
    const env: Record<string, string | null> = { ...NO_EGRESS };
    const credential = ctx.subject.manifest?.env.python?.credential;
    const baseUrl = ctx.subject.manifest?.env.python?.baseUrl;
    if (credential) env[credential] = "bench-canary-readme";
    if (baseUrl) env[baseUrl] = server.url;
    const steps = (["get", "list", "create", "update", "delete"] as const).flatMap((name) => {
      const role = ctx.role(name);
      return role ? [{ match: role.match, respond: [role.ok()] }] : [];
    });
    const worker = await pyWorker(ctx, { probes: { "probe:readme": { kind: "exec", code: python[0]!.code, env } } }, { env: NO_EGRESS, manifestBindings: false });
    const fallback = { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } };
    const describe = (run: Awaited<ReturnType<typeof runProbe>>) => (run.report?.ok ? "ran" : `raised ${run.report?.name}: ${String(run.report?.str ?? run.failure).slice(0, 120)}`);
    let ran = await runProbe(worker, "probe:readme", NO_ARGS, { script: { steps, fallback } });
    evidence.push({ kind: "result", summary: `first Python block: ${describe(ran)}, ${ran.wire.length} requests reached the server` });
    // v3: a block whose requests all met bench's empty fallback (an operation no role covers) was fed a
    // body that is not the operation's shape; its failure says nothing about the README.
    const allFallback = (run: typeof ran) => run.wire.length > 0 && run.wire.every((exchange) => exchange.stepIndex === -1);
    let fedFallback = allFallback(ran);
    if (!ran.report?.ok && fedFallback) {
      const answers = specAnswerSteps(ctx, ran.wire);
      if (answers.steps.length) {
        ran = await runProbe(worker, "probe:readme", NO_ARGS, { script: { steps: [...answers.steps, ...steps], fallback } });
        evidence.push({ kind: "result", summary: `first Python block, with ${[...new Set(answers.steps.map((step) => `${step.match.method} ${String(step.match.pathPattern).replace(/^\^|\$$|\\/g, "")}`))].join(", ")} answered in the spec's response shape: ${describe(ran)}, ${ran.wire.length} requests reached the server` });
        fedFallback = allFallback(ran);
      }
    }
    if (!ran.report?.ok && fedFallback) gaps.push(`the first Python block calls an operation bench has no role for, so whether it runs was not measured (${ran.report?.name ?? "an error"} on an empty fallback body)`);
    else if (!ran.report?.ok) gaps.push(`the first Python block raises ${ran.report?.name ?? "an error"} against a local server`);

    if (gaps.length) return ctx.partial(`${file} has Python usage; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`${file} is Python-only, installs ${dist ?? "the distribution"} by name, covers every section, and its first block runs`, evidence);
  },
  redFixtures: [
    {
      id: "typescript-readme",
      describe: "the PyPI README is a TypeScript README",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("README.md", "# Harbor\n\n```sh\nnpm install harbor\n```\n\n```ts\nimport { HarborClient } from \"harbor\";\nconst client = new HarborClient();\nawait client.orders.list();\n```\n", "a README with no Python in it"));
      },
    },
  ],
});
