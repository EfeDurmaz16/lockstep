// security/SEC-08 (owner PR 8): the repo and every kit carry SECURITY.md with a contact, a lockfile,
// hashed Python build dependencies, an SBOM per release and a real Go module path. Read from the repo
// and from a fresh Harbor kit of the build (the subject itself when it is a kit).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { filesUnder, readText } from "./support.js";

const CONTACT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|https:\/\/\S*(security|advisories|report)\S*/i;
const LOCKFILES = ["pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "bun.lock"];
const PLACEHOLDER_MODULE = /^(example\.(com|org|net)|localhost|your[-_]?(org|company)|github\.com\/(your|example|owner)[-_]?\w*)\b|placeholder|changeme/i;

/** SECURITY.md by its exact name (a case-insensitive file system would also answer for docs/security.md). */
function securityMd(root: string): string | undefined {
  for (const dir of [".github", "", "docs"]) {
    const base = join(root, dir);
    if (existsSync(base) && readdirSync(base).includes("SECURITY.md")) return readText(join(base, "SECURITY.md"));
  }
  return undefined;
}

/** Workflow files of a tree: ci/*.yml and .github/workflows/*.yml. */
function workflowTexts(root: string): Array<{ file: string; text: string }> {
  return filesUnder(root)
    .filter((file) => /^(ci|\.github\/workflows)\/[^/]+\.ya?ml$/.test(file))
    .map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));
}

/** `pip install` lines that install packages without hash checking. */
function unhashedPipInstalls(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /\bpip3?\s+install\b|python3? -m pip install\b|uv pip install\b/.test(line) && !/--require-hashes|--hash[= ]/.test(line) && !/^\s*#/.test(line));
}

function checkTree(label: string, root: string, options: { goModule: boolean }): { problems: string[]; evidence: EvidenceRef[] } {
  const problems: string[] = [];
  const security = securityMd(root);
  if (!security) problems.push(`${label} has no SECURITY.md`);
  else if (!CONTACT.test(security)) problems.push(`${label} SECURITY.md names no contact`);
  const lockfile = LOCKFILES.find((file) => existsSync(join(root, file)));
  if (!lockfile) problems.push(`${label} has no lockfile`);
  const workflows = workflowTexts(root);
  const unhashed = workflows.flatMap(({ file, text }) => unhashedPipInstalls(text).map((line) => `${file}: ${line.slice(0, 80)}`));
  if (unhashed.length) problems.push(`${label} installs Python build dependencies without hashes (${unhashed.length}: ${unhashed[0]})`);
  const releases = workflows.filter(({ text }) => /\b(publish|release|upload|twine|npm publish|gh-action-pypi-publish)\b/i.test(text));
  const sbom = releases.some(({ text }) => /sbom|cyclonedx|spdx/i.test(text));
  if (releases.length === 0) problems.push(`${label} has no release workflow to attach an SBOM to`);
  else if (!sbom) problems.push(`${label} release workflow produces no SBOM`);
  if (options.goModule) {
    const gomod = readText(join(root, "go", "go.mod")) ?? readText(join(root, "go.mod"));
    const module = gomod ? /^module\s+(\S+)/m.exec(gomod)?.[1] : undefined;
    if (!gomod) problems.push(`${label} has no go.mod`);
    else if (!module || PLACEHOLDER_MODULE.test(module)) problems.push(`${label} Go module path ${module ?? "(none)"} is a placeholder`);
  }
  return {
    problems,
    evidence: [{ kind: "file", summary: `${label}: SECURITY.md ${security ? (CONTACT.test(security) ? "with a contact" : "without a contact") : "missing"}; lockfile ${lockfile ?? "missing"}; ${unhashed.length} unhashed pip installs; ${releases.length} release workflows, SBOM ${sbom ? "yes" : "no"}` }],
  };
}

export const sec08 = defineCriterion({
  id: "security/SEC-08",
  area: "security",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["tool", "kit"],
  exemplarRefs: [],
  applies: () => true,
  async run(ctx) {
    const evidence: EvidenceRef[] = [];
    const problems: string[] = [];
    if (ctx.subject.kind === "tool") {
      const repo = checkTree("the repo", ctx.subject.root, { goModule: false });
      problems.push(...repo.problems);
      evidence.push(...repo.evidence);
    }
    const kit = ctx.subject.kind === "kit" ? ctx.subject : await ctx.kit("harbor");
    const kitCheck = checkTree("the Harbor kit", kit.root, { goModule: true });
    problems.push(...kitCheck.problems);
    evidence.push(...kitCheck.evidence);
    for (const problem of problems.slice(0, 8)) evidence.push({ kind: "text", summary: problem });
    if (problems.length) return ctx.fail(`${problems.length} supply-chain gaps: ${problems.slice(0, 3).join("; ")}`, evidence);
    return ctx.pass("the repo and the kit carry SECURITY.md with a contact, a lockfile, hashed Python build installs, an SBOM step and a real Go module path", evidence);
  },
  redFixtures: [
    {
      id: "placeholder-go-module",
      describe: "the kit's go.mod names a placeholder module path",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("go/go.mod", "module example.com/bench-placeholder\n\ngo 1.22\n", "placeholder Go module path"));
      },
    },
  ],
});
