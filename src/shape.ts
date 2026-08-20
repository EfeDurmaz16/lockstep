import type { ApiIR, Resource } from "./ir.js";

const NOISE_SEGMENTS = new Set([
  "api",
  "rest",
  "openapi",
  "public",
  "internal",
  "graphql",
  "json",
]);

const NOISE_TAGS = new Set([
  ...NOISE_SEGMENTS,
  "core",
  "default",
  "general",
  "other",
  "misc",
  "common",
  "all",
  "root",
]);

const MEGA_TAG_SHARE = 0.4;
const MEGA_TAG_MIN_OPS = 30;
const DUMP_SHARE = 0.45;
const DUMP_MIN_OPS = 20;

export function slugify(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isVersionSegment(seg: string): boolean {
  const value = seg.toLowerCase();
  return /^v\d+$/.test(value) || /^\d{4}-\d{2}-\d{2}/.test(value) || /^\d+$/.test(value);
}

export function isNoiseSegment(seg: string): boolean {
  const value = slugify(seg);
  return !value || isVersionSegment(value) || NOISE_SEGMENTS.has(value);
}

export function isNoiseTag(tag: string): boolean {
  const value = slugify(tag);
  return !value || value.length > 48 || isVersionSegment(value) || NOISE_TAGS.has(value);
}

export function pathResourceName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  const statics = parts.filter((part) => !part.startsWith("{") && !isNoiseSegment(part));
  const fallback = parts.filter((part) => !part.startsWith("{"));
  return slugify(statics.at(-1) ?? fallback.at(-1) ?? "root") || "root";
}

export function firstUsableTag(tags: unknown): string | undefined {
  if (!Array.isArray(tags) || typeof tags[0] !== "string") return undefined;
  if (isNoiseTag(tags[0])) return undefined;
  const slug = slugify(tags[0]);
  return slug || undefined;
}

export function resourceName(path: string, tags: unknown, tagShare = 0, totalOps = 0): string {
  const tagged = firstUsableTag(tags);
  const mega = totalOps > MEGA_TAG_MIN_OPS && tagShare > MEGA_TAG_SHARE;
  if (tagged && !mega) return tagged;
  return pathResourceName(path);
}

export function tagShares(ops: Array<{ tags: unknown }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const op of ops) {
    const tag = firstUsableTag(op.tags);
    if (!tag) continue;
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const total = ops.length || 1;
  return new Map([...counts.entries()].map(([tag, count]) => [tag, count / total]));
}

export function largestResource(ir: ApiIR): { name: string; ops: number; share: number } {
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  let best = { name: "", ops: 0, share: 0 };
  for (const resource of ir.resources) {
    if (resource.operations.length > best.ops) {
      best = {
        name: resource.name,
        ops: resource.operations.length,
        share: total ? resource.operations.length / total : 0,
      };
    }
  }
  return best;
}

export function isDumpGrouping(ir: ApiIR): boolean {
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  if (total < DUMP_MIN_OPS) return false;
  return largestResource(ir).share > DUMP_SHARE;
}

function versionNamed(name: string): boolean {
  return isNoiseSegment(name) || isVersionSegment(name);
}

export function hasVersionResource(ir: ApiIR): boolean {
  const total = ir.resources.reduce((n, resource) => n + resource.operations.length, 0);
  if (!total) return false;
  const versionOps = ir.resources
    .filter((resource) => versionNamed(resource.name))
    .reduce((n, resource) => n + resource.operations.length, 0);
  return versionNamed(largestResource(ir).name) || versionOps / total > DUMP_SHARE;
}

export function groupingKind(ir: ApiIR): "good" | "dump" | "version" {
  if (hasVersionResource(ir)) return "version";
  if (isDumpGrouping(ir)) return "dump";
  return "good";
}

export function sortResources(resources: Resource[]): Resource[] {
  return [...resources].sort((a, b) => a.name.localeCompare(b.name));
}
