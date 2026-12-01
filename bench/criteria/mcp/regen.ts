// Regeneration for the rows that ask "what happens when the API changes": copy the subject's own
// spec, apply an edit to the parsed document, and run the subject's generator again on it (a kit
// subject carries the build that made it). Used by MCP N4, V1, V3, Q1 and docs N3, V2.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { parseSurfaceManifest, type SurfaceManifestV2 } from "../../../src/surface/manifest.js";
import type { RunContext } from "../../core/criterion.js";

const SPEC_NAMES = ["openapi.yaml", "openapi.yml", "openapi.json"];

export interface SpecDoc {
  paths?: Record<string, Record<string, Record<string, unknown>>>;
  components?: { schemas?: Record<string, Record<string, unknown>> };
  [key: string]: unknown;
}

/** The spec the kit was built from, as the kit ships it. */
export function kitSpec(root: string): { path: string; text: string; json: boolean } | undefined {
  for (const name of SPEC_NAMES) {
    const path = join(root, name);
    if (existsSync(path)) return { path, text: readFileSync(path, "utf8"), json: name.endsWith(".json") };
  }
  return undefined;
}

/** The operation object of an operation key ("GET /v1/orders/{id}") in a parsed spec. */
export function operationOf(doc: SpecDoc, opKey: string): Record<string, unknown> | undefined {
  const [method, path] = opKey.split("#")[0]!.split(" ");
  return doc.paths?.[path!]?.[method!.toLowerCase()];
}

export interface Regenerated {
  dir: string;
  v1: string;
  v2: string;
  manifest?: SurfaceManifestV2;
  log: string;
}

let seq = 0;

/**
 * Regenerate the kit from an edited copy of its spec. previous: run the documented change flow, so the
 * release notes the kit writes can be read. That flow is `bump --base-spec <old> --write` inside a copy of
 * the kit (the spec copy edited in place), then `generate` there; exit 3 from bump is a release written on
 * the reduced wire fallback and still counts. A build without that flow (bump refuses) falls back to
 * `generate <new> --out <dir> --previous <old>`, the flow before it.
 */
export async function regenerate(ctx: RunContext, label: string, edit: (doc: SpecDoc) => void, options: { previous?: boolean } = {}): Promise<Regenerated | { unknown: string }> {
  if (!ctx.subject.lockstepCli) return { unknown: "the subject has no generator build to regenerate with" };
  const spec = kitSpec(ctx.subject.root);
  if (!spec) return { unknown: "the kit ships no copy of its spec" };
  seq += 1;
  const work = join(ctx.scratch, `regen-${label}-${seq}`);
  mkdirSync(join(work, "cwd"), { recursive: true });
  const ext = spec.json ? "json" : "yaml";
  const v1 = join(work, `v1.${ext}`);
  const v2 = join(work, `v2.${ext}`);
  writeFileSync(v1, spec.text);
  const doc = (spec.json ? JSON.parse(spec.text) : parse(spec.text)) as SpecDoc;
  edit(doc);
  const text = spec.json ? JSON.stringify(doc, null, 2) : stringify(doc);
  writeFileSync(v2, text);
  const dir = join(work, "kit");
  let generated: Awaited<ReturnType<typeof ctx.tool.run>> | undefined;
  if (options.previous) {
    cpSync(ctx.subject.root, dir, { recursive: true, filter: (source) => !/\/node_modules(\/|$)/.test(source) });
    writeFileSync(join(dir, spec.path.slice(ctx.subject.root.length + 1)), text);
    const bump = await ctx.tool.run("bump", ["--base-spec", v1, "--write"], { cwd: dir, timeoutMs: 120_000 });
    if (bump.exit === 0 || bump.exit === 3) generated = await ctx.tool.run("generate", [], { cwd: dir, timeoutMs: 300_000 });
  }
  generated ??= await ctx.tool.run("generate", [v2, "--out", dir, ...(options.previous ? ["--previous", v1] : [])], { cwd: join(work, "cwd"), timeoutMs: 300_000 });
  if (generated.exit !== 0) return { unknown: `regenerate failed (exit ${generated.exit}): ${(generated.stderr || generated.stdout).split("\n").slice(-3).join(" ").slice(0, 300)}` };
  const surface = await ctx.tool.run("surface-manifest", [v2, "--out", join(dir, "surface-manifest.v2.json")], { cwd: join(work, "cwd"), timeoutMs: 300_000 });
  const out: Regenerated = { dir, v1, v2, log: `${generated.stdout}\n${generated.stderr}` };
  if (surface.exit === 0 && existsSync(join(dir, "surface-manifest.v2.json"))) out.manifest = parseSurfaceManifest(readFileSync(join(dir, "surface-manifest.v2.json"), "utf8"));
  return out;
}

/** Another operation than the role's, preferring one with no path parameters (a removal target). */
export function otherOperation(manifest: SurfaceManifestV2 | undefined, avoid: string[]): string | undefined {
  const rows = (manifest?.operations ?? []).filter((row) => !avoid.includes(row.key) && !row.key.includes("#"));
  return (rows.find((row) => row.safe && /\{/.test(row.key)) ?? rows[rows.length - 1])?.key;
}
