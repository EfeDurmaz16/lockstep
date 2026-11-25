// Frozen copy of src/overlay.ts at 6f9db3e6. Test only; deleted by PR 10 with toLegacyIr.
import { HTTP_METHODS, type Omission } from "../../../src/ir.js";

export type Json = Record<string, unknown>;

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

export function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function rewriteRef(ref: string, refs: Record<string, string>): string {
  const prefixes = Object.keys(refs).sort((a, b) => b.length - a.length);
  for (const prefix of prefixes) {
    if (!ref.startsWith(prefix)) continue;
    const rest = ref.slice(prefix.length).replace(/^\/+/, "");
    const base = refs[prefix] ?? "";
    return `${base.replace(/\/+$/, "")}/${rest}`;
  }
  return ref;
}

function rewriteRefs(node: unknown, refs: Record<string, string>): unknown {
  if (Array.isArray(node)) return node.map((item) => rewriteRefs(item, refs));
  if (!isRecord(node)) return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string") {
      out[key] = rewriteRef(value, refs);
    } else {
      out[key] = rewriteRefs(value, refs);
    }
  }
  return out;
}

function applyServers(doc: Json, servers: string[]): void {
  doc.servers = servers.map((url) => ({ url }));
  if (servers[0]) {
    try {
      const parsed = new URL(servers[0]);
      doc.host = parsed.host;
      doc.schemes = [parsed.protocol.replace(":", "")];
      doc.basePath = parsed.pathname === "/" ? "" : parsed.pathname;
    } catch {
      /* keep relative server URLs as OpenAPI 3 servers only */
    }
  }
}

function applyAuth(doc: Json, auth: OverlayAuth): void {
  if (auth.kind === "none") {
    doc.security = [];
    if (isRecord(doc.components)) delete doc.components.securitySchemes;
    delete doc.securityDefinitions;
    return;
  }
  const schemes: Json = {};
  if (auth.kind === "bearer") {
    schemes.OverlayAuth = { type: "http", scheme: auth.scheme ?? "bearer" };
  } else if (auth.kind === "basic") {
    schemes.OverlayAuth = { type: "http", scheme: "basic" };
  } else {
    schemes.OverlayAuth = {
      type: "apiKey",
      in: auth.in ?? "header",
      name: auth.name ?? "X-API-Key",
    };
  }
  const components = isRecord(doc.components) ? doc.components : {};
  components.securitySchemes = schemes;
  doc.components = components;
  doc.security = [{ OverlayAuth: [] }];
  doc.securityDefinitions = schemes;
}

function applyOperationIds(doc: Json, ids: Record<string, string>): void {
  const paths = isRecord(doc.paths) ? doc.paths : {};
  for (const [path, raw] of Object.entries(paths)) {
    if (!isRecord(raw)) continue;
    for (const method of HTTP_METHODS) {
      const op = raw[method];
      if (!isRecord(op)) continue;
      const key = `${method.toUpperCase()} ${path}`;
      if (ids[key]) op.operationId = ids[key];
    }
  }
}

export function applyOverlay(doc: Json, overlay: SpecOverlay): Json {
  let next = overlay.refs && Object.keys(overlay.refs).length ? (rewriteRefs(doc, overlay.refs) as Json) : { ...doc };
  if (!isRecord(next)) next = { ...doc };
  if (overlay.servers?.length) applyServers(next, overlay.servers);
  if (overlay.auth) applyAuth(next, overlay.auth);
  if (overlay.operationIds) applyOperationIds(next, overlay.operationIds);
  return next;
}

export function applyOverlayOperationIds(doc: Json, overlay: SpecOverlay): Json {
  if (overlay.operationIds) applyOperationIds(doc, overlay.operationIds);
  return doc;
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
