/**
 * The endpoint table OpenAPI Generator and Swagger Codegen write into a README (or docs/README.md), and the
 * "API version" line above it. Read on 2026-11-18 in ory/sdk clients/client/python/README.md:115:
 *   Class | Method | HTTP request | Description
 *   *ApiKeysApi* | [**admin_batch_create_imported_api_keys**](docs/ApiKeysApi.md#...) | **POST** /v2alpha1/admin/importedApiKeys:batchCreate | ...
 */
import type { RepoView } from "../../org/repo-view.js";
import { baseName, inForeignDir, readCapped, type Manifest, type ManifestOperation, type ManifestReader } from "./types.js";

const MAX_BYTES = 2 * 1024 * 1024;
const README = /^readme\.(md|markdown)$/i;
const ROW = /^\s*\|?\s*\*?([A-Za-z0-9_]+)\*?\s*\|\s*\[\*\*([^*\]]+)\*\*\]\([^)]*\)\s*\|\s*\*\*([A-Za-z]+)\*\*\s+(\S+)\s*\|/;
const API_VERSION_LINE = /^\s*[-*]\s*API version:\s*(\S+)\s*$/i;

export const readmeTableReader: ManifestReader = {
  kind: "readme-table",
  applies(_generator, entries) {
    return entries
      .filter((entry) => entry.type === "blob" && README.test(baseName(entry.path)) && !inForeignDir(entry.path))
      .filter((entry) => !entry.path.includes("/") || /^docs\/readme\.md$/i.test(entry.path) || entry.path.split("/").length <= 3)
      .sort((a, b) => a.path.split("/").length - b.path.split("/").length || (a.path < b.path ? -1 : 1))
      .map((entry) => entry.path);
  },
  async read(view: RepoView, path: string): Promise<Manifest | undefined> {
    const text = await readCapped(view, path, MAX_BYTES);
    if (text === undefined) return undefined;
    const lines = text.split(/\r?\n/);
    const operations: ManifestOperation[] = [];
    let specVersion: { value: string; line: number } | undefined;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]!;
      const version = API_VERSION_LINE.exec(line);
      if (version && !specVersion) specVersion = { value: version[1]!, line: i + 1 };
      const row = ROW.exec(line);
      if (row) operations.push({ verb: row[3]!.toUpperCase(), path: row[4]!, operationId: `${row[1]}.${row[2]}`, line: i + 1 });
    }
    if (!operations.length) return undefined;
    const at: Record<string, number> = { operations: operations[0]!.line! };
    if (specVersion) at.specVersion = specVersion.line;
    return { kind: "readme-table", file: path, link: view.link(path), operations, ...(specVersion ? { specVersion: specVersion.value } : {}), at };
  },
};
