/**
 * CHANGELOG.md and MIGRATION.md from the spec diff between two versions. The diff
 * is `diffIr`, the same classification `lockstep diff` prints; this module only
 * names each change the way an SDK user reads it (`orders.create`, a request
 * field, a response field) and shows the code that has to change.
 */
import type { ApiIR } from "./ir.js";
import type { Change, ImpactReport } from "./impact.js";
import type { DocCall } from "./doc-calls.js";

export type SemverBump = "major" | "minor" | "patch";

/** How one side of the diff names and calls an operation. Supplied by the generator. */
export interface ChangeSide {
  readonly api: ApiIR;
  readonly version: string;
  /** `orders.create` for an operation reference, when this side models it. */
  readonly nameOf: (ref: string) => string | undefined;
  /** The documented call for an operation reference on this side. */
  readonly callOf: (ref: string) => DocCall | undefined;
}

export interface ReleaseNotesInput {
  readonly before: ChangeSide;
  readonly after: ChangeSide;
  readonly report: ImpactReport;
}

export function semverBump(report: ImpactReport): SemverBump {
  if (report.changes.some((change) => change.kind === "breaking")) return "major";
  if (report.changes.some((change) => change.category === "added-operation" || change.category === "field-added" || change.category === "enum-added" || change.category === "deprecated")) return "minor";
  return "patch";
}

function parseSemver(version: string): [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

/** The smallest version that honors the bump, from the previous one. */
export function nextVersion(previous: string, bump: SemverBump): string | undefined {
  const parsed = parseSemver(previous);
  if (!parsed) return undefined;
  const [major, minor, patch] = parsed;
  // Before 1.0.0 a breaking change bumps the minor, as npm and Cargo read 0.x ranges.
  if (bump === "major") return major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

function versionAtLeast(version: string, floor: string): boolean {
  const a = parseSemver(version);
  const b = parseSemver(floor);
  if (!a || !b) return false;
  for (let index = 0; index < 3; index += 1) {
    if (a[index]! !== b[index]!) return a[index]! > b[index]!;
  }
  return true;
}

function code(text: string): string {
  return `\`${text}\``;
}

interface Located {
  readonly op?: string;
  readonly field?: string;
  readonly where: "request" | "response" | "schema" | "operation";
}

function locate(change: Change, input: ReleaseNotesInput): Located {
  const name = change.operationId ? input.after.nameOf(change.operationId) ?? input.before.nameOf(change.operationId) : undefined;
  const opMatch = /^op\.([^.]+)\.(body|success)(?:\.(.+))?$/.exec(change.path);
  if (opMatch) {
    return { ...(name ? { op: name } : {}), ...(opMatch[3] ? { field: opMatch[3] } : {}), where: opMatch[2] === "body" ? "request" : "response" };
  }
  const schemaMatch = /^schema\.(.+)$/.exec(change.path);
  if (schemaMatch) return { ...(name ? { op: name } : {}), field: schemaMatch[1]!, where: "schema" };
  return { ...(name ? { op: name } : {}), where: "operation" };
}

function subject(located: Located): string {
  const field = located.field ? code(located.field.replace(/\[\]/g, "[]")) : "the payload";
  if (located.where === "request") return `request field ${field}${located.op ? ` of ${code(located.op)}` : ""}`;
  if (located.where === "response") return `response field ${field}${located.op ? ` of ${code(located.op)}` : ""}`;
  return `${field}${located.op ? ` (used by ${code(located.op)})` : ""}`;
}

/** One changelog line, in SDK terms. */
export function describeChange(change: Change, input: ReleaseNotesInput): string {
  const located = locate(change, input);
  const op = located.op ? code(located.op) : code(String(change.operationId ?? change.path));
  switch (change.category) {
    case "removed-operation":
      return `${op} (${code(change.path)}) was removed.`;
    case "added-operation":
      return `New ${op} (${code(change.path)}).`;
    case "path-change":
      return `${op} moved from ${code(String(change.before))} to ${code(String(change.after))}.`;
    case "method-change":
      return `${op} changed method from ${String(change.before).toUpperCase()} to ${String(change.after).toUpperCase()}.`;
    case "status-change":
      return `${op} now answers ${String(change.after)} instead of ${String(change.before)}.`;
    case "deprecated":
      return `${op} is deprecated.`;
    case "auth-change":
      return `Authentication changed from ${String(change.before)} to ${String(change.after)}.`;
    case "nullable":
      return change.after ? `${subject(located)} can now be null.` : `${subject(located)} is no longer nullable.`;
    case "type-change":
      return `${subject(located)} changed type from ${String(change.before)} to ${String(change.after)}.`;
    case "required-added":
      return `${subject(located)} is now required.`;
    case "required-removed":
      return `${subject(located)} is now optional.`;
    case "enum-removed":
      return `${subject(located)} no longer allows ${code(JSON.stringify(change.before))}.`;
    case "enum-added":
      return `${subject(located)} allows ${code(JSON.stringify(change.after))}.`;
    case "field-removed":
      return `${subject(located)} was removed.`;
    case "field-added":
      return `${subject(located)} was added.`;
    case "error-status-removed":
      return `${op} no longer declares a ${String(change.before)} error.`;
    case "error-status-added":
      return `${op} can return ${String(change.after)}.`;
    case "omitted-removed":
      return `Unsupported operation ${code(change.path)} is gone from the spec.`;
    case "omitted-changed":
      return `Unsupported operation ${code(change.path)} changed: ${String(change.after ?? "")}.`;
  }
  return `${change.category} at ${code(change.path)}.`;
}

function section(heading: string, changes: Change[], input: ReleaseNotesInput): string[] {
  if (!changes.length) return [];
  return [`### ${heading}`, "", ...changes.map((change) => `- ${describeChange(change, input)}`), ""];
}

/**
 * The version an entry is headed with. The kit's version when it moves past the
 * previous one far enough for these changes; otherwise `Unreleased`, because an
 * entry headed with the version it is compared against says nothing.
 */
export function entryVersion(input: ReleaseNotesInput): string {
  const floor = nextVersion(input.before.version, semverBump(input.report));
  const ahead = floor ? versionAtLeast(input.after.version, floor) : input.after.version !== input.before.version;
  return ahead ? input.after.version : "Unreleased";
}

/** One release entry. Group order: breaking, deprecations, additions, other changes. */
export function renderChangelogEntry(input: ReleaseNotesInput): string {
  const bump = semverBump(input.report);
  const changes = input.report.changes;
  const breaking = changes.filter((change) => change.kind === "breaking");
  const deprecated = changes.filter((change) => change.category === "deprecated");
  const added = changes.filter((change) => change.kind === "safe" && change.category !== "error-status-added");
  const other = changes.filter((change) => !breaking.includes(change) && !deprecated.includes(change) && !added.includes(change));
  const floor = nextVersion(input.before.version, bump);
  const lines = [
    `## [${entryVersion(input)}]`,
    "",
    `Compared with ${input.before.version}, built from ${input.after.api.name} ${input.before.api.version} to ${input.after.api.version}. ${input.report.breaking} breaking, ${input.report.warning} to review, ${input.report.safe} additive.`,
    "",
  ];
  if (breaking.length) lines.push("This release breaks existing code. [`MIGRATION.md`](MIGRATION.md) shows what to change.", "");
  if (floor && !versionAtLeast(input.after.version, floor)) {
    lines.push(`Version check: these changes call for a ${bump} release, at least ${floor}. Set \`publish.version\` before releasing.`, "");
  }
  lines.push(
    ...section("Breaking changes", breaking, input),
    ...section("Deprecations", deprecated, input),
    ...section("Added", added, input),
    ...section("Changed", other, input),
  );
  if (!changes.length) lines.push("No change to the API surface.", "");
  return `${lines.join("\n").trimEnd()}\n`;
}

/** The first entry, when there is no previous version to compare with. */
export function renderInitialChangelogEntry(api: ApiIR, version: string): string {
  const operations = api.resources.flatMap((resource) => resource.operations).length;
  return `## [${version}]\n\nFirst release of the ${api.name} SDKs, built from ${api.name} ${api.version}: ${operations} operations across ${api.resources.length} resources.\n`;
}

/** Put `entry` on top of `history`, replacing an entry for the same version. */
export function mergeChangelog(entry: string, history?: string): string {
  const header = /^## \[([^\]]+)\]/m.exec(entry)?.[1];
  const body = (history ?? "").replace(/^# Changelog\s*/, "").trim();
  const kept = body
    ? body.split(/\n(?=## \[)/).filter((block) => /^## \[([^\]]+)\]/.exec(block)?.[1] !== header).join("\n").trim()
    : "";
  return `# Changelog\n\n${entry.trim()}\n${kept ? `\n${kept}\n` : ""}`;
}

function callPair(change: Change, input: ReleaseNotesInput): string[] {
  const ref = change.operationId;
  if (!ref) return [];
  const before = input.before.callOf(ref);
  const after = input.after.callOf(ref);
  const out: string[] = [];
  if (before && after && before.ts !== after.ts) {
    out.push("Before:", "", "```ts", `await ${before.ts};`, "```", "", "After:", "", "```ts", `await ${after.ts};`, "```", "");
    if (before.py && after.py && before.py !== after.py) {
      out.push("```python", "# before", before.py, "# after", after.py, "```", "");
    }
  } else if (before && !after) {
    out.push("Remove calls like this one. The spec offers no replacement:", "", "```ts", `await ${before.ts};`, "```", "");
  }
  return out;
}

function responseGuidance(change: Change, located: Located): string[] {
  const field = located.field?.split(".").at(-1)?.replace(/\[\]$/, "");
  if (!field || !/^[A-Za-z_$][\w$]*$/.test(field)) return [];
  if (change.category === "nullable" && change.after === true) {
    return [
      "Guard reads of the field before using its value:",
      "",
      "```ts",
      "// before",
      `const value = result.${field};`,
      "// after",
      `const value = result.${field} ?? undefined;`,
      `if (value === undefined) { /* handle a missing ${field} */ }`,
      "```",
      "",
    ];
  }
  if (change.category === "field-removed") {
    return [`Stop reading \`${field}\`. TypeScript now reports each read as an error, which lists every place to change.`, ""];
  }
  if (change.category === "type-change") {
    return [`Update code that reads or sends \`${field}\` as ${String(change.before)}; it is now ${String(change.after)}.`, ""];
  }
  if (change.category === "enum-removed") {
    return [`Stop sending or matching ${code(JSON.stringify(change.before))}. A \`switch\` over this field has a dead branch now.`, ""];
  }
  return [];
}

/** MIGRATION.md for the breaking changes in one release. Undefined when nothing breaks. */
export function renderMigrationGuide(input: ReleaseNotesInput): string | undefined {
  const breaking = input.report.changes.filter((change) => change.kind === "breaking");
  if (!breaking.length) return undefined;
  const sameVersion = input.before.version === input.after.version;
  const target = entryVersion(input);
  const lines = [
    sameVersion
      ? `# Migrating from ${input.before.api.name} ${input.before.api.version} to ${input.after.api.version}`
      : `# Migrating from ${input.before.version} to ${target === "Unreleased" ? "the next release" : target}`,
    "",
    `${breaking.length} change${breaking.length === 1 ? "" : "s"} in this release can break existing code. Each section names the change and shows the code to update. Examples assume a client from the README's Usage section.`,
    "",
  ];
  breaking.forEach((change, index) => {
    const located = locate(change, input);
    lines.push(`## ${index + 1}. ${describeChange(change, input).replace(/\.$/, "")}`, "");
    const pair = callPair(change, input);
    if (pair.length) lines.push(...pair);
    else lines.push(...responseGuidance(change, located));
    if (!pair.length && !responseGuidance(change, located).length) lines.push("No code pattern applies automatically. Search your code for the names above.", "");
  });
  return `${lines.join("\n").trimEnd()}\n`;
}
