// ts-sdk docs, versioning, testing and agent rows read from the shipped package: V1 a written versioning
// and support policy; D3 a reference that lists every method and a changelog, shipped; Ag1 AGENTS.md,
// skills and a machine-readable surface; Te1 a test per operation; Te2 mechanics and ecosystem tests.
// Te1 and Te2 can only fail or say unknown here: bench does not run the kit's own suites yet.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import { runProcess } from "../../core/proc.js";
import type { EvidenceRef } from "../../core/types.js";
import { packageJson } from "./client.js";
import { ref } from "./refs.js";

function headings(markdown: string): Array<{ title: string; body: string }> {
  const out: Array<{ title: string; body: string }> = [];
  let current: { title: string; body: string } | undefined;
  let fence = false;
  for (const line of markdown.split("\n")) {
    if (/^```/.test(line)) fence = !fence;
    if (!fence && /^#{1,4}\s/.test(line)) {
      current = { title: line.replace(/^#+\s*/, "").trim(), body: "" };
      out.push(current);
    } else if (current) current.body += `${line}\n`;
  }
  return out;
}

export const v1 = defineCriterion({
  id: "ts-sdk/V1",
  area: "ts-sdk",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 848, "Semantic versioning exceptions list"), ref.stripe("README.md", 162, "TypeScript versioning policy")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const { dir } = packageJson(ctx.subject)!;
    const path = join(dir, "README.md");
    if (!existsSync(path)) return ctx.fail("the package ships no README");
    const sections = headings(readFileSync(path, "utf8"));
    const semver = sections.find((section) => /version|semver|semantic/i.test(section.title) && /semver|semantic versioning|major/i.test(section.body));
    const breaking = semver && /\bbreak/i.test(semver.body);
    const support = sections.find((section) => /requirement|support|runtime|compatib/i.test(section.title));
    const text = sections.map((section) => `${section.title}\n${section.body}`).join("\n");
    const node = /node(\.js)?\s*(v?\d+|\d+\s*or later|>=)/i.test(text);
    const typescript = /typescript\s*(v?\d+(\.\d+)?|>=|\d+\s*or later)/i.test(text);
    const evidence: EvidenceRef[] = [{ kind: "text", summary: `versioning section ${semver ? `"${semver.title}"${breaking ? " says what is breaking" : ""}` : "absent"}; support section ${support ? `"${support.title}"` : "absent"}; Node range ${node ? "named" : "absent"}; TypeScript range ${typescript ? "named" : "absent"}` }];
    if (!semver && !support) return ctx.fail("the README has no versioning policy and no support section", evidence);
    const gaps: string[] = [];
    if (!semver) gaps.push("no semver section");
    else if (!breaking) gaps.push("the versioning section does not say what counts as breaking");
    if (!node) gaps.push("no supported Node range");
    if (!typescript) gaps.push("no supported TypeScript range");
    if (gaps.length) return ctx.partial(gaps.join("; "), evidence);
    return ctx.pass("the README states the semver policy, what is breaking, and the supported Node and TypeScript ranges", evidence);
  },
  redFixtures: [
    {
      id: "no-policy",
      describe: "the README says nothing about versions or support",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("README.md", "# Harbor\n\nA client for the Harbor API.\n\n## Usage\n\n```ts\nimport { HarborClient } from \"harbor\";\n```\n", "a README with no policy"));
      },
    },
  ],
});

export const d3 = defineCriterion({
  id: "ts-sdk/D3",
  area: "ts-sdk",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("api.md", undefined, "every method and type with links"), ref.sentry("develop-docs/sdk/getting-started/standards/api-architecture.mdx", 106, "BREAKING CHANGE changelog entries with migration notes")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const { dir } = packageJson(ctx.subject)!;
    const references = ["api.md", ...listFiles(join(dir, "reference")).map((file) => `reference/${file}`)].filter((file) => existsSync(join(dir, file)) && readFileSync(join(dir, file), "utf8").trim().length > 0);
    const text = references.map((file) => readFileSync(join(dir, file), "utf8")).join("\n");
    const methods = (ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.ts?.kind === "ts" ? [row.ts.path.join(".")] : []));
    const listed = methods.filter((method) => text.includes(method));
    const changelog = existsSync(join(dir, "CHANGELOG.md"));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `reference files ${references.length}, listing ${listed.length} of ${methods.length} methods; CHANGELOG.md ${changelog ? "present" : "absent"}` }];
    if (!references.length || listed.length === 0) return ctx.fail("no reference lists the client's methods", evidence);
    const packed = await runProcess("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: dir, timeoutMs: 120_000, env: { npm_config_cache: join(ctx.scratch, "npm-cache"), npm_config_update_notifier: "false" } });
    let shipped: string[] | undefined;
    try {
      shipped = (JSON.parse(packed.stdout) as Array<{ files: Array<{ path: string }> }>)[0]?.files.map((file) => file.path);
    } catch {
      shipped = undefined;
    }
    const gaps: string[] = [];
    if (listed.length < methods.length) gaps.push(`${methods.length - listed.length} methods missing from the reference`);
    if (!changelog) gaps.push("no CHANGELOG.md");
    if (shipped === undefined) gaps.push("the tarball could not be listed");
    else if (!references.some((file) => shipped!.includes(file))) gaps.push("the reference is not in the npm tarball");
    if (!/\binterface\b|\btype\b|Types?\b/.test(text)) gaps.push("no types reference");
    if (gaps.length) return ctx.partial(`a reference lists ${listed.length} of ${methods.length} methods; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the shipped reference lists all ${methods.length} methods and their types, and a changelog ships`, evidence);
  },
  redFixtures: [
    {
      id: "no-reference",
      describe: "api.md and the reference pages are emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["api.md", "reference/*.md"], /[\s\S]+/, "", "empty the reference"));
      },
    },
  ],
});

export const ag1 = defineCriterion({
  id: "ts-sdk/Ag1",
  area: "ts-sdk",
  version: 1,
  owner: 7,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.sentry("develop-docs/sdk/getting-started/standards/repository-docs.mdx", 30, "every SDK repo MUST have an AGENTS.md"), ref.openai("AGENTS.md", undefined, "agent notes")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const roots = [...new Set([packageJson(ctx.subject)!.dir, ctx.subject.root])];
    const has = (file: string) => roots.some((root) => existsSync(join(root, file)) && readFileSync(join(root, file), "utf8").trim().length >= 200);
    const agents = has("AGENTS.md");
    const skills = roots.flatMap((root) => listFiles(join(root, "skills")).filter((file) => /SKILL\.md$/.test(file)));
    const surface = ["api.md", "llms.txt", "llms-full.txt"].filter(has).concat(roots.some((root) => existsSync(join(root, "surface-manifest.json"))) ? ["surface-manifest.json"] : []);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `AGENTS.md ${agents ? "present" : "absent"}; ${skills.length} skills; machine-readable surface: ${surface.join(", ") || "none"}` }];
    if (!agents) return ctx.fail("no AGENTS.md for coding agents", evidence);
    const gaps: string[] = [];
    if (!skills.length) gaps.push("no agent skills");
    if (!surface.length) gaps.push("no machine-readable surface (api.md, llms.txt or a manifest)");
    if (gaps.length) return ctx.partial(`AGENTS.md exists; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`AGENTS.md, ${skills.length} skills and ${surface.join(", ")} (description quality is scored under D2)`, evidence);
  },
  redFixtures: [
    {
      id: "no-agents-md",
      describe: "AGENTS.md is emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("AGENTS.md", "", "empty AGENTS.md"));
      },
    },
  ],
});

function testCases(dir: string): { files: string[]; cases: number; topics: string[] } {
  const files = listFiles(dir, (path) => /(^|\/)(node_modules|dist|go|src|\.venv)(\/|$)/.test(path)).filter((file) => /(^|\/)(tests?|__tests__|ecosystem(-tests)?)\//.test(file) && /\.(m?[jt]s|cjs)$/.test(file));
  let cases = 0;
  const topics = new Set<string>();
  for (const file of files) {
    const text = readFileSync(join(dir, file), "utf8");
    cases += (text.match(/\b(it|test)\s*\(\s*["'`]/g) ?? []).length;
    for (const topic of ["retry", "timeout", "paginat", "stream", "error"]) if (new RegExp(topic, "i").test(text) && /\b(it|test)\s*\(/.test(text)) topics.add(topic);
  }
  return { files, cases, topics: [...topics] };
}

export const te1 = defineCriterion({
  id: "ts-sdk/Te1",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("tests/api-resources/batches.test.ts", 11, "only required params, and required and optional params")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const found = testCases(ctx.subject.root);
    const ops = ctx.subject.manifest?.operations.length ?? 0;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${found.files.length} test files with ${found.cases} test cases for ${ops} operations` }];
    if (found.cases < ops) return ctx.fail(`${found.cases} test cases ship with the SDK for ${ops} operations`, evidence);
    return ctx.unknown(`${found.cases} test cases for ${ops} operations; bench does not run the kit's own suite yet, so whether a broken path fails one is not measured`, evidence);
  },
  redFixtures: [
    {
      id: "no-tests",
      describe: "the shipped test files are emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["tests/*.mjs", "tests/*.ts"], /[\s\S]+/, "", "empty the tests"));
      },
    },
  ],
});

export const te2 = defineCriterion({
  id: "ts-sdk/Te2",
  area: "ts-sdk",
  version: 1,
  owner: 6,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.anthropic("ecosystem-tests/", undefined, "bun, deno, cloudflare-worker, node-ts-strictest, tree-shaking"), ref.stripe("test/RequestSender.spec.ts", undefined, "mechanics tests")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const found = testCases(ctx.subject.root);
    const ecosystem = listFiles(ctx.subject.root, (path) => /(^|\/)node_modules(\/|$)/.test(path)).filter((file) => /(^|\/)ecosystem(-tests)?\//.test(file));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `mechanics topics tested: ${found.topics.join(", ") || "none"}; ecosystem fixture files: ${ecosystem.length}` }];
    if (found.topics.length < 3 && ecosystem.length === 0) return ctx.fail("no mechanics tests (retries, timeouts, pagination, streams, errors) and no ecosystem fixtures ship with the SDK", evidence);
    return ctx.unknown(`mechanics topics ${found.topics.join(", ")}, ${ecosystem.length} ecosystem files; bench does not run them yet`, evidence);
  },
  redFixtures: [
    {
      id: "no-tests",
      describe: "the shipped test files are emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["tests/*.mjs", "tests/*.ts"], /[\s\S]+/, "", "empty the tests"));
      },
    },
  ],
});
