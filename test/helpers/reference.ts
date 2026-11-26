// The reference server is the stand-in: its seeded ids follow each id's own schema and are not
// predictable names, so a test reads them from the list answer the way a caller would.
import type { ServeHandle } from "../../src/serve.js";

function rowsOf(body: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(body)) return body.filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null);
  if (typeof body !== "object" || body === null) return [];
  for (const value of Object.values(body)) if (Array.isArray(value)) return rowsOf(value);
  return [];
}

/** The rows the server lists at `path` (the first page), with the server's own token as a bearer token unless `headers` says otherwise. */
export async function seededRows(server: Pick<ServeHandle, "url" | "token">, path: string, headers: Record<string, string> = { authorization: `Bearer ${server.token}` }): Promise<Array<Record<string, unknown>>> {
  const response = await fetch(`${server.url}${path}`, { headers });
  if (!response.ok) throw new Error(`GET ${path} answered ${response.status}: ${await response.text()}`);
  return rowsOf(await response.json());
}

/** The `id` of every row the server lists at `path`, as text, in list order. */
export async function seededIds(server: Pick<ServeHandle, "url" | "token">, path: string, headers?: Record<string, string>, field = "id"): Promise<string[]> {
  const ids = (await seededRows(server, path, headers)).map((row) => String(row[field]));
  if (ids.length === 0) throw new Error(`GET ${path} lists no row`);
  return ids;
}
