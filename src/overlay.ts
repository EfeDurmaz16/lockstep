import type { Omission } from "./ir.js";
import { isRecord } from "./source/json.js";

/** Moved to src/source/bundle.ts with the rest of what the loader does to a document. Re-exported until raw-oracle.ts imports it from there. */
export { applyOverlay, applyOverlayOperationIds, rewriteRef } from "./source/bundle.js";

export interface OverlayAuth {
  kind: "none" | "bearer" | "basic" | "apiKey";
  in?: "header" | "query" | "cookie";
  name?: string;
  scheme?: string;
}

export interface SpecOverlay {
  auth?: OverlayAuth;
  servers?: string[];
  operationIds?: Record<string, string>;
  refs?: Record<string, string>;
  /**
   * Omissions the project accepts, named as "METHOD /path". A waived omission
   * lets the claims run and is named as waived in the report. An omission the
   * overlay does not name still refuses check, audit, and trust. diff never
   * refuses; it names every omission either way.
   */
  waiveOmissions?: string[];
}

/** The "METHOD /path" identity of an omission, matching a waiveOmissions entry. */
export function omissionKey(row: Omission): string {
  return `${row.method ? `${row.method.toUpperCase()} ` : ""}${row.path}`;
}

/** "post /jobs", "POST /jobs", and "/jobs" all name what omissionKey names. */
function normalizeWaiver(entry: string): string {
  const [head = "", ...rest] = entry.trim().split(/\s+/);
  return rest.length ? `${head.toUpperCase()} ${rest.join(" ")}` : head;
}

export function splitWaivedOmissions(
  omitted: Omission[] | undefined,
  waive: string[] | undefined,
): { waived: Omission[]; refused: Omission[] } {
  const keys = new Set((waive ?? []).map(normalizeWaiver));
  const waived: Omission[] = [];
  const refused: Omission[] = [];
  for (const row of omitted ?? []) {
    (keys.has(omissionKey(row)) ? waived : refused).push(row);
  }
  return { waived, refused };
}

const AUTH_KINDS = ["none", "bearer", "basic", "apiKey"] as const;

function isAuthKind(value: string): value is OverlayAuth["kind"] {
  return (AUTH_KINDS as readonly string[]).includes(value);
}

export function overlayFromUnknown(raw: unknown): SpecOverlay | undefined {
  if (!isRecord(raw)) return undefined;
  const overlay: SpecOverlay = {};
  if (isRecord(raw.auth) && typeof raw.auth.kind === "string" && isAuthKind(raw.auth.kind)) {
    overlay.auth = {
      kind: raw.auth.kind,
      in: raw.auth.in === "query" || raw.auth.in === "cookie" ? raw.auth.in : raw.auth.in === "header" ? "header" : undefined,
      name: typeof raw.auth.name === "string" ? raw.auth.name : undefined,
      scheme: typeof raw.auth.scheme === "string" ? raw.auth.scheme : undefined,
    };
  } else if (typeof raw.auth === "string" && isAuthKind(raw.auth)) {
    overlay.auth = { kind: raw.auth };
  }
  if (Array.isArray(raw.servers)) {
    overlay.servers = raw.servers.filter((item): item is string => typeof item === "string");
  }
  if (isRecord(raw.operationIds)) {
    overlay.operationIds = Object.fromEntries(
      Object.entries(raw.operationIds).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  }
  if (isRecord(raw.refs)) {
    overlay.refs = Object.fromEntries(
      Object.entries(raw.refs).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
  }
  if (Array.isArray(raw.waiveOmissions)) {
    overlay.waiveOmissions = raw.waiveOmissions.filter((item): item is string => typeof item === "string");
  }
  if (!overlay.auth && !overlay.servers && !overlay.operationIds && !overlay.refs && !overlay.waiveOmissions) {
    return undefined;
  }
  return overlay;
}
