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
import { carriesRepo, docRoot, LABEL, REPO_SCOPE, scriptOf, sdkTargets, tryWorker } from "./probe.js";
import { ref } from "./refs.js";
import { fences, tscCheck } from "./support.js";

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

export const v3 = defineCriterion({
  id: "docs/V3",
  area: "docs",
  version: 1,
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
    if (ctx.subject.kind !== "kit") {
      const guide = migrationGuide(ctx.subject.root);
      if (!guide) return carriesRepo(ctx.subject) ? ctx.fail("the subject ships no migration guide") : ctx.unknown(`no migration guide ships in the package; ${REPO_SCOPE}`);
      const found = pairs(guide.text);
      const evidence: EvidenceRef[] = [{ kind: "file", summary: `${guide.file}: ${found.length} before and after pairs` }];
      if (!found.length) return ctx.fail(`${guide.file} has no before and after code`, evidence);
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
      marker = { tagged: Boolean(tag), guided: Boolean(tag && /\buse\b|\binstead\b|\breplace|https?:\/\//i.test(tag.text)) };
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

