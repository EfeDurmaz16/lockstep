#!/usr/bin/env node
// Generates src/change/wire/pin.ts and src/change/wire/model-table.ts from one oasdiff release:
// the release's checksum file (archive sha256 per platform) and the OpenAPI Changes Model file
// generated from the same oasdiff version (oasdiff/openapi-changes-model, `generated_from`).
// The two outputs come from one run, so the pin and the table cannot name different versions.
//
// Usage (public files, no token):
//   V=1.38.0
//   curl -sSL https://github.com/oasdiff/oasdiff/releases/download/v$V/checksums.txt -o checksums.txt
//   curl -sSL https://raw.githubusercontent.com/oasdiff/openapi-changes-model/<commit>/openapi-changes-model.yaml -o model.yaml
//   for a in darwin_all linux_amd64 linux_arm64; do curl -sSLO https://github.com/oasdiff/oasdiff/releases/download/v$V/oasdiff_${V}_$a.tar.gz; done
//   node scripts/oasdiff-model.mjs --version $V --checksums checksums.txt --model model.yaml --model-commit <commit> --archives .
//
// The script reads local files only. It refuses a model whose `generated_from` is not the version, and an
// archive whose sha256 is not the checksum file's. From each archive it pins the sha256 of the unpacked
// binary too, so the engine checks a cached binary against the pin, not against a record beside it.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Platform name in Lockstep to the asset's `<os>_<arch>` in the release. macOS ships one universal archive. */
export const PLATFORM_ASSETS = {
  "darwin-arm64": "darwin_all",
  "darwin-x64": "darwin_all",
  "linux-x64": "linux_amd64",
  "linux-arm64": "linux_arm64",
};

/**
 * The role of each `%s` hole in a message template, read from the words around it. Roles name what the
 * argument is, so the resolver knows which argument is a property path or a status and the grouper
 * knows which arguments are operation-specific. Checked in order; the first match wins.
 * `before` is the template text before the hole (back to the previous hole), `after` the text after it.
 */
const ROLE_RULES = [
  // Status codes.
  ["status", /(?:status|response status|the status|for status)\s*$/i, null],
  ["status", /with the\s*$/i, /^\s*status\b/i],
  ["status", /of response\s*$/i, null],
  // Parameters: "the %s request parameter %s", "%s request header's property %s".
  ["param-location", null, /^\s*request (?:parameter|header's property)\b/i],
  ["param-name", /request parameter\s*$/i, null],
  ["property", /request header's property\s*$/i, null],
  // Media types.
  ["media", /media type(?: parameter %s (?:was added to|was removed from|of))?\s*$/i, null],
  ["media", /(?:media type|to media type)\s*$/i, null],
  ["media", /(?:changed to|was changed to a more (?:general|specific) media type)\s*$/i, /for the response status/i],
  ["media-parameter", /media type parameter\s*$/i, null],
  ["media", /^\s*(?:was added to|was removed from|of)\s*$/i, null],
  // Headers.
  ["header", /response header\s*$/i, null],
  ["header", null, /^\s*response header(?:'s)?\b/i],
  // "the %s request property %s changed from": the second hole is the keyword that changed.
  ["keyword", /^\s*(?:request|response) property\s*$/i, /^\s*(?:changed|was widened|was narrowed)\b/i],
  ["value", /pattern property\s*$/i, null],
  // Properties written after the word, or as "the %s request/response property".
  ["keyword", /(?:response|request)'s property\s*$/i, null],
  ["keyword", /(?:response|request)'s body\s*$/i, null],
  ["keyword", /^the\s*$/i, /^\s*of property\b/i],
  ["keyword", /, the\s*$/i, /^\s*(?:of property|was changed|was widened|was narrowed)\b/i],
  ["keyword", /response header's\s*$/i, null],
  ["property", /property\s*$/i, null],
  ["property", /properties\s*$/i, null],
  ["property", null, /^\s*(?:request|response)(?: read-only| write-only| required| optional| deprecated)? (?:property|properties|response's property|request's property)\b/i],
  ["property", null, /^\s*(?:response|request)'s property\b/i],
  ["property", null, /^\s*property of\b/i],
  ["property", null, /^\s*(?:request|response) property\b/i],
  ["property", /the response schema\s*$/i, null],
  // Security.
  ["scope", /scope\s*$/i, null],
  ["scheme", /(?:security scheme|scheme security)\s*$/i, null],
  ["flow", /oauth\s*$/i, null],
  ["scheme", /(?:the component security scheme)\s*$/i, null],
  ["scheme", /only accepts\s*$/i, null],
  // Events, tags, ids, schemas.
  ["event", /webhook\s*$/i, null],
  ["tag", /tag\s*$/i, null],
  ["operation-id", /operation id\s*$/i, null],
  ["operation-id", /removed and replaced with\s*$/i, null],
  ["schema", /removed the schema\s*$/i, null],
  // Discriminators and mappings.
  ["mapping-key", /(?:for key|discriminator key)\s*$/i, null],
  ["mapping-key", null, /^\s*(?:discriminator )?mapping keys?\b/i],
  // Values.
  ["value", /(?:from|to|than|with|types|value|values|date|set to|unset from|increased to|decreased to|default value|enum value|added|removed|pattern|by adding|by removing|one of|,|or|least)\s*$/i, null],
  ["value", null, /^\s*(?:enum value|default value|const value)\b/i],
  ["value", /^(?:added|removed|added the new|removed the)\s*$/i, null],
  ["value", /^(?:the request body|the response body|the request property|the response property)?\s*$/i, /^\s*(?:const value|default value)/i],
  ["value", /(?:API path removed before the sunset date|API removed before the sunset date|sunset date|stability level|RFC3339:|days from now)\s*$/i, null],
  ["value", /(?:when|dependent schema|the pattern|pattern property)\s*$/i, null],
  ["value", null, /^\s*(?:was present|is present|were required|are required|to the|from the|discriminator|to)\b/i],
  ["value", /^\s*$/, null],
  ["value", /(?:updated|for):?\s*$/i, null],
  ["value", /:\s*$/, null],
];

export function holeRoles(message) {
  const parts = message.split(/%[sv]/);
  const roles = [];
  for (let i = 0; i < parts.length - 1; i += 1) {
    const before = parts[i];
    const after = parts[i + 1];
    let role = "unknown";
    for (const [name, b, a] of ROLE_RULES) {
      if (b && !b.test(before)) continue;
      if (a && !a.test(after)) continue;
      role = name;
      break;
    }
    roles.push(role);
  }
  return roles;
}

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1 || !process.argv[index + 1]) {
    process.stderr.write(`oasdiff-model: --${name} is required\n`);
    process.exit(2);
  }
  return process.argv[index + 1];
}

function checksumsOf(text, version) {
  const out = {};
  for (const [platform, asset] of Object.entries(PLATFORM_ASSETS)) {
    const file = `oasdiff_${version}_${asset}.tar.gz`;
    const line = text.split("\n").find((row) => row.trim().endsWith(`  ${file}`));
    if (!line) throw new Error(`checksum file has no line for ${file}`);
    const sha = line.trim().split(/\s+/)[0];
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error(`checksum for ${file} is not a sha256: ${sha}`);
    out[platform] = sha;
  }
  return out;
}

/** sha256 of the `oasdiff` binary inside each platform's archive, after checking the archive against the checksum file. */
function binariesOf(dir, version, checksums) {
  const out = {};
  for (const [platform, asset] of Object.entries(PLATFORM_ASSETS)) {
    const path = join(dir, `oasdiff_${version}_${asset}.tar.gz`);
    const archive = readFileSync(path);
    const got = createHash("sha256").update(archive).digest("hex");
    if (got !== checksums[platform]) throw new Error(`${path} has sha256 ${got}, not the checksum file's ${checksums[platform]}`);
    const binary = execFileSync("tar", ["-xzOf", path, "oasdiff"], { maxBuffer: 256 * 1024 * 1024 });
    out[platform] = createHash("sha256").update(binary).digest("hex");
  }
  return out;
}

const q = (value) => JSON.stringify(value);

function main() {
  const version = arg("version");
  const modelPath = arg("model");
  const modelCommit = arg("model-commit");
  const checksums = checksumsOf(readFileSync(arg("checksums"), "utf8"), version);
  const binaries = binariesOf(arg("archives"), version, checksums);
  const modelBytes = readFileSync(modelPath);
  const modelSha256 = createHash("sha256").update(modelBytes).digest("hex");
  const model = parseYaml(modelBytes.toString("utf8"));
  if (model.generated_from !== `oasdiff v${version}`) throw new Error(`model says generated_from ${q(model.generated_from)}, not oasdiff v${version}`);
  if (!/^[0-9a-f]{40}$/.test(modelCommit)) throw new Error(`--model-commit must be a 40 hex commit, got ${modelCommit}`);

  const rules = [...model.changes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const unknown = [];
  const lines = [];
  for (const change of rules) {
    const message = String(change.message ?? "");
    const argc = (message.match(/%[sv]/g) ?? []).length;
    const roles = holeRoles(message);
    if (roles.includes("unknown")) unknown.push(`${change.id}: ${message} -> ${roles.join(",")}`);
    const locations = [...new Set((change.claims ?? []).map((claim) => String(claim).split(":")[0]))];
    lines.push(
      `  [${q(change.id)}, ${q(change.level)}, ${q(change.direction)}, ${q(change.area)}, ${q(change.kind)}, ${q(change.effect)}, ${q(message)}, ${argc}, ${q(locations)}, ${q(roles)}],`,
    );
  }

  const table = `// GENERATED by scripts/oasdiff-model.mjs from the OpenAPI Changes Model of oasdiff v${version}
// (oasdiff/openapi-changes-model@${modelCommit}, sha256 ${modelSha256}). Never edit by hand:
// change the pin and run the script again.
import type { Direction, WireEffect, WireLevel } from "../model.js";

/** What a \`%s\` hole in a message names, read from the words around it when the table was generated. */
export type ArgRole =
  | "status" | "param-location" | "param-name" | "property" | "keyword" | "media" | "media-parameter" | "header"
  | "scope" | "scheme" | "flow" | "event" | "tag" | "operation-id" | "schema" | "mapping-key" | "value" | "unknown";

export interface ModelRule {
  id: string;
  level: WireLevel;
  direction: Direction;
  area: string;
  kind: string;
  effect: WireEffect;
  /** The message template with %s holes, as the model prints it. */
  message: string;
  argc: number;
  /** The model's claim locations, actions dropped. */
  locations: readonly string[];
  /** One role per hole, in order. */
  argRoles: readonly ArgRole[];
}

export const MODEL_VERSION = ${q(version)};
export const MODEL_SHA256 = ${q(modelSha256)};

type Row = [string, WireLevel, Direction, string, string, WireEffect, string, number, readonly string[], readonly ArgRole[]];

const ROWS: readonly Row[] = [
${lines.join("\n")}
];

export const MODEL_RULES: ReadonlyMap<string, ModelRule> = new Map(
  ROWS.map(([id, level, direction, area, kind, effect, message, argc, locations, argRoles]) => [
    id,
    Object.freeze({ id, level, direction, area, kind, effect, message, argc, locations, argRoles }),
  ]),
);
`;

  const pin = `// GENERATED by scripts/oasdiff-model.mjs from the oasdiff v${version} release checksum file and the
// model file of the same version. Never edit by hand: run the script with another version.

export type Platform = "darwin-arm64" | "darwin-x64" | "linux-x64" | "linux-arm64";

export interface OasdiffPin {
  /** One exact version; model-table.ts is generated from the same tag. */
  version: string;
  /** sha256 of the release archive per platform, copied from the release's checksum file. */
  archiveSha256: Readonly<Record<Platform, string>>;
  /** sha256 of the unpacked \`oasdiff\` binary per platform. A cached binary is checked against this on every start. */
  binarySha256: Readonly<Record<Platform, string>>;
  /** sha256 of the model file the table was generated from. */
  modelSha256: string;
  /** The openapi-changes-model commit whose model says \`generated_from: oasdiff v<version>\`. */
  modelCommit: string;
  /** Release asset URL, relative to the GitHub web root: {version} and {asset} are filled in. Redirects stay on GitHub asset hosts. */
  urlTemplate: string;
  /** The release asset's <os>_<arch> per platform (macOS ships one universal archive). */
  assets: Readonly<Record<Platform, string>>;
}

export const OASDIFF_PIN: OasdiffPin = Object.freeze({
  version: ${q(version)},
  archiveSha256: Object.freeze({
${Object.entries(checksums).map(([platform, sha]) => `    ${q(platform)}: ${q(sha)},`).join("\n")}
  }),
  binarySha256: Object.freeze({
${Object.entries(binaries).map(([platform, sha]) => `    ${q(platform)}: ${q(sha)},`).join("\n")}
  }),
  modelSha256: ${q(modelSha256)},
  modelCommit: ${q(modelCommit)},
  urlTemplate: "/oasdiff/oasdiff/releases/download/v{version}/oasdiff_{version}_{asset}.tar.gz",
  assets: Object.freeze({
${Object.entries(PLATFORM_ASSETS).map(([platform, asset]) => `    ${q(platform)}: ${q(asset)},`).join("\n")}
  }),
});
`;

  writeFileSync(join(root, "src/change/wire/model-table.ts"), table);
  writeFileSync(join(root, "src/change/wire/pin.ts"), pin);
  process.stdout.write(`oasdiff-model: ${rules.length} rules from oasdiff v${version}; ${unknown.length} rules with a hole whose role could not be told\n`);
  for (const row of unknown) process.stdout.write(`  ${row}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
