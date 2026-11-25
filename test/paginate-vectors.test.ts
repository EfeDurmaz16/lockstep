// The check engine's page oracle against the shared pagination vectors (design-pr6 section 10, cut C7).
// src/paginate.ts is not edited and does not call any runtime: the subject must not judge itself. Here it walks
// each GET iterate vector's own script on the recording server (real sockets), from the legacy view's Pagination of
// the fixture spec, and its items and page count are held against the vector's expectation. Where the two
// disagree today, the vector is listed below with the reason; a new disagreement, or a listed one that agrees
// now, fails the test.
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { legacyApi } from "../src/graph/legacy.js";
import type { Operation } from "../src/ir.js";
import { itemId, walkGetPages } from "../src/paginate.js";
import { loadVectors, vectorSpecPath } from "../src/vectors/load.js";
import { substituteSecond } from "../src/vectors/run.js";
import type { Vector } from "../src/vectors/types.js";
import { startRecordingServer, type RecordingServer } from "../src/wirekit/index.js";

const ROOT = join(import.meta.dirname, "..");

/** Vectors where the oracle and the vector disagree today, with the reason. The oracle walks at most 5 pages. */
const DISAGREE: Readonly<Record<string, string>> = {
  "pagination/cursor-has-more-false-stops": "the oracle ends a cursor walk on has_more: false only when the spec declares no cursor path; with next_cursor declared and set it walks on",
  "pagination/link-header-without-next-stops": "the oracle walks /v1/linked by page number and does not read a Link header without rel=\"next\" as the end",
};

function operationOf(vector: Vector): Operation | undefined {
  const api = legacyApi(vectorSpecPath(ROOT, vector.spec));
  const [method, path] = vector.opKey.split(" ");
  return api.resources.flatMap((resource) => resource.operations).find((op) => op.method.toUpperCase() === method && op.path === path);
}

function startUrl(base: string, vector: Vector, op: Operation): string {
  const args = (vector.call.args ?? {}) as { path?: Record<string, unknown>; query?: Record<string, unknown> };
  let path = op.path;
  for (const [name, value] of Object.entries(args.path ?? {})) path = path.replace(`{${name}}`, encodeURIComponent(String(value)));
  const url = new URL(path, base);
  for (const [name, value] of Object.entries(args.query ?? {})) if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  return url.toString();
}

const cases = loadVectors(ROOT, { areas: ["pagination"] }).filter((vector) => {
  const mode = vector.call.mode ?? "call";
  // A caller limit stops the SDK early by design; the oracle always walks the whole list.
  return mode === "iterate" && vector.call.limit === undefined && vector.opKey.startsWith("GET ") && vector.expect.result?.items !== undefined && vector.secondScript === undefined;
});

let server: RecordingServer;
beforeAll(async () => {
  server = await startRecordingServer();
});
afterAll(async () => server.close());

describe("src/paginate.ts on the pagination vectors", () => {
  it("covers the GET iterate vectors", () => {
    expect(cases.length).toBeGreaterThan(5);
  });

  const outcomes = new Map<string, string | undefined>();
  for (const vector of cases) {
    it(vector.id, async () => {
      const op = operationOf(vector);
      expect(op, `${vector.opKey} in ${vector.spec}`).toBeDefined();
      server.reset();
      server.load(substituteSecond(vector.script, server.url));
      const walk = await walkGetPages(startUrl(server.url, vector, op!), { maxPages: 5, ...(op!.pagination ? { pagination: op!.pagination, itemsPath: op!.pagination.itemsPath } : {}) });
      const want = (vector.expect.result!.items as unknown[]).map(itemId);
      const pages = vector.expect.result!.pages;
      const diff = walk.ids.join(",") !== want.join(",")
        ? `items ${walk.ids.join(",") || "none"}, the vector expects ${want.join(",")}`
        : pages !== undefined && walk.pages !== pages ? `${walk.pages} pages, the vector expects ${pages}` : undefined;
      outcomes.set(vector.id, diff);
      if (DISAGREE[vector.id]) expect(diff, `listed as a disagreement: ${DISAGREE[vector.id]}`).toBeDefined();
      else expect(diff).toBeUndefined();
    });
  }
});
