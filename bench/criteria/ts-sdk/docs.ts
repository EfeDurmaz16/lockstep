// ts-sdk docs, versioning, testing and agent rows read from the shipped package: V1 a written versioning
// and support policy; D3 a reference that lists every method and type with links, and a changelog that
// names each release's changes; Ag1 AGENTS.md, skills and a machine-readable surface; Te1 a test per
// operation; Te2 mechanics and ecosystem tests.
// Te1 and Te2 can only fail or say unknown here: bench does not run the kit's own suites yet.
// C2 follow-up: D3, Ag1, Te1 and Te2 are rows about the SDK's repository. They read the package and the
// subject root (a kit is its repo; a composite exemplar has the repo at its root and the package under
// package/), and on a package-only exemplar a piece the package does not carry is unknown, not fail
// (scope.ts). v1 failed openai-node for an AGENTS.md, an api.md and tests that live in its repository.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineCriterion, type RunContext } from "../../core/criterion.js";
import { replaceInFiles, writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { EvidenceRef } from "../../core/types.js";
import { kitSpec, regenerate } from "../mcp/regen.js";
import { releaseNotes, removeResponseField, wordPattern } from "./changeflow.js";
import { packageJson } from "./client.js";
import { readDeclarations } from "./decl.js";
import { ref } from "./refs.js";
import { packageOnly, readRoots, repoScope } from "./scope.js";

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

/** The non-empty files among `names` in the read roots, once each (a composite's package sits inside its root). */
function rootFiles(roots: string[], names: (root: string) => string[]): Array<{ root: string; file: string; text: string }> {
  const seen = new Set<string>();
  const out: Array<{ root: string; file: string; text: string }> = [];
  for (const root of roots) {
    for (const file of names(root)) {
      const path = resolve(root, file);
      if (seen.has(path) || !existsSync(path)) continue;
      seen.add(path);
      const text = readFileSync(path, "utf8");
      if (text.trim().length > 0) out.push({ root, file, text });
    }
  }
  return out;
}

const RELEASE_HEADING = /^#{1,3}\s*\[?v?\d+\.\d+\.\d+/;

/** Names in a declared return type that are not the type itself: promise, page and stream wrappers and platform types. */
const TYPE_WRAPPERS = new Set(["Promise", "APIPromise", "PagePromise", "Array", "ReadonlyArray", "Record", "Response", "Stream", "Blob", "Uint8Array", "ArrayBuffer", "ReadableStream", "AsyncIterable", "AsyncIterableIterator", "Partial", "Omit", "Pick", "Date", "Buffer", "File", "Object", "Headers"]);

/**
 * The named response types of the subject's bound methods, read from its declarations: the identifiers
 * of each method's declared return type, without wrappers, namespace qualifiers (Stripe.Customer is
 * Customer) and generic heads. Undefined when the declarations cannot be read.
 */
async function responseTypeNames(ctx: RunContext): Promise<string[] | undefined> {
  const rows = (ctx.subject.manifest?.operations ?? []).filter((row) => row.ts?.kind === "ts");
  if (!rows.length) return undefined;
  const answer = await readDeclarations(ctx, { signatures: rows.map((row) => ({ key: row.key, path: (row.ts as { path: string[] }).path })) });
  if ("failed" in answer) return undefined;
  const names = new Set<string>();
  for (const read of Object.values(answer.signatures)) {
    if ("error" in read) continue;
    for (const signature of read) for (const match of signature.returns.matchAll(/\b([A-Z][A-Za-z0-9_]*)\b(?!\s*[.<])/g)) if (!TYPE_WRAPPERS.has(match[1]!)) names.add(match[1]!);
  }
  return [...names];
}

export const d3 = defineCriterion({
  id: "ts-sdk/D3",
  area: "ts-sdk",
  // v2: reads the package and the subject root, and on a package-only exemplar a missing reference or
  // changelog is unknown (scope.ts). Link markup in the reference is read as its text, and the rule's
  // "with links" is read: a reference with no link is a gap. The reference no longer has to ship in the
  // npm tarball: the rule allows api.md or a docs site, so where it lives is a layout choice v1 assumed.
  // The changelog half is read, not only its presence: a kit is regenerated with one response field
  // removed (generate --previous, the documented change flow) and its CHANGELOG.md or MIGRATION.md must
  // name that field as breaking and give a migration note; an exemplar's CHANGELOG.md must have release
  // headings with entries under the latest, and migration notes when it announces a breaking change.
  // v3: the types half reads the rule ("every method and type with links"): the response types of the
  // bound methods, read from the declarations, must be named in the reference and at least one must be
  // a link or have an entry of its own. v2 accepted any page with the word Type in it, so a parameter
  // table's "Type" column counted as a types reference (the gap the regrade report names: "No types
  // reference").
  version: 3,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  // A large kit is regenerated once and its declarations are read once (OpenAI: 388 methods; 91 s for
  // the regeneration alone before v3), which does not fit the tier's default deadline on a busy machine.
  timeoutMs: 420_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("api.md", undefined, "every method and type with links"), ref.sentry("develop-docs/sdk/getting-started/standards/api-architecture.mdx", 106, "BREAKING CHANGE changelog entries with migration notes")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject has no TypeScript SDK" };
    return packageJson(ctx.subject) ? true : { na: "no package.json above the TypeScript entry" };
  },
  async run(ctx) {
    const roots = readRoots(ctx);
    const scope = repoScope(ctx);
    const references = rootFiles(roots, (root) => ["api.md", ...listFiles(join(root, "reference")).filter((file) => file.endsWith(".md")).map((file) => `reference/${file}`)]);
    // Link markup is read as its text: openai-node's api.md writes client.files.<a href="...">retrieve</a>(fileID).
    const text = references
      .map((entry) => entry.text)
      .join("\n")
      .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<\/?[A-Za-z][^>]*>/g, "");
    const methods = (ctx.subject.manifest?.operations ?? []).flatMap((row) => (row.ts?.kind === "ts" ? [row.ts.path.join(".")] : []));
    const listed = methods.filter((method) => text.includes(method));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `reference files ${references.length} (${references.slice(0, 3).map((entry) => entry.file).join(", ") || "none"}), listing ${listed.length} of ${methods.length} methods; read from ${scope === "repo" ? "the package and its repository" : "the published package only"}` }];
    if (!references.length) return scope === "package" ? ctx.unknown(packageOnly("a reference that lists the client's methods (api.md or reference pages)"), evidence) : ctx.fail("no reference lists the client's methods", evidence);
    if (listed.length === 0) return ctx.fail("the reference lists none of the client's methods", evidence);
    const gaps: string[] = [];
    const unknowns: string[] = [];
    if (listed.length < methods.length) gaps.push(`${methods.length - listed.length} methods missing from the reference`);
    // "every method and type with links": the response types of the bound methods, read from the
    // declarations, must be named in the reference, and at least one must be a link or have an entry
    // (a heading) of its own. When the declarations cannot be read the half falls back to a word test.
    const types = await responseTypeNames(ctx);
    if (!types) {
      if (!/\binterface\b|\btype\b|Types?\b/.test(text)) gaps.push("no types reference");
    } else if (types.length) {
      const raw = references.map((entry) => entry.text).join("\n");
      const named = types.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
      const linked = named.filter((name) => new RegExp(`\\[[^\\]\\n]*\\b${name}\\b[^\\]\\n]*\\]\\(|<a\\b[^>]*>[^<]*\\b${name}\\b[^<]*</a>|^#{1,6}\\s.*\\b${name}\\b`, "m").test(raw));
      evidence.push({ kind: "file", summary: `response types of the bound methods: ${types.length}; named in the reference: ${named.length}; linked or with an entry of their own: ${linked.length}` });
      if (named.length === 0) gaps.push("no types reference");
      else {
        if (named.length < types.length) gaps.push(`${types.length - named.length} of ${types.length} response types are not in the reference (${types.filter((name) => !named.includes(name)).slice(0, 3).join(", ")})`);
        if (linked.length === 0) gaps.push("the reference names the response types but gives none a link or an entry of its own");
      }
    }
    if (!references.some((entry) => /\]\([^)\s]+\)|<a\s[^>]*href=|https?:\/\//i.test(entry.text))) gaps.push("the reference has no links");

    // The changelog after a change: measured through the kit's own generator, read on an exemplar.
    const role = ctx.role("get") ?? ctx.role("list");
    if (ctx.subject.lockstepCli && kitSpec(ctx.subject.root) && role) {
      let removed: string | undefined;
      const regenerated = await regenerate(ctx, "d3-change", (doc) => {
        removed = removeResponseField(doc, role.opKey);
      }, { previous: true });
      if ("unknown" in regenerated) unknowns.push(`the changelog after a change could not be made: ${regenerated.unknown}`);
      else if (!removed) unknowns.push(`the response of ${role.opKey} has no field to remove, so the changelog after a change is not read`);
      else {
        const notes = releaseNotes(regenerated.dir);
        const word = wordPattern(removed);
        const line = notes.split("\n").find((entry) => word.test(entry) && /break|removed|incompatible/i.test(entry));
        const migration = existsSync(join(regenerated.dir, "MIGRATION.md")) && word.test(readFileSync(join(regenerated.dir, "MIGRATION.md"), "utf8"));
        evidence.push({ kind: "text", summary: `regenerated without the response field ${removed}: ${line ? `the release notes name it: ${line.trim().slice(0, 140)}` : "no release note names it as breaking"}; MIGRATION.md ${migration ? "covers it" : "does not mention it"}` });
        if (!line) gaps.push(`after a spec change that removes ${removed}, the changelog does not name it as breaking`);
        else if (!migration) gaps.push(`the breaking removal of ${removed} gets no migration note`);
      }
    } else {
      const changelog = rootFiles(roots, () => ["CHANGELOG.md"])[0];
      if (!changelog) (scope === "package" ? unknowns : gaps).push(scope === "package" ? packageOnly("a CHANGELOG.md") : "no CHANGELOG.md");
      else {
        const lines = changelog.text.split("\n");
        const releases = lines.map((line, index) => ({ line, index })).filter((entry) => RELEASE_HEADING.test(entry.line));
        const latest = releases[0] ? lines.slice(releases[0].index + 1, releases[1]?.index ?? lines.length) : [];
        const entries = latest.filter((line) => /^\s*[-*]\s+\S/.test(line)).length;
        const breaking = /breaking/i.test(changelog.text);
        const migration = rootFiles(roots, () => ["MIGRATION.md"]).length > 0 || /migrat/i.test(changelog.text);
        evidence.push({ kind: "file", summary: `${changelog.file}: ${releases.length} release headings, ${entries} entries under the latest; ${breaking ? `breaking changes announced, migration notes ${migration ? "present" : "absent"}` : "no breaking change announced"}` });
        if (releases.length === 0) gaps.push("CHANGELOG.md has no release headings");
        else if (entries === 0) gaps.push("the latest release in CHANGELOG.md lists no changes");
        if (breaking && !migration) (scope === "package" ? unknowns : gaps).push(scope === "package" ? packageOnly("migration notes for the breaking changes the changelog announces") : "the changelog announces breaking changes with no migration notes");
      }
    }
    if (gaps.length) return ctx.partial(`a reference lists ${listed.length} of ${methods.length} methods; ${gaps.join("; ")}`, evidence);
    if (unknowns.length) return ctx.unknown(`a reference lists all ${methods.length} methods; ${unknowns.join("; ")}`, evidence);
    return ctx.pass(`a reference lists all ${methods.length} methods and their types, and the changelog names changes per release with migration notes`, evidence);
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

/** Folders a skill search does not enter: dependencies, build output and vendored sources. */
const SKIP_FOR_SKILLS = (path: string): boolean => /(^|\/)(node_modules|dist|build|vendor|\.venv|\.git)(\/|$)/.test(path);

export const ag1 = defineCriterion({
  id: "ts-sdk/Ag1",
  area: "ts-sdk",
  // v2: the rule is about "the repo and package": the package and the subject root are read, and on a
  // package-only exemplar a piece the package does not carry is unknown (scope.ts), not fail.
  // v3: agent skills are found wherever the tree keeps them (any SKILL.md), not only under a top-level
  // skills/ folder, which is the layout Lockstep writes; a repo that keeps them under .claude/skills/ or
  // .agents/skills/ was read as having none.
  version: 3,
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
    const roots = readRoots(ctx);
    const scope = repoScope(ctx);
    const has = (file: string) => roots.some((root) => existsSync(join(root, file)) && readFileSync(join(root, file), "utf8").trim().length >= 200);
    const agents = has("AGENTS.md");
    // A skill is a SKILL.md wherever the repo or package keeps its skills (skills/, .claude/skills/,
    // .agents/skills/, .github/skills/ ...), counted once per file.
    const skills = [...new Set(roots.flatMap((root) => listFiles(root, SKIP_FOR_SKILLS).filter((file) => /(^|\/)SKILL\.md$/.test(file)).map((file) => resolve(root, file))))];
    const surface = ["api.md", "llms.txt", "llms-full.txt"].filter(has).concat(roots.some((root) => existsSync(join(root, "surface-manifest.json"))) ? ["surface-manifest.json"] : []);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `AGENTS.md ${agents ? "present" : "absent"}; ${skills.length} skills; machine-readable surface: ${surface.join(", ") || "none"}` }];
    if (!agents) return scope === "package" ? ctx.unknown(packageOnly("an AGENTS.md for coding agents"), evidence) : ctx.fail("no AGENTS.md for coding agents", evidence);
    const gaps: string[] = [];
    if (!skills.length) gaps.push("no agent skills");
    if (!surface.length) gaps.push("no machine-readable surface (api.md, llms.txt or a manifest)");
    if (gaps.length && scope === "package") return ctx.unknown(`AGENTS.md ships, but ${packageOnly(gaps.map((gap) => gap.replace(/^no /, "")).join(" or "))}`, evidence);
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
  // v2: "the SDK repo contains" the tests: on a package-only exemplar too few shipped tests is unknown
  // (scope.ts), not fail; a kit, or a composite exemplar with its repo, is read as before.
  // v3: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 3,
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
    if (found.cases < ops) return repoScope(ctx) === "package" ? ctx.unknown(packageOnly(`a test per operation (the package ships ${found.cases} test cases for ${ops} operations)`), evidence) : ctx.fail(`${found.cases} test cases ship with the SDK for ${ops} operations`, evidence);
    return ctx.unknown(`${found.cases} test cases for ${ops} operations; bench does not run the kit's own suite yet, so whether a broken path fails one is not measured`, evidence);
  },
  redFixtures: [
    {
      id: "no-tests",
      describe: "the shipped test files are emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["tests/*.mjs", "tests/*.ts", "tests/ts/**/*.ts"], /[\s\S]+/, "", "empty the tests"));
      },
    },
  ],
});

/**
 * Ecosystem fixture folders: a folder (up to two levels below the root, node_modules aside) holding at
 * least two runnable package projects (each a subfolder with its own package.json): anthropic's
 * ecosystem-tests/, stripe-node's testProjects/, or any other name.
 */
function ecosystemFixtures(root: string): Array<{ dir: string; projects: string[] }> {
  const out: Array<{ dir: string; projects: string[] }> = [];
  const subdirs = (dir: string): string[] => {
    try {
      return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")).map((entry) => entry.name).sort();
    } catch {
      return [];
    }
  };
  const visit = (rel: string, depth: number): void => {
    const dir = rel ? join(root, rel) : root;
    if (rel) {
      const projects = subdirs(dir).filter((name) => existsSync(join(dir, name, "package.json")));
      if (projects.length >= 2) {
        out.push({ dir: rel, projects });
        return;
      }
    }
    if (depth >= 2) return;
    // Example apps are not test fixtures; the unpacked package is not the repository.
    for (const name of subdirs(dir)) if (!(rel === "" && name === "package") && !/^examples?$/i.test(name)) visit(rel ? `${rel}/${name}` : name, depth + 1);
  };
  visit("", 0);
  return out;
}

export const te2 = defineCriterion({
  id: "ts-sdk/Te2",
  area: "ts-sdk",
  // v2: mechanics and ecosystem tests live in the SDK's repository: on a package-only exemplar their
  // absence from the package is unknown (scope.ts), not fail.
  // v3: an ecosystem fixture is any folder of runnable package projects (ecosystemFixtures), not only
  // files under an ecosystem-tests/ folder: v2 counted 0 for stripe-node, whose 11 fixtures are in
  // testProjects/.
  // v4: red fixtures retargeted at the native runtime and kit layout of PR 6; run() unchanged.
  version: 4,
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
    const folders = ecosystemFixtures(ctx.subject.root);
    const ecosystem = folders.flatMap((folder) => folder.projects.map((project) => `${folder.dir}/${project}`));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `mechanics topics tested: ${found.topics.join(", ") || "none"}; ecosystem fixtures: ${ecosystem.length}${folders.length ? ` (${folders.map((folder) => `${folder.dir}/: ${folder.projects.join(", ")}`).join("; ")})` : ""}` }];
    if (found.topics.length < 3 && ecosystem.length === 0) return repoScope(ctx) === "package" ? ctx.unknown(packageOnly("mechanics tests (retries, timeouts, pagination, streams, errors) and ecosystem fixtures"), evidence) : ctx.fail("no mechanics tests (retries, timeouts, pagination, streams, errors) and no ecosystem fixtures ship with the SDK", evidence);
    return ctx.unknown(`mechanics topics ${found.topics.join(", ")}, ${ecosystem.length} ecosystem fixtures${folders.length ? ` in ${folders.map((folder) => `${folder.dir}/`).join(", ")}` : ""}; bench does not run them yet`, evidence);
  },
  redFixtures: [
    {
      id: "no-tests",
      describe: "the shipped test files are emptied",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["tests/*.mjs", "tests/*.ts", "tests/ts/**/*.ts"], /[\s\S]+/, "", "empty the tests"));
      },
    },
  ],
});
