// A SpecView as plain data and back: what a read worker is sent instead of the spec files, which it would
// otherwise parse again for every source (a fleet of N SDKs against the 8 MB Stripe spec parsed it 2 + 2N
// times). Its own module so isolate.ts, on the main thread, pulls in no spec parser.
import { compileRoutes, matchRoute } from "../match/route.js";
import type { SpecView } from "./spec-view.js";

/** A SpecView with no route table and no function: structured-clone safe. */
export type SpecViewData = Omit<SpecView, "table" | "match">;

export function specViewData(view: SpecView): SpecViewData {
  return { title: view.title, files: [...view.files], ...(view.baseUrl !== undefined ? { baseUrl: view.baseUrl } : {}), basePaths: [...view.basePaths], operations: view.operations, omitted: view.omitted };
}

/** The view from its data: the route table is compiled again, nothing is parsed. */
export function specViewFromData(data: SpecViewData): SpecView {
  const table = compileRoutes(
    data.operations.map((operation) => ({ method: operation.method, path: operation.matchPath, value: operation })),
    { basePaths: data.basePaths },
  );
  return { ...data, table, match: (method: string, rawPath: string) => matchRoute(table, method, requestPath(rawPath)) };
}

/** The request path of a full URL, or the text itself. */
function requestPath(raw: string): string {
  const authority = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i.exec(raw)?.[0];
  if (!authority) return raw;
  const rest = raw.slice(authority.length);
  return rest.startsWith("/") ? rest : `/${rest}`;
}
