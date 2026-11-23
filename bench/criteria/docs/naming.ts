// docs naming rows. N2 reads the names the SDKs bind (the manifest's TypeScript, Python and Go
// bindings, each confirmed to resolve on the TypeScript client) and judges the verb set, nesting and
// per-language casing. N3 regenerates the kit from its spec with one operationId renamed, over a copy
// of the kit so its own lock is in force, and asks whether the public name held or the old one stayed
// as a deprecated alias (kits only: an exemplar has no generator bench can run).
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { parseSurfaceManifest } from "../../../src/surface/manifest.js";
import type { OwnedRunContext } from "../../core/context.js";
import { defineCriterion } from "../../core/criterion.js";
import { editJson, replaceInFiles } from "../../core/mutation.js";
import type { EvidenceRef } from "../../core/types.js";
import { kitSpec, operationOf, type SpecDoc } from "../mcp/regen.js";
import { clientPrelude, hover } from "./hover.js";
import { tryWorker } from "./probe.js";
import { ref } from "./refs.js";

const CRUD = new Set(["list", "get", "retrieve", "create", "update", "delete", "fetch", "read", "patch", "put", "post"]);
const verbOf = (name: string): string => (/^[a-z]+/.exec(name)?.[0] ?? /^[A-Z][a-z]*/.exec(name)?.[0]?.toLowerCase() ?? name).toLowerCase();
const words = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** The static segment after a path parameter: a sub-collection (/orders/{id}/items) or an action (/orders/{id}/cancel). */
function subSegment(path: string): string | undefined {
  const parts = path.split("/").filter(Boolean);
  for (let index = 1; index < parts.length; index += 1) if (/^\{/.test(parts[index - 1]!) && !/^\{/.test(parts[index]!)) return parts[index]!;
  return undefined;
}

export const n2 = defineCriterion({
  id: "docs/N2",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.stripeGo("README.md", 176, "Create, Retrieve, Update, Delete, List"), ref.openai("api.md", 43, "client.chat.completions.create: nested resources are namespaces")],
  applies(ctx) {
    return (ctx.subject.manifest?.operations ?? []).some((row) => row.ts || row.python || row.go) ? true : { na: "the subject binds no SDK operation" };
  },
  async run(ctx) {
    const rows = ctx.subject.manifest!.operations;
    const evidence: EvidenceRef[] = [];
    // The TypeScript names must exist on the client before they are judged.
    let missing: string[] = [];
    if (ctx.has("ts")) {
      const worker = await tryWorker(ctx, "ts");
      if (!("error" in worker)) missing = (await worker.load((ctx as OwnedRunContext).loadSpec("ts"))).missing;
    }
    const verbs = new Map<string, string[]>();
    const actions: string[] = [];
    const flattened: string[] = [];
    const casing: string[] = [];
    for (const row of rows) {
      const path = row.key.split("#")[0]!.split(" ")[1] ?? "";
      const ts = row.ts?.kind === "ts" ? row.ts.path : undefined;
      const method = ts?.[ts.length - 1] ?? (row.python?.kind === "python" ? row.python.path[row.python.path.length - 1] : row.go?.kind === "go" ? row.go.method : undefined);
      if (!method) continue;
      const segment = subSegment(path);
      const verb = verbOf(method);
      // A named action: the path ends in the verb (/orders/{id}/cancel), or the spec's own operationId
      // leads with the same non-CRUD verb (sendEmail bound as emails.send).
      const declared = (row.operationId ? words(row.operationId.split(/[/.:]/).pop() ?? "")[0] : undefined) === verb && !CRUD.has(verb);
      const action = declared || Boolean(segment && (words(method)[0] === segment.toLowerCase().replace(/[-_]/g, "") || verb === segment.toLowerCase()));
      if (action) actions.push(`${row.key} -> ${method}`);
      else verbs.set(verb, [...(verbs.get(verb) ?? []), method]);
      // A sub-collection is a namespace (orders.items.list), not a method on the parent (orders.listItems).
      if (segment && !action && ts && ts.length < 3 && words(method).slice(1).join("").includes(segment.toLowerCase().replace(/[-_]/g, "").replace(/s$/, ""))) flattened.push(`${ts.join(".")} (${row.key})`);
      if (ts && !/^[a-z][A-Za-z0-9]*$/.test(method)) casing.push(`TS ${ts.join(".")}`);
      if (row.python?.kind === "python" && !row.python.path.every((part) => /^[a-z][a-z0-9_]*$/.test(part))) casing.push(`Python ${row.python.path.join(".")}`);
      if (row.go?.kind === "go" && (!/^[A-Z]/.test(row.go.method) || /(Id|Url|Http|Api|Json)(?![a-z])/.test(row.go.method + row.go.service))) casing.push(`Go ${row.go.service}.${row.go.method}`);
    }
    const distinct = [...verbs.keys()];
    evidence.push({ kind: "text", summary: `${rows.length} operations: ${distinct.length} verbs (${distinct.join(", ")}), ${actions.length} named actions; ${flattened.length} sub-collections flattened into a parent method${flattened.length ? ` (${flattened.slice(0, 3).join(", ")})` : ""}; ${casing.length} casing breaks${casing.length ? ` (${casing.slice(0, 3).join(", ")})` : ""}; ${missing.length} bound TS names do not resolve` });
    if (missing.length) return ctx.fail(`${missing.length} bound names do not exist on the TypeScript client (${missing.slice(0, 3).join(", ")})`, evidence);
    if (casing.length) return ctx.fail(`${casing.length} names break their language's casing (${casing.slice(0, 3).join(", ")})`, evidence);
    if (distinct.length > 8) return ctx.fail(`${distinct.length} distinct verbs beyond named actions (${distinct.join(", ")}); the rule allows 8`, evidence);
    if (flattened.length) return ctx.partial(`${flattened.length} nested resources are flattened into parent methods (${flattened.slice(0, 3).join(", ")})`, evidence);
    return ctx.pass(`${distinct.length} shared verbs plus ${actions.length} named actions, nested resources are namespaces, and every language keeps its casing`, evidence);
  },
  redFixtures: [
    {
      id: "snake-case-ts-method",
      describe: "a TypeScript method is renamed to snake_case in the SDK and its binding",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        return fx.mutate(
          base,
          replaceInFiles(["dist/sdk/resources/orders.mjs", "dist/sdk/resources/orders.d.mts"], /\blistItems\b/g, "list_items", "rename listItems to list_items"),
          editJson(
            "surface-manifest.v2.json",
            (value) => {
              const manifest = value as { operations: Array<{ ts?: { path: string[] } }> };
              for (const row of manifest.operations) if (row.ts?.path.join(".") === "orders.listItems") row.ts.path = ["orders", "list_items"];
              return manifest;
            },
            "bind orders.list_items",
          ),
        );
      },
    },
  ],
});

const RENAMED = "benchRenamedOperation";

export const n3 = defineCriterion({
  id: "docs/N3",
  area: "docs",
  version: 1,
  owner: 9,
  mode: "machine",
  buyerFirst: false,
  tier: "stage",
  timeoutMs: 300_000,
  subjectKinds: ["kit", "exemplar"],
  exemplarRefs: [ref.openai("tests/backwards-compat-resource-exports.test.ts", 1, "old public names stay importable"), ref.openai("AGENTS.md", 1, "preserve declarations without explicit breaking-change authorization")],
  applies(ctx) {
    if (!ctx.has("ts")) return { na: "the subject ships no TypeScript SDK to read names from" };
    return ctx.role("get") ?? ctx.role("list") ? true : { na: "the API has no get or list operation to rename" };
  },
  async run(ctx) {
    const role = (ctx.role("get") ?? ctx.role("list"))!;
    const before = ctx.subject.manifest!.operations.find((row) => row.key === role.opKey)?.ts;
    if (before?.kind !== "ts") return ctx.unknown(`no TypeScript binding for ${role.opKey}`);
    // A published SDK cannot be regenerated; its frozen names would be read across two pinned releases.
    if (!ctx.subject.lockstepCli) return ctx.unknown("the subject has no generator build to regenerate with (a published SDK's names would be compared across two pinned releases, which the exemplar lock does not pin)");
    const spec = kitSpec(ctx.subject.root);
    if (!spec) return ctx.unknown("the kit ships no copy of its spec");
    const doc = (spec.json ? JSON.parse(spec.text) : parse(spec.text)) as SpecDoc;
    const op = operationOf(doc, role.opKey);
    if (!op) return ctx.unknown(`the spec has no operation for ${role.opKey}`);
    const oldId = String(op.operationId ?? "");
    op.operationId = RENAMED;
    // Regenerate over a copy of the kit: its lock is what freezes names.
    const work = join(ctx.scratch, "n3");
    const kit = join(work, "kit");
    mkdirSync(join(work, "cwd"), { recursive: true });
    cpSync(ctx.subject.root, kit, { recursive: true, filter: (source) => !source.includes("node_modules") });
    const v2 = join(work, `v2.${spec.json ? "json" : "yaml"}`);
    writeFileSync(v2, spec.json ? JSON.stringify(doc, null, 2) : stringify(doc));
    const generated = await ctx.tool.run("generate", [v2, "--out", kit], { cwd: join(work, "cwd"), timeoutMs: 240_000 });
    if (generated.exit !== 0) return ctx.unknown(`regenerate failed (exit ${generated.exit}): ${(generated.stderr || generated.stdout).split("\n").slice(-2).join(" ").slice(0, 200)}`);
    await ctx.tool.run("surface-manifest", [v2, "--out", join(kit, "surface-manifest.v2.json")], { cwd: join(work, "cwd"), timeoutMs: 240_000 });
    const manifest = parseSurfaceManifest(readFileSync(join(kit, "surface-manifest.v2.json"), "utf8"));
    const after = manifest.operations.find((row) => row.key === role.opKey)?.ts;
    const oldName = before.path.join(".");
    const newName = after?.kind === "ts" ? after.path.join(".") : undefined;
    const evidence: EvidenceRef[] = [{ kind: "file", summary: `operationId ${oldId} renamed to ${RENAMED}; the public TS name was ${oldName}, after regeneration ${newName ?? "unbound"}` }];
    if (newName === oldName) return ctx.pass(`renaming the operationId left the public name ${oldName} unchanged`, evidence);
    const entry = join(kit, ctx.subject.manifest!.packages.ts!.entry);
    const hovered = await hover(ctx.scratch, clientPrelude(entry, ctx.subject.manifest!.packages.ts!.clientExport), [`client.${oldName}`]);
    const old = hovered.results?.[0];
    evidence.push({ kind: "typecheck", summary: `the old name ${oldName} in the regenerated SDK: ${old?.found ? `resolves${old.tags.some((tag) => tag.name === "deprecated") ? ", @deprecated" : ", not deprecated"}` : "does not resolve"}` });
    if (!hovered.results) return ctx.unknown(hovered.error ?? "the language service gave no answer", evidence);
    if (!old?.found) return ctx.fail(`renaming the operationId renamed the public method ${oldName} to ${newName ?? "nothing"} with no alias`, evidence);
    if (!old.tags.some((tag) => tag.name === "deprecated")) return ctx.partial(`the method was renamed to ${newName}; the old name ${oldName} still resolves but is not marked deprecated`, evidence);
    return ctx.pass(`the method was renamed to ${newName} and ${oldName} stays as a deprecated alias`, evidence);
  },
  redFixtures: [
    {
      id: "rename-without-alias",
      describe: "the generator renames the method with the operationId and keeps no alias",
      async build(fx) {
        const base = await fx.base({ kind: "kit", specId: "harbor" });
        const copy = await fx.copy(base);
        const fake = join(fx.scratch, "renaming-generator.mjs");
        writeFileSync(
          fake,
          [
            'import { cpSync, readFileSync, writeFileSync, readdirSync } from "node:fs";',
            'import { join } from "node:path";',
            `const KIT = ${JSON.stringify(copy.root)};`,
            "const [command, ...rest] = process.argv.slice(2);",
            'const out = rest[rest.indexOf("--out") + 1];',
            'if (command === "generate") {',
            '  cpSync(KIT, out, { recursive: true, filter: (source) => !source.includes("node_modules") });',
            '  for (const file of readdirSync(join(out, "dist/sdk/resources"))) {',
            '    const path = join(out, "dist/sdk/resources", file);',
            '    writeFileSync(path, readFileSync(path, "utf8").replace(/^(\\s+)get\\(/gm, "$1benchRenamedOperation("));',
            "  }",
            '} else if (command === "surface-manifest") {',
            '  const manifest = JSON.parse(readFileSync(join(KIT, "surface-manifest.v2.json"), "utf8"));',
            '  for (const row of manifest.operations) if (row.ts && row.ts.path[row.ts.path.length - 1] === "get") row.ts.path = [...row.ts.path.slice(0, -1), "benchRenamedOperation"];',
            "  writeFileSync(out, JSON.stringify(manifest));",
            '} else { process.stderr.write("unknown command " + command + "\\n"); process.exit(2); }',
          ].join("\n"),
        );
        return { ...copy, lockstepCli: fake };
      },
    },
  ],
});

export const namingCriteria = [n2, n3];
