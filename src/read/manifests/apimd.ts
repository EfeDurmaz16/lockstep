/**
 * api.md (Stainless and Castiron): one line per method, the route in the code title. Read on 2026-11-18 in
 * openai/openai-python api.md:59:
 *   - <code title="post /completions">client.completions.<a href="...">create</a>(...) -> ...</code>
 */
import type { RepoView } from "../../org/repo-view.js";
import { baseName, inForeignDir, readCapped, type Manifest, type ManifestOperation, type ManifestReader } from "./types.js";

const MAX_BYTES = 4 * 1024 * 1024;
const ROUTE_LINE = /<code\s+title="([A-Za-z]+)\s+([^"\s]+)"\s*>([^<(]*)(?:<a\b[^>]*>([^<]+)<\/a>)?/;

export const apimdReader: ManifestReader = {
  kind: "apimd",
  applies(_generator, entries) {
    return entries
      .filter((entry) => entry.type === "blob" && baseName(entry.path) === "api.md" && entry.path.split("/").length <= 3 && !inForeignDir(entry.path))
      .map((entry) => entry.path);
  },
  async read(view: RepoView, path: string): Promise<Manifest | undefined> {
    const text = await readCapped(view, path, MAX_BYTES);
    if (text === undefined) return undefined;
    const operations: ManifestOperation[] = [];
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const match = ROUTE_LINE.exec(lines[i]!);
      if (!match) continue;
      // "client.completions.create" -> "completions.create": the client variable is not part of the method.
      const method = `${match[3] ?? ""}${match[4] ?? ""}`.replace(/\s+/g, "").replace(/^[A-Za-z_]\w*\./, "");
      operations.push({ verb: match[1]!.toUpperCase(), path: match[2]!, ...(method ? { operationId: method } : {}), line: i + 1 });
    }
    if (!operations.length) return undefined;
    return { kind: "apimd", file: path, link: view.link(path), operations, at: { operations: operations[0]!.line! } };
  },
};
