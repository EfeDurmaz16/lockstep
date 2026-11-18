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
import { NO_ARGS, pyPackage, pyprojectDir, pyWorker, readText, runProbe } from "./support.js";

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

export const d1 = defineCriterion({
  id: "py-sdk/D1",
  area: "py-sdk",
  version: 2,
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
    return pkg && pyprojectDir(pkg) ? true : { na: "no pyproject.toml names a README for the package" };
  },
  async run(ctx) {
    const pkg = pyPackage(ctx.subject)!;
    const project = pyprojectDir(pkg)!;
    const file = readmeOf(project);
    if (!file) return ctx.fail("pyproject.toml names no readme, so PyPI shows none");
    const text = readText(join(project, file));
    if (!text) return ctx.fail(`pyproject.toml names ${file}, which does not exist`);
    const evidence: EvidenceRef[] = [];
    const blocks = fences(text);
    const python = blocks.filter((block) => block.lang === "python" || block.lang === "py");
    const other = blocks.filter((block) => OTHER_LANGS.has(block.lang) || /\bnpm (install|i)\b|\bpnpm add\b|\byarn add\b|\bgo get\b/.test(block.code));
    const dist = distName(project);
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
    const ran = await runProbe(worker, "probe:readme", NO_ARGS, { script: { steps, fallback: { status: 200, headers: { "content-type": "application/json" }, body: { json: {} } } } });
    evidence.push({ kind: "result", summary: `first Python block: ${ran.report?.ok ? "ran" : `raised ${ran.report?.name}: ${String(ran.report?.str ?? ran.failure).slice(0, 120)}`}, ${ran.wire.length} requests reached the server` });
    if (!ran.report?.ok) gaps.push(`the first Python block raises ${ran.report?.name ?? "an error"} against a local server`);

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
