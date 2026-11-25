// docs versioning rows. V3 makes a breaking change and a deprecation in a copy of the kit's spec,
// regenerates with the previous spec named (the documented change flow), and reads the migration
// guide: a before and after pair for the change whose after code compiles against the new SDK, and a
// deprecation marker that names a replacement or a link. An exemplar cannot be regenerated, so on one
// V3 reads the shipped migration guide only. V4 finds a version header the spec declares and checks
// every SDK sends the pinned version on every call and lets one call override it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineCriterion } from "../../core/criterion.js";
import { writeFile } from "../../core/mutation.js";
import { listFiles } from "../../core/paths.js";
import type { SpecModel } from "../../core/spec.js";
import type { EvidenceRef } from "../../core/types.js";
import { operationOf, regenerate, type SpecDoc } from "../mcp/regen.js";
import { clientPrelude, hover } from "./hover.js";
import { carriesRepo, docRoot, LABEL, REPO_SCOPE, scriptOf, sdkTargets, tryWorker, tsEntry } from "./probe.js";
import { ref } from "./refs.js";
import { declarationFiles, fences, tscCheck } from "./support.js";

const FIELD = "bench_required_field";

/** The migration guide the docs root ships. */
function migrationGuide(root: string): { file: string; text: string } | undefined {
  const dir = docRoot(root);
  const file = listFiles(dir, (rel) => /(^|\/)(node_modules|\.git|dist)(\/|$)/.test(rel)).find((name) => /(^|\/)(MIGRATION|MIGRATING|UPGRADING|UPGRADE)(_?GUIDE)?\.md$/i.test(name));
  return file ? { file, text: readFileSync(join(dir, file), "utf8") } : undefined;
}

/** Before and after code pairs: a fence labelled before (heading, line or comment) followed by one labelled after. */
function pairs(text: string): Array<{ before: string; after: string; lang: string }> {
  const out: Array<{ before: string; after: string; lang: string }> = [];
  const lines = text.split("\n");
  const all = fences(text);
  const label = (index: number): string => {
    const fence = all[index]!;
    return `${lines.slice(Math.max(0, fence.line - 3), fence.line - 1).join(" ")} ${fence.code.split("\n")[0]}`.toLowerCase();
  };
  for (let index = 0; index < all.length; index += 1) {
    if (/\bbefore\b|\bold\b/.test(label(index))) {
      const next = all.slice(index + 1).findIndex((_, offset) => /\bafter\b|\bnew\b/.test(label(index + 1 + offset)));
      if (next >= 0 && next <= 2) out.push({ before: all[index]!.code, after: all[index + 1 + next]!.code, lang: all[index]!.lang });
    }
    // One fence holding both, as `// Before:` ... `// After:` comments.
    const both = /\/\/\s*before:?([\s\S]*?)\/\/\s*after:?([\s\S]*)/i.exec(all[index]!.code);
    if (both) out.push({ before: both[1]!, after: both[2]!, lang: all[index]!.lang });
  }
  return out;
}

interface MajorRelease {
  major: number;
  /** 1-based line of the release heading in the changelog. */
  line: number;
  /** Code identifiers (backticked) the release's breaking group names. */
  identifiers: string[];
  /** The release entry itself points at the migration guide. */
  linksGuide: boolean;
  breaking: boolean;
}

/** Major releases (N.0.0, N at least 2) of a shipped changelog, with what each breaking group names. */
export function majorReleases(changelog: string): MajorRelease[] {
  const lines = changelog.split("\n");
  const starts = lines.map((line, index) => (/^##\s/.test(line) ? index : -1)).filter((index) => index >= 0);
  const out: MajorRelease[] = [];
  for (const [position, start] of starts.entries()) {
    const version = /^##\s+\[?v?(\d+)\.0\.0\]?(?![\w.-])/.exec(lines[start]!);
    if (!version || Number(version[1]) < 2) continue;
    const body = lines.slice(start, starts[position + 1] ?? lines.length);
    let group = "";
    let breaking = false;
    const identifiers: string[] = [];
    for (const line of body) {
      const trimmed = line.trim();
      if (/^###\s|^\*\*[^*]+\*\*:?\s*$/.test(trimmed)) {
        group = trimmed;
        if (/break/i.test(group)) breaking = true;
        continue;
      }
      if (!/break/i.test(group)) continue;
      for (const match of trimmed.matchAll(/`([^`]+)`/g)) {
        const name = match[1]!.trim();
        // A name a reader can search for: a member path, or one identifier with an underscore or an inner capital (not a plain word such as `string`).
        if (/^[A-Za-z_$][\w$]*([.#][A-Za-z_$][\w$]*)*(\(\))?$/.test(name) && (/[.#_]/.test(name) || /[a-z0-9][A-Z]/.test(name))) identifiers.push(name.replace(/\(\)$/, ""));
      }
    }
    out.push({ major: Number(version[1]), line: start + 1, identifiers: [...new Set(identifiers)], linksGuide: /\b(MIGRATION|MIGRATING|UPGRADING|UPGRADE)(_?GUIDE)?\.md\b|migration guide/i.test(body.join("\n")), breaking });
  }
  return out;
}

/** Whether a migration guide covers a major: it names the version, or one of the identifiers (or their owning type) its breaking group names. */
function guideCovers(guide: string, release: MajorRelease): boolean {
  const n = release.major;
  if (new RegExp(`(?<![\\w.])v${n}\\b|(?<![\\d.])${n}\\.0(\\.0)?\\b|(?<![\\d.])${n}\\.x\\b|\\bversion ${n}\\b`, "i").test(guide)) return true;
  return release.identifiers.some((name) => guide.includes(name) || (name.split(/[.#]/)[0]!.length >= 6 && guide.includes(name.split(/[.#]/)[0]!)));
}

/** Every @deprecated tag of the shipped declarations: its file, line and text (to the end of the comment or the next tag). */
function deprecationMarkers(dir: string): Array<{ file: string; line: number; text: string }> {
  const out: Array<{ file: string; line: number; text: string }> = [];
  const seen = new Set<string>();
  for (const file of declarationFiles(dir)) {
    // One declaration per module: a package ships the same text as .d.ts and .d.mts.
    const key = file.replace(/\.d\.(m|c)?ts$/, "");
    if (seen.has(key)) continue;
    seen.add(key);
    const lines = readFileSync(file, "utf8").split("\n");
    for (const [index, line] of lines.entries()) {
      const at = line.indexOf("@deprecated");
      if (at < 0) continue;
      let text = line.slice(at + "@deprecated".length);
      for (let next = index + 1; next < lines.length && next < index + 8; next += 1) {
        const more = lines[next]!;
        if (/\*\/|^\s*\*\s*@\w+/.test(more) || text.includes("*/")) break;
        text += ` ${more.replace(/^\s*\*\s?/, "")}`;
      }
      out.push({ file, line: index + 1, text: text.replace(/\*\/.*$/, "").replace(/\s+/g, " ").trim() });
    }
  }
  return out;
}

const GUIDED = /\buse\b|\binstead\b|\breplace|\bprefer\b|\bmigrate\b|\bin favou?r of\b|\bsee\b|https?:\/\/|\{@link/i;

// v2: a subject that cannot be regenerated (a published SDK) is read from what it ships, in the three
// places the rule names. v1 counted the guide's before and after pairs and stopped at unknown.
// - "Every major": the shipped changelog lists the major releases (N.0.0). A major whose breaking
//   group names code identifiers the migration guide never mentions, in a guide that does not name
//   that version and an entry that does not point at the guide, has no migration guide.
// - "Announce with replacement and link": every @deprecated tag of the shipped declarations is read;
//   one that names no replacement and no link does not tell the caller what to do.
// A guide that covers none of the majors bench can look for fails (the regenerated-kit path fails a
// guide that does not mention the breaking change); any other found miss is partial. With none found
// the row stays unknown: whether every breaking change has a pair that compiles still needs the
// releases themselves. The kit path now reads a marker's guidance with the same words (GUIDED).
export const v3 = defineCriterion({
  id: "docs/V3",
  area: "docs",
  version: 2,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 300_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("MIGRATION.md", 1, "before and after code per breaking change")],
  applies(ctx) {
    return ctx.subject.manifest?.packages.ts || ctx.subject.manifest?.packages.python ? true : { na: "the subject ships no SDK to migrate" };
  },
  async run(ctx) {
    if (ctx.subject.kind !== "kit" || !ctx.subject.lockstepCli) {
      const guide = migrationGuide(ctx.subject.root);
      if (!guide) return carriesRepo(ctx.subject) ? ctx.fail("the subject ships no migration guide") : ctx.unknown(`no migration guide ships in the package; ${REPO_SCOPE}`);
      const found = pairs(guide.text);
      const evidence: EvidenceRef[] = [{ kind: "file", summary: `${guide.file}: ${found.length} before and after pairs` }];
      if (!found.length) return ctx.fail(`${guide.file} has no before and after code`, evidence);
      const dir = docRoot(ctx.subject.root);
      const changelogFile = ["CHANGELOG.md", "CHANGES.md", "HISTORY.md"].find((name) => existsSync(join(dir, name)));
      const majors = changelogFile ? majorReleases(readFileSync(join(dir, changelogFile), "utf8")) : [];
      // A major is judged when bench can look for it: its breaking group names code, or its entry points at the guide.
      const judged = majors.filter((release) => release.linksGuide || (release.breaking && release.identifiers.length > 0));
      const uncovered = judged.filter((release) => !release.linksGuide && !guideCovers(guide.text, release));
      if (changelogFile) evidence.push({ kind: "file", summary: `${changelogFile}: major releases ${majors.map((release) => `${release.major}.0.0 (line ${release.line}${release.breaking ? "" : ", no breaking group"}${release.linksGuide ? ", points at the guide" : ""})`).join(", ") || "none"}; ${judged.length} can be looked for in the guide; not in ${guide.file}: ${uncovered.map((release) => `${release.major}.0.0 (${release.identifiers.slice(0, 3).join(", ")})`).join("; ") || "none"}` });
      const pkg = tsEntry(ctx.subject);
      const markers = pkg ? deprecationMarkers(pkg.dir) : [];
      const bare = markers.filter((marker) => !GUIDED.test(marker.text));
      if (pkg) evidence.push({ kind: "file", summary: `${markers.length} @deprecated tags in the shipped TypeScript declarations; ${bare.length} name no replacement and no link${bare.length ? ` (first: ${bare[0]!.file.slice(ctx.subject.root.length + 1)}:${bare[0]!.line} "${bare[0]!.text.slice(0, 90)}")` : ""}` });
      const gaps = [
        ...(uncovered.length ? [`${uncovered.length} of ${judged.length} major releases bench can look for are not in the migration guide (${uncovered.map((release) => `${release.major}.0.0`).join(", ")})`] : []),
        ...(bare.length ? [`${bare.length} of ${markers.length} @deprecated markers name no replacement and no link`] : []),
      ];
      // As on a regenerated kit, a guide that covers none of the breaking releases bench can look for fails the row's core.
      if (judged.length && uncovered.length === judged.length) return ctx.fail(`${guide.file} has ${found.length} before and after pairs; ${gaps.join("; ")}`, evidence);
      if (gaps.length) return ctx.partial(`${guide.file} has ${found.length} before and after pairs; ${gaps.join("; ")}`, evidence);
      return ctx.unknown(`${guide.file} has ${found.length} before and after pairs; an exemplar cannot be regenerated, so whether every breaking change gets a pair that compiles is not measured`, evidence);
    }
    const create = ctx.role("create");
    const other = (ctx.subject.manifest?.operations ?? []).find((row) => row.key !== create?.opKey && row.ts && row.key !== ctx.role("get")?.opKey);
    if (!create || !other) return ctx.unknown("the API has no create operation and second operation to change");
    let required = false;
    const regenerated = await regenerate(
      ctx,
      "v3",
      (doc: SpecDoc) => {
        const op = operationOf(doc, create.opKey) as { requestBody?: { content?: Record<string, { schema?: Record<string, unknown> }> } } | undefined;
        let schema = op?.requestBody?.content?.["application/json"]?.schema;
        const name = typeof schema?.$ref === "string" ? /#\/components\/schemas\/(.+)$/.exec(schema.$ref)?.[1] : undefined;
        if (name) schema = doc.components?.schemas?.[name];
        if (schema && typeof schema === "object") {
          const props = ((schema as { properties?: Record<string, unknown> }).properties ??= {});
          props[FIELD] = { type: "string", description: "Added by the bench as a breaking change." };
          (schema as { required?: string[] }).required = [...((schema as { required?: string[] }).required ?? []), FIELD];
          required = true;
        }
        const deprecated = operationOf(doc, other.key);
        if (deprecated) deprecated.deprecated = true;
      },
      { previous: true },
    );
    if ("unknown" in regenerated) return ctx.unknown(regenerated.unknown);
    if (!required) return ctx.unknown(`the create operation ${create.opKey} has no JSON object body to add a required field to`);
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `v2 of the spec makes ${FIELD} required on ${create.opKey} and deprecates ${other.key}; regenerated with the previous spec named` }];
    const guide = migrationGuide(regenerated.dir);
    if (!guide) return ctx.fail("the regenerated kit has no migration guide for a breaking change", evidence);
    const named = guide.text.includes(FIELD);
    const found = pairs(guide.text).filter((pair) => `${pair.before}\n${pair.after}`.includes(FIELD) || named);
    const ts = found.find((pair) => /^(ts|typescript)$/.test(pair.lang));
    let compiles: boolean | undefined;
    const pkg = ctx.subject.manifest?.packages.ts;
    if (ts && pkg) {
      const entry = join(regenerated.dir, pkg.entry);
      let code = ts.after.replace(new RegExp(`from (["'])${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`, "g"), `from ${JSON.stringify(entry)}`);
      if (!/^\s*import\s/m.test(code)) code = `import { ${pkg.clientExport} } from ${JSON.stringify(entry)};\ndeclare const client: InstanceType<typeof ${pkg.clientExport}>;\n${code}`;
      const checked = await tscCheck(ctx.scratch, join(regenerated.dir, "dist"), { "after.mts": `${code}\nexport {};\n` });
      compiles = checked.ok;
      evidence.push({ kind: "typecheck", summary: `the TypeScript after code ${checked.ok ? "compiles" : `does not compile (${checked.output.split("\n").find((line) => /error TS/.test(line)) ?? ""})`} against the new SDK` });
    }
    // The deprecation: the TS marker, with a replacement or a link.
    let marker: { tagged: boolean; guided: boolean } | undefined;
    const binding = other.ts?.kind === "ts" ? other.ts.path : undefined;
    if (pkg && binding && existsSync(join(regenerated.dir, pkg.entry))) {
      const hovered = await hover(ctx.scratch, clientPrelude(join(regenerated.dir, pkg.entry), pkg.clientExport), [`client.${binding.join(".")}`]);
      const tag = hovered.results?.[0]?.tags.find((candidate) => candidate.name === "deprecated");
      marker = { tagged: Boolean(tag), guided: Boolean(tag && GUIDED.test(tag.text)) };
    }
    evidence.push({ kind: "file", summary: `${guide.file.split("/").pop()}: names ${FIELD} ${named}; ${found.length} before and after pairs${ts ? " (one in TypeScript)" : ""}; deprecated ${other.key}: TS @deprecated ${marker?.tagged ?? "not read"}, names a replacement or link ${marker?.guided ?? "not read"}` });
    if (!named) return ctx.fail(`the migration guide does not mention the newly required ${FIELD}`, evidence);
    if (!found.length) return ctx.fail("the migration guide has no before and after code for the breaking change", evidence);
    if (compiles === false) return ctx.fail("the migration guide's after code does not compile against the new SDK", evidence);
    const gaps = [...(compiles === undefined ? ["no TypeScript after code to compile"] : []), ...(marker && !marker.tagged ? ["the deprecated operation has no @deprecated marker"] : []), ...(marker?.tagged && !marker.guided ? ["the deprecation marker names no replacement or link"] : [])];
    if (gaps.length) return ctx.partial(`the guide covers the breaking change with code that compiles; ${gaps.join("; ")}`, evidence);
    return ctx.pass("the migration guide covers the breaking change with before and after code that compiles, and the deprecation marker names a replacement or link", evidence);
  },
  redFixtures: [
    {
      id: "major-not-in-shipped-guide",
      describe: "a subject with no generator ships a changelog with a breaking 2.0.0 and a migration guide that never mentions it",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const mutated = await fx.mutate(
          base,
          writeFile("CHANGELOG.md", ["# Changelog", "", "## 2.0.0 (2026-11-01)", "", "### Breaking changes", "", "* `orders.cancel` was removed; `Order.total_cents` replaces `Order.total`.", "", "## 1.0.0 (2026-10-01)", "", "First release.", ""].join("\n"), "a changelog with a breaking major"),
          writeFile("MIGRATION.md", ["# Migration guide", "", "## Client options", "", "Before:", "", "```ts", "const client = new Client({ key });", "```", "", "After:", "", "```ts", "const client = new Client({ apiKey: key });", "```", ""].join("\n"), "a migration guide that covers another change"),
        );
        // No generator: the subject is judged from the guide and changelog it ships.
        const { lockstepCli: _generator, ...shipped } = mutated;
        return shipped;
      },
    },
    {
      id: "no-migration-guide",
      describe: "the generator writes no migration guide",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const copy = await fx.copy(base);
        const fake = join(fx.scratch, "no-migration-generator.mjs");
        writeFileSync(
          fake,
          [
            'import { cpSync, rmSync } from "node:fs";',
            'import { join } from "node:path";',
            `const KIT = ${JSON.stringify(copy.root)};`,
            "const [command, ...rest] = process.argv.slice(2);",
            'const out = rest[rest.indexOf("--out") + 1];',
            'if (command === "generate") { cpSync(KIT, out, { recursive: true, filter: (source) => !source.includes("node_modules") }); rmSync(join(out, "MIGRATION.md"), { force: true }); }',
            'else if (command === "surface-manifest") { cpSync(join(KIT, "surface-manifest.v2.json"), out); }',
            'else { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }',
          ].join("\n"),
        );
        return { ...copy, lockstepCli: fake };
      },
    },
  ],
});

/** The version header an operation declares (name, pinned value), from the spec. */
function versionHeader(ctx: { spec(): SpecModel | undefined }, opKey: string): { name: string; value: string } | undefined {
  const model = ctx.spec();
  const op = model?.operations.find((candidate) => candidate.key === opKey.split("#")[0]);
  const param = op?.params.find((candidate) => candidate.in === "header" && /version/i.test(candidate.name));
  if (!param) return undefined;
  const schema = (param.schema ?? {}) as { default?: unknown; enum?: unknown[]; example?: unknown };
  const value = schema.default ?? schema.enum?.[0] ?? schema.example ?? (model?.root as { info?: { version?: unknown } } | undefined)?.info?.version;
  return typeof value === "string" ? { name: param.name, value } : { name: param.name, value: "" };
}

export const v4 = defineCriterion({
  id: "docs/V4",
  area: "docs",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripe("src/apiVersion.ts", 3, "the pinned API version")],
  applies(ctx) {
    if (!sdkTargets(ctx).length) return { na: "the subject ships no SDK" };
    const role = ctx.role("get") ?? ctx.role("list");
    if (!role) return { na: "the API has no get or list operation" };
    if (ctx.spec() && !versionHeader(ctx, role.opKey)) return { na: "the API does not version by a request header" };
    return true;
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const header = versionHeader(ctx, role.opKey);
    if (!header) return ctx.unknown("no spec is pinned for this subject, so bench cannot tell whether the API versions by header");
    const args = { ...role.args, headers: Object.fromEntries(Object.entries(role.args.headers ?? {}).filter(([name]) => name.toLowerCase() !== header.name.toLowerCase())) };
    const evidence: EvidenceRef[] = [];
    const hard: string[] = [];
    const soft: string[] = [];
    let ran = 0;
    for (const target of sdkTargets(ctx)) {
      const worker = await tryWorker(ctx, target);
      if ("error" in worker) continue;
      ran += 1;
      const plain = await worker.call(role.opKey, args, "call", { script: scriptOf(role, [role.ok(), role.ok()]) });
      const sent = plain.wire.map((exchange) => exchange.request.headers.find(([name]) => name === header.name.toLowerCase())?.[1]);
      const pinned = sent.length > 0 && sent.every((value) => value && (!header.value || value === header.value));
      const override = await worker.call(role.opKey, args, "call", { script: scriptOf(role, [role.ok()]), options: { headers: { [header.name]: "2099-01-01" } } });
      const overridden = override.wire.some((exchange) => exchange.request.headers.some(([name, value]) => name === header.name.toLowerCase() && value === "2099-01-01"));
      evidence.push({ kind: "wire", summary: `${LABEL[target]}: ${header.name} on ${sent.filter(Boolean).length} of ${sent.length} requests (${[...new Set(sent)].join(", ") || "none"}; pinned ${header.value || "?"}); a per-call override ${overridden ? "is sent" : "is not sent"}` });
      if (!pinned) hard.push(`${LABEL[target]}: the SDK does not send the pinned ${header.name} on every call`);
      else if (!overridden) soft.push(`${LABEL[target]}: one call cannot override ${header.name}`);
    }
    if (!ran) return ctx.unknown("no SDK host could start", evidence);
    if (hard.length) return ctx.fail([...hard, ...soft].join("; "), evidence);
    if (soft.length) return ctx.partial(soft.join("; "), evidence);
    return ctx.pass(`every SDK sends ${header.name}: ${header.value} on every call and lets a call override it`, evidence);
  },
  redFixtures: [
    {
      id: "version-not-pinned",
      describe: "an API that versions by header; the TS SDK drops the header unless the caller passes it",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "file:bench/criteria/docs/red/versioned.yaml" });
        return fx.mutate(base, writeFile("bench-v4-note.txt", "the generated SDK is judged as generated: it pins no version header\n", "mark the copy"));
      },
    },
  ],
});

export const versioningCriteria = [v3, v4];

