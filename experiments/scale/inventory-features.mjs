#!/usr/bin/env node
/** Document-level feature inventory for the declared S3 axes. No fetch. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const DECLARE = JSON.parse(readFileSync(join(ROOT, "experiments/scale/DECLARE.json"), "utf8"));
const INDEX = JSON.parse(readFileSync(join(ROOT, "experiments/generation/corpus/index.json"), "utf8"));
const LAB = JSON.parse(readFileSync(join(ROOT, "experiments/generation/results.json"), "utf8"));
const opsOf = Object.fromEntries(LAB.apis.map((row) => [row.id, row.operation_count]));

function resolveLocal(entry) {
  const candidates = [];
  if (entry.file) candidates.push(join(ROOT, entry.file));
  for (const ext of ["json", "yaml", "yml"]) {
    candidates.push(join(ROOT, "experiments/corpus/snapshots", `${entry.id}.${ext}`));
    candidates.push(join(ROOT, "experiments/generation/specs", `${entry.id}.${ext}`));
  }
  return candidates.find((path) => existsSync(path));
}

function walk(value, visit, path = "") {
  if (!value || typeof value !== "object") return;
  visit(value, path);
  if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, visit, `${path}[${i}]`));
    return;
  }
  for (const [key, child] of Object.entries(value)) walk(child, visit, path ? `${path}.${key}` : key);
}

function allofDepth(node, depth = 1) {
  if (!node || typeof node !== "object") return depth;
  const next = Array.isArray(node.allOf) ? node.allOf : [];
  if (!next.length) return depth;
  return Math.max(depth, ...next.map((child) => allofDepth(child, depth + 1)));
}

function inventory(doc) {
  const flags = {
    oneof_anyof_response: false,
    allof_depth_gt2: false,
    multi_security: false,
    multipart_form: false,
    webhooks_callbacks: false,
    recursive_ref: false,
    vendor_extension_semantics: false,
    status_varies: false,
    param_style: false,
  };
  const schemes = Object.keys(doc.components?.securitySchemes ?? doc.securityDefinitions ?? {});
  if (schemes.length >= 2) flags.multi_security = true;
  if (doc.webhooks && Object.keys(doc.webhooks).length) flags.webhooks_callbacks = true;
  const defaultStyle = new Set(["simple", "form", undefined]);
  const seenRefs = new Map();
  walk(doc, (node, path) => {
    if (Array.isArray(node.allOf) && allofDepth(node) > 2) flags.allof_depth_gt2 = true;
    if (node.callbacks && typeof node.callbacks === "object") flags.webhooks_callbacks = true;
    const inResponse = /\.responses\./.test(path) || /\.content\./.test(path);
    if (inResponse && (Array.isArray(node.oneOf) || Array.isArray(node.anyOf))) flags.oneof_anyof_response = true;
    if (node.content && (node.content["multipart/form-data"] || node.content["application/x-www-form-urlencoded"])) {
      flags.multipart_form = true;
    }
    if (typeof node.style === "string" && !defaultStyle.has(node.style)) flags.param_style = true;
    if (node.in === "query" && node.explode === false) flags.param_style = true;
    if (node && typeof node === "object") {
      for (const key of Object.keys(node)) {
        if (
          key.startsWith("x-") &&
          /auth|paginat|cursor|discriminator|security|token|api-key|apikey/i.test(key)
        ) {
          flags.vendor_extension_semantics = true;
        }
      }
    }
    if (typeof node.$ref === "string") {
      const hits = seenRefs.get(node.$ref) ?? 0;
      seenRefs.set(node.$ref, hits + 1);
    }
  });
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    if (!item || typeof item !== "object") continue;
    for (const [method, op] of Object.entries(item)) {
      if (!op || typeof op !== "object") continue;
      if (!/^(get|post|put|patch|delete|head|options)$/.test(method)) continue;
      if (op.security && schemes.length >= 1 && JSON.stringify(op.security) !== JSON.stringify(doc.security ?? [])) {
        flags.multi_security = true;
      }
      const bodies = Object.entries(op.responses ?? {})
        .filter(([status]) => /^2/.test(status))
        .map(([, res]) => JSON.stringify(res?.content ?? res?.schema ?? null));
      if (new Set(bodies).size >= 2) flags.status_varies = true;
    }
  }
  // Cheap recursion: a component that $refs itself, or a $ref that appears under its own target.
  const components = doc.components?.schemas ?? doc.definitions ?? {};
  for (const [name, schema] of Object.entries(components)) {
    const needle = `#/components/schemas/${name}`;
    const alt = `#/definitions/${name}`;
    let hit = false;
    walk(schema, (node) => {
      if (node.$ref === needle || node.$ref === alt) hit = true;
    });
    if (hit) flags.recursive_ref = true;
  }
  return flags;
}

const rows = [];
for (const id of DECLARE.ids) {
  const entry = INDEX.find((row) => row.id === id);
  const local = entry ? resolveLocal(entry) : undefined;
  if (!local) {
    rows.push({ id, ops: opsOf[id] ?? 0, error: "no local spec" });
    continue;
  }
  const text = readFileSync(local, "utf8");
  let doc;
  try {
    doc = /\.json$/i.test(local) ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    rows.push({ id, ops: opsOf[id] ?? 0, error: String(error) });
    continue;
  }
  rows.push({ id, ops: opsOf[id] ?? 0, path: local.replace(`${ROOT}/`, ""), ...inventory(doc) });
}

writeFileSync(join(ROOT, "experiments/scale/features.json"), `${JSON.stringify({ rows }, null, 2)}\n`);
const axes = [
  "oneof_anyof_response",
  "allof_depth_gt2",
  "multi_security",
  "multipart_form",
  "webhooks_callbacks",
  "recursive_ref",
  "vendor_extension_semantics",
  "status_varies",
  "param_style",
];
for (const axis of axes) {
  const n = rows.filter((row) => row[axis]).length;
  process.stdout.write(`${axis} ${n}/${rows.length}\n`);
}
