/**
 * Fern's reference.md and .fern/metadata.json. reference.md lists every method of the SDK in one of two forms,
 * both read on 2026-11-18:
 *   elevenlabs-ruby reference.md:5    ### `elevenlabs.history.list`   then, two lines down, `GET /v1/history`
 *   elevenlabs-python reference.md:3  <details><summary><code>client.history.<a href="...">list</a>(...)
 * The first form names the route; the second names only the method. Each method is one operation whose
 * operationId is the method path without the client variable ("history.list"). A method whose route the file
 * does not state has verb and path "" (the facts stage then compares by method, never by route).
 * .fern/metadata.json gives the generator version; it is read here only when detectGenerator did not read it.
 */
import type { RepoView } from "../../org/repo-view.js";
import { recordOf, stringOf } from "../../org/types.js";
import { baseName, inForeignDir, lineAt, readCapped, versionKnown, type Manifest, type ManifestOperation, type ManifestReader } from "./types.js";

const MAX_BYTES = 4 * 1024 * 1024;
const HEADING = /^#{2,4}\s+`([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)`\s*$/;
const SUMMARY = /<summary>\s*<code>\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.\s*(?:<a\b[^>]*>)?([A-Za-z_$][\w$]*)/;
const ROUTE = /^\s*`([A-Z]+)\s+(\/[^`\s]*)`\s*$/;

/** "client.history.list" -> "history.list". */
function withoutClient(method: string): string {
  return method.includes(".") ? method.slice(method.indexOf(".") + 1) : method;
}

function readReference(text: string): ManifestOperation[] {
  const operations: ManifestOperation[] = [];
  const lines = text.split(/\r?\n/);
  let open: ManifestOperation | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const heading = HEADING.exec(line);
    const summary = heading ? null : SUMMARY.exec(line);
    if (heading || summary) {
      const method = heading ? heading[1]! : `${summary![1]}.${summary![2]}`;
      open = { verb: "", path: "", operationId: withoutClient(method), line: i + 1 };
      operations.push(open);
      continue;
    }
    const route = open && !open.verb ? ROUTE.exec(line) : null;
    if (route && open) {
      open.verb = route[1]!;
      open.path = route[2]!;
    }
  }
  return operations;
}

export const fernReferenceReader: ManifestReader = {
  kind: "fern-reference",
  applies(generator, entries) {
    const metadata = !versionKnown(generator, "fern");
    return entries
      .filter((entry) => entry.type === "blob" && !inForeignDir(entry.path) && entry.path.split("/").length <= 3)
      .filter((entry) => baseName(entry.path) === "reference.md" || (metadata && /(^|\/)\.fern\/metadata\.json$/.test(entry.path)))
      .sort((a, b) => Number(baseName(b.path) === "reference.md") - Number(baseName(a.path) === "reference.md") || (a.path < b.path ? -1 : 1))
      .map((entry) => entry.path);
  },
  async read(view: RepoView, path: string): Promise<Manifest | undefined> {
    const text = await readCapped(view, path, MAX_BYTES);
    if (text === undefined) return undefined;
    if (baseName(path) === "metadata.json") {
      let body: Record<string, unknown>;
      try {
        body = recordOf(JSON.parse(text));
      } catch {
        throw new Error(`${path} is not valid JSON`);
      }
      const version = stringOf(body.generatorVersion);
      if (!version) return undefined;
      const at = text.indexOf('"generatorVersion"');
      return { kind: "fern-reference", file: path, link: view.link(path), generatorVersion: version, at: at === -1 ? {} : { generatorVersion: lineAt(text, at) } };
    }
    const operations = readReference(text);
    if (!operations.length) return undefined;
    // No endpointCount: the file lists its operations, and a count is only for files that list none.
    return { kind: "fern-reference", file: path, link: view.link(path), operations, at: { operations: operations[0]!.line! } };
  },
};
