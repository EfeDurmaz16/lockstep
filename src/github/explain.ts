import type { Change } from "../impact.js";

/**
 * One plain sentence per change, for people who did not write the spec diff.
 * The same sentence is used in the pull request comment, the fix pull request
 * body, the changelog entry and the issue on a hand-written SDK, so a reader
 * sees one description of a change everywhere.
 */

function value(raw: unknown): string {
  if (typeof raw === "string") return `\`${raw}\``;
  return `\`${JSON.stringify(raw)}\``;
}

/** `schema.Customer.email` reads as `Customer.email`; other paths are kept as written. */
export function subjectOf(change: Change): string {
  const schema = /^schema\.(.+)$/.exec(change.path)?.[1];
  if (schema) return schema;
  return change.path;
}

function fieldOf(change: Change): string {
  return subjectOf(change).split(".").slice(-1)[0]?.replace(/\[\]$/, "") ?? subjectOf(change);
}

export function explainChange(change: Change): string {
  const subject = `\`${subjectOf(change)}\``;
  const op = change.operationId ? `\`${change.operationId}\`` : "this operation";
  switch (change.category) {
    case "removed-operation":
      return `${subject} was removed. Any call to ${op} now fails.`;
    case "added-operation":
      return `${subject} is new (${op}). An SDK without it cannot call it.`;
    case "path-change":
      return `${op} moved from ${value(change.before)} to ${value(change.after)}. A client that still sends the old path gets a 404.`;
    case "method-change":
      return `${op} changed HTTP method from ${value(change.before)} to ${value(change.after)}.`;
    case "status-change":
      return `${op} now answers ${value(change.after)} on success instead of ${value(change.before)}. A client that checks the exact status rejects the new one.`;
    case "auth-change":
      return `Authentication changed from ${value(change.before)} to ${value(change.after)}. Clients must send credentials the new way.`;
    case "deprecated":
      return `${op} is now marked deprecated. It still works; callers should plan to move off it.`;
    case "nullable":
      return change.after === true
        ? `${subject} can now be null. Typed clients that read it as always present must handle null.`
        : `${subject} can no longer be null. Requests that send null for it are rejected.`;
    case "type-change":
      return `${subject} changed type from ${value(change.before)} to ${value(change.after)}. Typed clients must change the field's type.`;
    case "required-added":
      return `\`${fieldOf(change)}\` is now required in ${subject.replace(/\.[^.`]+`$/, "`")}. Requests without it are rejected.`;
    case "required-removed":
      return `\`${fieldOf(change)}\` is no longer required. Existing requests keep working.`;
    case "enum-removed":
      return `${subject} no longer accepts ${value(change.before)}. Requests that send it are rejected, and typed clients should drop it.`;
    case "enum-added":
      return `${subject} can now be ${value(change.after)}. A client with a closed enum fails to parse the new value.`;
    case "field-removed":
      return `${subject} was removed. Code that reads it gets nothing.`;
    case "field-added":
      return `${subject} is a new field. Typed clients need it added to read or send it.`;
    case "error-status-removed":
      return `${op} no longer declares error status ${value(change.before)}.`;
    case "error-status-added":
      return `${op} can now answer error status ${value(change.after)}. Clients should map it to an error.`;
    case "omitted-removed":
      return `${subject} was removed. Lockstep could not model it, so it was never in a generated SDK.`;
    case "omitted-changed":
      return `${subject} changed. Lockstep could not model it, so review it by hand.`;
    default:
      return `${subject} changed.`;
  }
}

/** Short label for a table cell: "now nullable", "required field added". */
export function labelOf(change: Change): string {
  switch (change.category) {
    case "removed-operation": return "operation removed";
    case "added-operation": return "operation added";
    case "path-change": return "path changed";
    case "method-change": return "method changed";
    case "status-change": return "success status changed";
    case "auth-change": return "auth changed";
    case "deprecated": return "deprecated";
    case "nullable": return change.after === true ? "now nullable" : "no longer nullable";
    case "type-change": return "type changed";
    case "required-added": return "now required";
    case "required-removed": return "no longer required";
    case "enum-removed": return "enum value removed";
    case "enum-added": return "enum value added";
    case "field-removed": return "field removed";
    case "field-added": return "field added";
    case "error-status-removed": return "error status removed";
    case "error-status-added": return "error status added";
    case "omitted-removed": return "unmodeled operation removed";
    case "omitted-changed": return "unmodeled operation changed";
    default: return change.category;
  }
}
