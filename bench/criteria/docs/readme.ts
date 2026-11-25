// docs README rows, read from the docs the subject ships (its README and markdown pages, found from
// the docs root, never by a generator's file names). DOC2: the canonical section set and runtime floors
// that agree with the package manifests. DOC3: the README never tells a user how to publish or
// regenerate. DOC5: every exported error class is documented with when it happens. V1: a written
// SemVer policy that says how breaking and type-only changes ship, and agrees with the version.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { replaceInFile, replaceInFiles, writeFile } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { distMetadata, docRoot, headingsOf, markdownFiles, readmeOf, sectionText, tsProbe, tsProbeWorker, type Heading } from "./probe.js";
import { ref } from "./refs.js";

const SECTIONS: Array<{ name: string; test: RegExp }> = [
  { name: "Install", test: /\binstall/i },
  { name: "Usage", test: /\b(usage|getting started|quick ?start|example)/i },
  { name: "Errors", test: /\berror/i },
  { name: "Retries", test: /\bretr(y|ies)/i },
  { name: "Timeouts", test: /\btimeouts?\b/i },
  { name: "Pagination", test: /\b(paginat|auto-?pag|paging)/i },
  { name: "Request IDs", test: /\brequest[ -]?ids?\b/i },
  { name: "Logging", test: /\b(logging|logs?|debug(ging)?)\b/i },
  { name: "Advanced", test: /\badvanced\b/i },
  { name: "Semantic versioning", test: /\b(versioning|semver|semantic version)/i },
  { name: "Requirements", test: /\b(requirements?|supported (runtimes|versions)|compatibility)\b/i },
  { name: "Contributing", test: /\bcontribut/i },
];

/** The README's runtime floors (Node major, Python minor, Go minor) as written. */
function readmeFloors(text: string): { node?: number; python?: string; go?: string } {
  const node = /node(?:\.js)?\s*(?:version\s*)?(?:v|>=\s*)?(\d{2})\b/i.exec(text)?.[1];
  const python = /python\s*(?:>=\s*)?(3\.\d{1,2})\b/i.exec(text)?.[1];
  const go = /\bgo\s*(?:>=\s*)?(1\.\d{1,2})\b/i.exec(text)?.[1];
  return { ...(node ? { node: Number(node) } : {}), ...(python ? { python } : {}), ...(go ? { go } : {}) };
}

/** The floors the manifests declare: package.json engines.node, pyproject requires-python, go.mod go. */
function manifestFloors(root: string): { node?: number; python?: string; go?: string } {
  const out: { node?: number; python?: string; go?: string } = {};
  const pkg = join(root, "package.json");
  if (existsSync(pkg)) {
    const engines = (JSON.parse(readFileSync(pkg, "utf8")) as { engines?: { node?: string } }).engines?.node;
    const major = engines ? /(\d{2})/.exec(engines)?.[1] : undefined;
    if (major) out.node = Number(major);
  }
  const pyproject = join(root, "pyproject.toml");
  if (existsSync(pyproject)) {
    const floor = /requires-python\s*=\s*"[^"\d]*(3\.\d{1,2})/.exec(readFileSync(pyproject, "utf8"))?.[1];
    if (floor) out.python = floor;
  }
  const meta = distMetadata(root);
  const requires = meta ? /^Requires-Python:\s*[^\d\n]*(3\.\d{1,2})/m.exec(meta.headers)?.[1] : undefined;
  if (requires && !out.python) out.python = requires;
  for (const gomod of [join(root, "go.mod"), join(root, "go", "go.mod")]) {
    if (!existsSync(gomod)) continue;
    const floor = /^go\s+(1\.\d{1,2})/m.exec(readFileSync(gomod, "utf8"))?.[1];
    if (floor) out.go = floor;
    break;
  }
  return out;
}

export const doc2 = defineCriterion({
  id: "docs/DOC2",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 11, "Installation, Usage, Handling errors, Retries, Timeouts, Request IDs, Auto-pagination, Logging, Advanced, Semantic versioning, Requirements, Contributing")],
  applies(ctx) {
    return ctx.subject.manifest?.packages.ts || ctx.subject.manifest?.packages.python || ctx.subject.manifest?.packages.go ? true : { na: "the subject ships no SDK package to document" };
  },
  async run(ctx) {
    const readme = readmeOf(ctx.subject.root);
    if (!readme) return ctx.fail("the subject ships no README");
    const headings = headingsOf(readme.text);
    const found: string[] = [];
    const missing: string[] = [];
    let statusTable = false;
    for (const section of SECTIONS) {
      const heading = headings.find((candidate) => candidate.level >= 2 && section.test.test(candidate.text));
      if (!heading) {
        missing.push(section.name);
        continue;
      }
      // Any errors section may hold the table ("Realtime error handling" can come before "Handling errors").
      if (section.name === "Errors") statusTable = headings.filter((candidate) => candidate.level >= 2 && section.test.test(candidate.text)).some((errors) => /\|\s*(>=\s*)?[45]\d\d\b|\|\s*[45]xx\b/i.test(sectionText(readme.text, errors)));
      found.push(section.name);
    }
    const readmeFloor = readmeFloors(readme.text);
    const declared = manifestFloors(docRoot(ctx.subject.root));
    const disagree = (["node", "python", "go"] as const).filter((key) => declared[key] !== undefined && readmeFloor[key] !== undefined && String(declared[key]) !== String(readmeFloor[key]));
    const unstated = (["node", "python", "go"] as const).filter((key) => declared[key] !== undefined && readmeFloor[key] === undefined);
    const evidence: EvidenceRef[] = [
      { kind: "file", summary: `README headings: ${found.length} of ${SECTIONS.length} canonical sections (missing: ${missing.join(", ") || "none"}); errors section ${statusTable ? "has" : "has no"} status table` },
      { kind: "file", summary: `runtime floors: README ${JSON.stringify(readmeFloor)}, manifests ${JSON.stringify(declared)}` },
    ];
    const gaps = [...(missing.length ? [`missing ${missing.join(", ")}`] : []), ...(found.includes("Errors") && !statusTable ? ["the errors section has no status table"] : []), ...disagree.map((key) => `the README's ${key} floor ${readmeFloor[key]} disagrees with the manifest's ${declared[key]}`), ...unstated.map((key) => `the README does not state the ${key} floor the manifest declares (${declared[key]})`)];
    if (found.length < 5) return ctx.fail(`the README has ${found.length} of ${SECTIONS.length} canonical sections; ${gaps.join("; ")}`, evidence);
    // The rule names all twelve sections and floors equal to the manifests': a missing section or an
    // unstated floor is a named gap, never a pass.
    if (gaps.length) return ctx.partial(`${found.length} of ${SECTIONS.length} canonical sections; ${gaps.join("; ")}`, evidence);
    return ctx.pass(`the README has all ${SECTIONS.length} canonical sections, an error status table, and runtime floors that agree with the manifests`, evidence);
  },
  redFixtures: [
    {
      id: "build-log-readme",
      describe: "the README is a title and an install line",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, writeFile("README.md", "# Harbor\n\nGenerated SDK.\n\n## Installation\n\n```bash\nnpm install harbor\n```\n", "a two-section README"));
      },
    },
  ],
});

const GENERATOR_CMD = /\b(lockstep|stainless|speakeasy|fern|openapi-generator(-cli)?|swagger-codegen|autorest|kiota|oapi-codegen|ogen)\s+(generate|gen|regenerate|build|publish|upgrade|release|check|verify|diff|inspect)\b/i;
const PUBLISH_CMD = /\b(npm|pnpm|yarn)\s+publish\b|\btwine\s+upload\b|\bpython3?\s+-m\s+twine\b|\bpoetry\s+publish\b|\bflit\s+publish\b|\buv\s+publish\b|\bgoreleaser\b|\bgh\s+release\s+create\b|\bnpm\s+version\s+(major|minor|patch)\b|\bgit\s+tag\s+v?\d/i;

export const doc3 = defineCriterion({
  id: "docs/DOC3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 902, "Contributing points to CONTRIBUTING.md; no release steps in the README")],
  applies(ctx) {
    return ctx.subject.manifest?.packages.ts || ctx.subject.manifest?.packages.python || ctx.subject.manifest?.packages.go ? true : { na: "the subject ships no SDK package to document" };
  },
  async run(ctx) {
    const readme = readmeOf(ctx.subject.root);
    if (!readme) return ctx.fail("the subject ships no README");
    const hits: string[] = [];
    for (const [index, line] of readme.text.split("\n").entries()) {
      if (GENERATOR_CMD.test(line)) hits.push(`line ${index + 1}: ${line.trim().slice(0, 80)}`);
      else if (PUBLISH_CMD.test(line)) hits.push(`line ${index + 1}: ${line.trim().slice(0, 80)}`);
    }
    const maintainerDocs = markdownFiles(ctx.subject.root).filter((file) => /(^|\/)(MAINTAINING|CONTRIBUTING|RELEASING|DEVELOPMENT)\.md$/i.test(file));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `README: ${hits.length} generator or publish commands${hits.length ? ` (${hits.slice(0, 3).join("; ")})` : ""}; maintainer docs: ${maintainerDocs.join(", ") || "none"}` }];
    if (hits.length) return ctx.fail(`the README tells its reader to run ${hits.length} generator or publish commands (${hits.slice(0, 2).join("; ")})`, evidence);
    return ctx.pass(`the README carries no generator or publish command${maintainerDocs.length ? `; maintainer docs live in ${maintainerDocs.join(", ")}` : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "publish-steps-in-readme",
      describe: "the README tells users how to regenerate and publish",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("README.md", "## Maintainers\n", "## Publish\n\n```bash\nlockstep generate openapi.yaml --out .\nnpm publish --access public\n```\n\n## Maintainers\n", "regenerate and publish steps in the README"));
      },
    },
  ],
});

/** Markdown a user reads about errors: every markdown page but the changelog and migration guide. */
function errorDocs(root: string): string {
  const dir = docRoot(root);
  return markdownFiles(root)
    .filter((file) => !/(^|\/)(CHANGELOG|MIGRATION|HISTORY)\.md$/i.test(file))
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .join("\n");
}

export const doc5 = defineCriterion({
  id: "docs/DOC5",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 380, "status to error class table"), ref.stripe("src/Error.ts", 165, "doc_url on the error")],
  applies(ctx) {
    return ctx.has("ts") ? true : { na: "the subject ships no TypeScript SDK (its exported error classes are read through the TypeScript module)" };
  },
  async run(ctx) {
    const worker = await tsProbeWorker(ctx, { "probe:surface": { kind: "surface" } });
    if ("error" in worker) return ctx.unknown(`the TypeScript host did not start: ${worker.error}`);
    const { report } = await tsProbe(worker, "probe:surface", {});
    const classes = (report?.exports ?? []).filter((entry) => entry.chain.includes("Error") || entry.name === "Error").map((entry) => entry.name);
    const errors = [...new Set(classes)];
    if (!errors.length) return ctx.unknown("the TypeScript module exports no error class bench can see");
    const docs = errorDocs(ctx.subject.root);
    const lines = docs.split("\n");
    const documented: string[] = [];
    const explained: string[] = [];
    for (const name of errors) {
      const mention = new RegExp(`\\b${name}\\b`);
      const at = lines.filter((line) => mention.test(line));
      if (!at.length) continue;
      documented.push(name);
      // When it happens: a table row or sentence that says more than the name (four words or more).
      // A status table row says when by its status code; elsewhere a line must say more than the name.
      if (at.some((line) => /^\s*\|/.test(line) && /\|\s*(>=\s*)?([45]\d\d|[45]xx|n\/a|none)\s*\|/i.test(line)) || at.some((line) => line.replace(mention, "").replace(/[|`*_]/g, " ").split(/\s+/).filter((word) => /[a-z]{2,}/i.test(word)).length >= 4)) explained.push(name);
    }
    const undocumented = errors.filter((name) => !documented.includes(name));
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `${errors.length} exported error classes; ${documented.length} named in the docs, ${explained.length} with a line saying when${undocumented.length ? `; not documented: ${undocumented.slice(0, 6).join(", ")}` : ""}` }];
    const share = explained.length / errors.length;
    if (share < 0.5) return ctx.fail(`${errors.length - explained.length} of ${errors.length} exported error classes are not documented with when they happen`, evidence);
    if (share < 0.9) return ctx.partial(`${explained.length} of ${errors.length} exported error classes are documented with when they happen (not: ${errors.filter((name) => !explained.includes(name)).slice(0, 5).join(", ")})`, evidence);
    return ctx.pass(`${explained.length} of ${errors.length} exported error classes are documented with when they happen`, evidence);
  },
  redFixtures: [
    {
      id: "no-error-docs",
      describe: "no markdown page names an error class any more",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFiles(["*.md", "reference/*.md", "go/*.md", "skills/*/*.md"], /\b[A-Z]\w*Error\b/g, "an error", "strip error class names from the docs"));
      },
    },
  ],
});

/** The README section that holds the versioning policy. */
function policySection(text: string): { heading: Heading; body: string } | undefined {
  const heading = headingsOf(text).find((candidate) => /\b(versioning|semver|semantic version|version policy|stability)\b/i.test(candidate.text));
  return heading ? { heading, body: sectionText(text, heading) } : undefined;
}

export const v1 = defineCriterion({
  id: "docs/V1",
  area: "docs",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("README.md", 848, "Semantic versioning: type-only changes may ship in a minor"), ref.stripe("README.md", 162, "versioning policy")],
  applies(ctx) {
    return ctx.subject.manifest?.packages.ts || ctx.subject.manifest?.packages.python || ctx.subject.manifest?.packages.go ? true : { na: "the subject ships no SDK package to version" };
  },
  async run(ctx) {
    const readme = readmeOf(ctx.subject.root);
    if (!readme) return ctx.fail("the subject ships no README");
    const section = policySection(readme.text);
    const pkgPath = join(docRoot(ctx.subject.root), "package.json");
    const version = existsSync(pkgPath) ? ((JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string }).version ?? undefined) : undefined;
    if (!section) return ctx.fail("the README has no versioning policy section", [{ kind: "file", summary: `README headings: ${headingsOf(readme.text).map((heading) => heading.text).slice(0, 12).join(", ")}` }]);
    // Link targets carry dots (stripe.com/docs/...), which would end a sentence for the readers below.
    const body = section.body.replace(/\]\([^)]*\)/g, "]");
    // SemVer is the rule, not the word: a policy that ships backwards-incompatible changes in a new major is a SemVer commitment.
    const semver = /\b(semver|semantic versioning)\b/i.test(`${section.heading.text} ${body}`) || /(backwards?[- ]incompatible|breaking)[^.]*\bnew major\b|\bmajor (version|release)\b[^.]*(backwards?[- ]incompatible|breaking)|(backwards?[- ]incompatible|breaking)[^.]*\bmajor (version|release)\b/i.test(body);
    const breaking = /\b(break|breaks|breaking|backwards?-incompatible|incompatible)\b/i.test(body) && /\bmajor\b|\bminor\b/i.test(body);
    const typeOnly = /\b(types?|typings|static types|type-only|type definitions)\b/i.test(body);
    const zero = version ? /^0\./.test(version) : false;
    const zeroRule = /\b0\.x\b|\bbelow 1\.0|\bbefore 1\.0|\bpre-1\.0|\b0\.\d+\.\d+ .*minor|initial development/i.test(body);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `README "${section.heading.text}": semver ${semver}, breaking changes rule ${breaking}, type-only changes ${typeOnly}; package version ${version ?? "unknown"}${zero ? `, 0.x rule stated ${zeroRule}` : ""}` }];
    if (!semver) return ctx.fail(`the "${section.heading.text}" section does not commit to semantic versioning`, evidence);
    const gaps = [...(breaking ? [] : ["it does not say which bump a breaking change gets"]), ...(typeOnly ? [] : ["it does not say how type-only changes ship"]), ...(zero && !zeroRule ? [`the package is ${version} and the policy does not say how a breaking change ships below 1.0`] : [])];
    if (gaps.length) return ctx.partial(`a SemVer policy is written, but ${gaps.join("; ")}`, evidence);
    return ctx.pass("the README commits to SemVer, says how breaking and type-only changes ship, and agrees with the package version", evidence);
  },
  redFixtures: [
    {
      id: "no-versioning-policy",
      describe: "the README has no versioning section",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(base, replaceInFile("README.md", /## Versioning[\s\S]*?(?=\n## Maintainers)/, "", "drop the versioning section"));
      },
    },
  ],
});

export const readmeCriteria = [doc2, doc3, doc5, v1];
