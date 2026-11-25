// cli versioning row VER-1: the CLI's version follows its surface contract. Removing or renaming a
// command or a flag is a major (below 1.0, a minor, the semver 0.x convention npm and Cargo read), and
// a renamed command keeps a deprecated alias that warns once on stderr. Judged by making the history:
// copy the kit, change its spec the way APIs change (an operation renamed, a query parameter removed),
// release it the way the kit's own docs say (bump --write, then generate in the kit), and run the old
// command lines on the new CLI against the recording server. A pinned exemplar is one release; bench
// pins no earlier one, so the row is unknown there.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { parseSurfaceManifest, type SurfaceManifestV2 } from "../../../src/surface/manifest.js";
import { defineCriterion } from "../../core/criterion.js";
import type { EvidenceRef } from "../../core/types.js";
import { kitSpec, operationOf, type SpecDoc } from "../mcp/regen.js";
import { ref } from "./refs.js";
import { argvFor, cliBindingFor, hasCli, rejectsOption, runCli, type CliBinding } from "./support.js";

const SEMVER = /(\d+)\.(\d+)\.(\d+)/;

/** b is a major release after a: the major moves, or below 1.0 the minor moves. */
export function isMajorStep(a: string, b: string): boolean {
  const from = SEMVER.exec(a);
  const to = SEMVER.exec(b);
  if (!from || !to) return false;
  const [fromMajor, fromMinor] = [Number(from[1]), Number(from[2])];
  const [toMajor, toMinor] = [Number(to[1]), Number(to[2])];
  if (toMajor > fromMajor) return true;
  return fromMajor === 0 && toMajor === 0 && toMinor > fromMinor;
}

/** Drop a query parameter from an operation (inline, or through a $ref to components.parameters). */
function dropQueryParam(doc: SpecDoc, opKey: string, wire: string): boolean {
  const [method, path] = opKey.split("#")[0]!.split(" ");
  const item = doc.paths?.[path!] as Record<string, unknown> | undefined;
  const params = (doc.components as { parameters?: Record<string, { name?: string; in?: string }> } | undefined)?.parameters ?? {};
  const named = (entry: unknown): boolean => {
    const value = entry as { name?: string; in?: string; $ref?: string };
    const resolved = value.$ref?.startsWith("#/components/parameters/") ? params[value.$ref.slice("#/components/parameters/".length)] : value;
    return resolved?.name === wire && resolved?.in === "query";
  };
  let dropped = false;
  for (const holder of [item?.[method!.toLowerCase()] as Record<string, unknown> | undefined, item]) {
    const list = holder?.parameters;
    if (!Array.isArray(list)) continue;
    const kept = list.filter((entry) => !named(entry));
    if (kept.length !== list.length) {
      holder!.parameters = kept;
      dropped = true;
    }
  }
  return dropped;
}

function semverOf(text: string): string | undefined {
  return text.split(/\s+/).find((word) => /^v?\d+\.\d+\.\d+/.test(word))?.replace(/^v/, "");
}

export const ver1 = defineCriterion({
  id: "cli/VER-1",
  area: "cli",
  version: 1,
  owner: 8,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 300_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [
    ref.vercel("packages/cli/.agents/skills/cli-ux/references/guidelines.md", 977, "changing a contract: renames keep a deprecated alias for one major"),
    ref.clig("content/_index.md", 984, "keep changes additive; warn before a breaking change"),
  ],
  applies(ctx) {
    if (!hasCli(ctx.subject)) return { na: "the subject has no CLI" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to rename" };
  },
  async run(ctx) {
    if (ctx.subject.kind !== "kit" || !ctx.subject.lockstepCli) return ctx.unknown("VER-1 compares two releases of a CLI; this subject is one pinned release and bench pins no earlier one");
    const spec = kitSpec(ctx.subject.root);
    if (!spec) return ctx.unknown("the kit ships no copy of its spec to change");
    const renamed = (ctx.role("get") ?? ctx.role("list"))!;
    const renamedV1 = cliBindingFor(ctx.subject, renamed.opKey);
    if (!renamedV1) return ctx.unknown(`the manifest has no CLI binding for ${renamed.opKey}`);
    const list = ctx.role("list");
    const listV1 = list ? cliBindingFor(ctx.subject, list.opKey) : undefined;
    const removable = listV1 ? Object.entries(listV1.flags).find(([wire]) => wire !== list!.pagination?.param && wire !== list!.pagination?.limitParam) : undefined;
    const evidence: EvidenceRef[] = [];

    // The next spec: one operation renamed, one query parameter removed.
    const doc = (spec.json ? JSON.parse(spec.text) : parse(spec.text)) as SpecDoc;
    const op = operationOf(doc, renamed.opKey);
    if (!op) return ctx.unknown(`the kit's spec has no operation ${renamed.opKey}`);
    const oldId = typeof op.operationId === "string" ? op.operationId : undefined;
    // The operation's own verb is swapped for a synonym (getOrder becomes fetchOrder), the rename an API
    // makes when it renames an action; a CLI that takes its verbs from the HTTP method keeps its name.
    op.operationId = oldId && /^[a-z]+[A-Z]/.test(oldId) ? oldId.replace(/^[a-z]+/, "fetch") : `fetch${oldId ? oldId[0]!.toUpperCase() + oldId.slice(1) : "Operation"}`;
    const dropped = removable ? dropQueryParam(doc, list!.opKey, removable[0]) : false;
    const work = join(ctx.scratch, "ver1");
    const kitDir = join(work, "kit");
    cpSync(ctx.subject.root, kitDir, { recursive: true, filter: (source) => !source.includes("/node_modules/") });
    const v1 = join(work, `v1${spec.json ? ".json" : ".yaml"}`);
    writeFileSync(v1, spec.text);
    const specFile = join(kitDir, spec.path.slice(ctx.subject.root.length + 1));
    writeFileSync(specFile, spec.json ? JSON.stringify(doc, null, 2) : stringify(doc));
    evidence.push({ kind: "text", summary: `next spec: ${renamed.opKey} renamed (operationId ${oldId ?? "none"} to ${String(op.operationId)})${dropped ? `; query parameter ${removable![0]} of ${list!.opKey} removed` : ""}` });

    // The release, the way the kit documents it.
    const bump = await ctx.tool.run("bump", ["--base-spec", v1, "--write"], { cwd: kitDir, timeoutMs: 120_000 });
    const named = /(\d+\.\d+\.\d+)\s*->\s*(\d+\.\d+\.\d+)/.exec(`${bump.stdout}\n${bump.stderr}`);
    evidence.push({ kind: "text", summary: `bump --write: exit ${bump.exit}${named ? `, ${named[1]} -> ${named[2]}` : ", no version step printed"}` });
    const generated = await ctx.tool.run("generate", [], { cwd: kitDir, timeoutMs: 300_000 });
    if (generated.exit !== 0) return ctx.unknown(`generate in the kit failed after the spec change (exit ${generated.exit}): ${(generated.stderr || generated.stdout).split("\n").slice(-3).join(" ").slice(0, 240)}`, evidence);
    const surface = await ctx.tool.run("surface-manifest", [specFile, "--out", join(kitDir, "surface-manifest.v2.json")], { cwd: kitDir, timeoutMs: 120_000 });
    let manifest: SurfaceManifestV2 | undefined;
    try {
      manifest = surface.exit === 0 ? parseSurfaceManifest(readFileSync(join(kitDir, "surface-manifest.v2.json"), "utf8")) : undefined;
    } catch {
      manifest = undefined;
    }
    const entryRel = ctx.subject.manifest?.packages.cli?.entry;
    if (!manifest || !entryRel || !existsSync(join(kitDir, entryRel))) return ctx.unknown("the released kit has no readable CLI surface", evidence);
    const entry = join(kitDir, entryRel);
    const v2Binding = (key: string): CliBinding | undefined => manifest!.operations.find((row) => row.key === key)?.cli;

    // Versions as the two CLIs report them.
    const before = semverOf((await runCli(ctx, ["--version"])).stdout);
    const after = semverOf((await runCli(ctx, ["--version"], { entry })).stdout);
    evidence.push({ kind: "text", summary: `--version: ${before ?? "none"} before, ${after ?? "none"} after` });
    if (!before || !after) return ctx.unknown("--version prints no semver on one of the two releases", evidence);

    // The renamed command: the v1 line still runs on v2 (an alias), and says it is deprecated once.
    const changes: string[] = [];
    const breaking: string[] = [];
    const gaps: string[] = [];
    const renamedV2 = v2Binding(renamed.opKey);
    const wasRenamed = Boolean(renamedV2 && renamedV2.argv.join(" ") !== renamedV1.argv.join(" "));
    const script = { steps: [{ match: renamed.match, respond: [renamed.ok()] }] };
    const oldLine = argvFor(renamedV1, renamed.args);
    const old = await runCli(ctx, oldLine, { entry, script });
    const values = Object.values(renamed.args.path).map((value) => encodeURIComponent(String(value)));
    const oldWorks = old.wire.length > 0 && values.every((value) => old.wire[0]!.request.path.includes(value));
    const warnings = old.stderr.split("\n").filter((line) => /deprecat/i.test(line));
    evidence.push({ kind: "wire", summary: `v1 line "${oldLine.join(" ")}" on the new CLI: exit ${old.exit}, ${old.wire.length} requests, ${warnings.length} deprecation lines${renamedV2 ? `; the command is now "${renamedV2.argv.join(" ")}"` : ""}` });
    if (wasRenamed) {
      changes.push(`"${renamedV1.argv.join(" ")}" renamed to "${renamedV2!.argv.join(" ")}"`);
      if (!oldWorks) breaking.push(`"${renamedV1.argv.join(" ")}" no longer runs (exit ${old.exit}), no alias`);
      else if (warnings.length === 0) gaps.push(`the old name "${renamedV1.argv.join(" ")}" runs but prints no deprecation warning`);
      else if (warnings.length > 1) gaps.push(`the deprecation warning prints ${warnings.length} times`);
    } else if (!oldWorks) breaking.push(`"${renamedV1.argv.join(" ")}" no longer runs (exit ${old.exit})`);

    // The removed query parameter: its flag is gone, or kept as a deprecated no-op.
    if (dropped && removable && listV1) {
      const flagLine = [...argvFor(listV1, list!.args), removable[1], String(list!.args.query[removable[0]] ?? "bench-value")];
      const flagged = await runCli(ctx, flagLine, { entry, script: { steps: [{ match: list!.match, respond: [list!.ok()] }] } });
      evidence.push({ kind: "exit", summary: `v1 line "${flagLine.join(" ")}" on the new CLI: exit ${flagged.exit}, ${flagged.wire.length} requests` });
      if (!v2Binding(list!.opKey)?.flags[removable[0]]) changes.push(`${removable[1]} removed`);
      if (rejectsOption(flagged, removable[1])) breaking.push(`${removable[1]} is refused as an unknown flag`);
    }

    const step = `${before} -> ${after}`;
    if (!changes.length && !breaking.length) return ctx.pass(`the CLI kept every v1 command line working across the change (${step})`, evidence);
    if (before === after) return ctx.fail(`the CLI changed (${[...changes, ...breaking].join("; ")}) and its version stayed ${before}`, evidence);
    if (breaking.length && !isMajorStep(before, after)) return ctx.fail(`a breaking CLI change ships as ${step}, not a major: ${breaking.join("; ")}`, evidence);
    if (gaps.length) return ctx.partial(`${step} for ${changes.join("; ")}, but ${gaps.join("; ")}`, evidence);
    return ctx.pass(`${step} for ${changes.join("; ")}${breaking.length ? " (a major)" : ""}${wasRenamed && oldWorks ? "; the old command still runs and warns once" : ""}`, evidence);
  },
  redFixtures: [
    {
      id: "patch-for-everything",
      describe: "the release tool calls every change a patch and writes no new version, so a renamed command and a removed flag ship under the same version",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const copy = await fx.copy(base);
        const real = base.lockstepCli;
        if (!real) throw new Error("the harbor kit has no generator build");
        const standIn = join(fx.scratch, "patch-only-release.mjs");
        writeFileSync(
          standIn,
          `// bench red fixture (cli/VER-1): bump calls every change a patch and writes nothing; every other command is the real build.
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
if (args[0] === "bump") {
  process.stdout.write("BUMP 0.1.0 -> 0.1.1 (patch)\\n");
  process.exit(0);
}
const run = spawnSync(process.execPath, [${JSON.stringify(real)}, ...args], { stdio: "inherit" });
process.exit(run.status ?? 1);
`,
        );
        return { ...copy, lockstepCli: standIn };
      },
    },
  ],
});

export const criteria = [ver1];
