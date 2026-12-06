// Requests to another host whose path came out of PR 4's read without the host (design 4.7, fix-review). The
// evaluator keeps "/integrations" for `${sdkBaseUrl}/integrations` when sdkBaseUrl is a constant that names
// another service (netlify-mcp: https://api.netlifysdk.com), so the host check on joined URLs cannot see it. The
// default-host scan already found that constant: its name, read from the literal's own line, is matched against
// the lines of the request's sink and via steps. A request built on such a name goes to that host, not the API.
// TODO(core change request, PR 4): carry the resolved host on RequestFact and delete this file.
import { readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { RequestFact } from "../read/model.js";
import type { SurfaceInventory } from "./types.js";

/** `const sdkBaseUrl = "https://..."`, `baseURL: "https://..."`, `BASE = os.getenv("X", "https://...")`. */
const ASSIGNED_NAME = /([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>[\]|. ]+)?\s*[:=](?!=)/;

export interface ForeignBases {
  /** Base URL names whose host is not an API host, with that host. */
  names: Map<string, string>;
  /** Source lines by file, read once. */
  lines: (file: string) => readonly string[];
}

export function foreignBases(inventory: SurfaceInventory, apiHosts: ReadonlySet<string>, root: string | undefined): ForeignBases {
  const cache = new Map<string, readonly string[]>();
  const lines = (file: string): readonly string[] => {
    let got = cache.get(file);
    if (!got) {
      try {
        got = readFileSync(isAbsolute(file) || !root ? file : join(root, file), "utf8").split("\n");
      } catch {
        got = [];
      }
      cache.set(file, got);
    }
    return got;
  };
  const names = new Map<string, string>();
  if (!root || !apiHosts.size) return { names, lines };
  for (const host of inventory.defaultHosts) {
    if (apiHosts.has(host.host)) continue;
    const text = lines(host.at.file)[host.at.line - 1] ?? "";
    const before = text.slice(0, Math.max(0, text.indexOf(host.url)));
    const name = ASSIGNED_NAME.exec(before)?.[1];
    if (name && !/^(const|let|var|export|readonly|public|private|static|final)$/.test(name)) names.set(name, host.host);
  }
  return { names, lines };
}

/** The other host a request is built on, when its sink or via lines interpolate or concatenate a foreign base name. */
export function foreignHostOf(fact: RequestFact, bases: ForeignBases): string | undefined {
  if (!bases.names.size) return undefined;
  const at = [fact.site, ...fact.via.map((step) => step.at)];
  for (const ref of at) {
    const text = bases.lines(ref.file)[ref.line - 1] ?? "";
    for (const [name, host] of bases.names) {
      const escaped = name.replace(/[$]/g, "\\$");
      if (new RegExp(`\\$\\{\\s*(?:this\\.)?${escaped}\\s*\\}|(?:^|[^\\w$.])(?:this\\.)?${escaped}\\s*\\+`).test(text)) return host;
    }
  }
  return undefined;
}
