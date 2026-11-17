import type { Change } from "../impact.js";
import { sha256Hex } from "./kit.js";

/**
 * What a hand-written SDK still has to do, carried from one sync run to the
 * next inside the issue itself.
 *
 * A spec diff covers one push. The SDK's work outlives it: a field that became
 * required last week is still unhandled this week, when the diff is empty. So
 * each item the SDK must act on is kept in a hidden marker in the issue body
 * and merged with the next run's diff. An item leaves only when the scan shows
 * it handled, or a human ticks its checkbox in the issue.
 */

export type ItemKind = "changed" | "removed";

/** The parts of a Change worth keeping. Field order is fixed so the marker is byte-stable. */
export interface StoredChange {
  id: string;
  kind: Change["kind"];
  category: Change["category"];
  operationId?: string;
  path: string;
  before?: unknown;
  after?: unknown;
}

export interface OpenItem {
  /** Stable across runs: kind, operation and what changed. Not the change id, which is an ordinal of one diff. */
  key: string;
  kind: ItemKind;
  operationId: string;
  method: string;
  path: string;
  change: StoredChange;
}

export interface IssueState {
  items: OpenItem[];
}

export function storedChange(change: Change | StoredChange): StoredChange {
  return {
    id: change.id,
    kind: change.kind,
    category: change.category,
    ...(change.operationId !== undefined ? { operationId: change.operationId } : {}),
    path: change.path,
    ...(change.before !== undefined ? { before: change.before } : {}),
    ...(change.after !== undefined ? { after: change.after } : {}),
  };
}

export function itemKey(kind: ItemKind, operationId: string, change: Change | StoredChange): string {
  return sha256Hex(JSON.stringify([kind, operationId, change.category, change.path, change.before ?? null, change.after ?? null])).slice(0, 12);
}

export function openItem(kind: ItemKind, operationId: string, method: string, path: string, change: Change | StoredChange): OpenItem {
  return { key: itemKey(kind, operationId, change), kind, operationId, method, path, change: storedChange(change) };
}

const STATE = /<!-- lockstep:state ([A-Za-z0-9_-]+) -->/;
const ITEM = /^\s*[-*] \[([ xX])\] .*<!-- lockstep:item ([0-9a-f]{12}) -->\s*$/;

/**
 * The hidden line that carries the state. Base64url, so nothing a spec puts in
 * an enum value or a path can close the HTML comment or render as Markdown.
 */
export function stateMarker(state: IssueState): string {
  const items = [...state.items].sort((a, b) => a.key.localeCompare(b.key));
  return `<!-- lockstep:state ${Buffer.from(JSON.stringify({ v: 1, items }), "utf8").toString("base64url")} -->`;
}

function isItem(value: unknown): value is OpenItem {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  const change = row.change as Record<string, unknown> | undefined;
  return typeof row.key === "string" && /^[0-9a-f]{12}$/.test(row.key)
    && (row.kind === "changed" || row.kind === "removed")
    && typeof row.operationId === "string" && typeof row.method === "string" && typeof row.path === "string"
    && !!change && typeof change.id === "string" && typeof change.category === "string" && typeof change.path === "string" && typeof change.kind === "string";
}

/** The state an earlier run left in an issue body. Undefined when there is none or it does not parse. */
export function readState(body: string | null | undefined): IssueState | undefined {
  const raw = STATE.exec(body ?? "")?.[1];
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { v?: unknown; items?: unknown };
    if (parsed.v !== 1 || !Array.isArray(parsed.items)) return undefined;
    return { items: parsed.items.filter(isItem).map((item) => ({ ...item, change: storedChange(item.change as StoredChange) })) };
  } catch {
    return undefined;
  }
}

/** Keys of the items a human ticked off in the issue. */
export function tickedKeys(body: string | null | undefined): Set<string> {
  const keys = new Set<string>();
  for (const line of (body ?? "").split(/\r?\n/)) {
    const match = ITEM.exec(line);
    if (match?.[2] && match[1] !== " ") keys.add(match[2]);
  }
  return keys;
}

/** The hidden tail of one checkbox line, so a tick can be traced back to its item. */
export function itemTag(key: string): string {
  return `<!-- lockstep:item ${key} -->`;
}
